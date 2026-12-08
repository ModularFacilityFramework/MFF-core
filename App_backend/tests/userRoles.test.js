// Roles are real stored rows: the default role, the edit form's role, approval and the startup repair.
// A tiny in-memory stand-in for the three tables involved answers the exact queries the code runs.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser', 'facility_user'];

function makeDb() {
    const db = {
        roles: ROLES.map((role, i) => ({ id: i + 1, role })),
        users: [], userRoles: [], log: [], inTx: false, snapshot: null
    };
    const roleId = (name) => (db.roles.find((r) => r.role === name) || {}).id;
    const conn = {
        async query(sql, p = []) {
            const q = sql.replace(/\s+/g, ' ').trim();
            db.log.push(q);
            let m;
            if (/^SELECT 1 FROM setup_user_roles WHERE user_id = \? LIMIT 1/.test(q)) return db.userRoles.filter((r) => r.user_id === p[0]).slice(0, 1).map(() => ({ 1: 1 }));
            if (/^INSERT INTO setup_user_roles \(user_id, role_id, assigned_at\) SELECT \?, id, NOW\(\) FROM setup_roles WHERE role = \?/.test(q)) {
                const id = roleId(p[1]); if (!id) return { affectedRows: 0 };
                db.userRoles.push({ user_id: p[0], role_id: id }); return { affectedRows: 1 };
            }
            if (/^SELECT id, role FROM setup_roles WHERE role = \?/.test(q)) return db.roles.filter((r) => r.role === p[0]).map((r) => ({ id: r.id, role: r.role }));
            if (/SELECT r\.role FROM setup_user_roles ur JOIN setup_roles r ON r\.id = ur\.role_id WHERE ur\.user_id = \?/.test(q)) {
                return db.userRoles.filter((r) => r.user_id === p[0]).map((r) => ({ role: db.roles.find((x) => x.id === r.role_id).role }));
            }
            if (/^DELETE FROM setup_user_roles WHERE user_id = \?/.test(q)) { db.userRoles = db.userRoles.filter((r) => r.user_id !== p[0]); return { affectedRows: 1 }; }
            if (/^INSERT INTO setup_user_roles \(user_id, role_id, assigned_at\) VALUES/.test(q)) { db.userRoles.push({ user_id: p[0], role_id: p[1] }); return { affectedRows: 1 }; }
            if (/^INSERT INTO setup_user_roles .* SELECT u\.id, r\.id, NOW\(\) FROM setup_users u/.test(q)) {
                const id = roleId(p[0]); let n = 0;
                for (const u of db.users) if (u.status === 'active' && !db.userRoles.some((r) => r.user_id === u.id)) { db.userRoles.push({ user_id: u.id, role_id: id }); n++; }
                return { affectedRows: n };
            }
            if ((m = /^UPDATE setup_users SET (.+) WHERE id = \?/.exec(q))) {
                const u = db.users.find((x) => x.id === p[p.length - 1]);
                m[1].split(', ').forEach((c, i) => { u[c.replace(' = ?', '')] = p[i]; }); return { affectedRows: 1 };
            }
            if (/^SELECT email, first_name, last_name, account_type, registration_pending FROM setup_users WHERE id = \?/.test(q)) return db.users.filter((u) => u.id === p[0]);
            if (/^UPDATE setup_users SET status = \?, registration_pending = 0 WHERE id = \?/.test(q)) { const u = db.users.find((x) => x.id === p[1]); u.status = p[0]; u.registration_pending = 0; return { affectedRows: 1 }; }
            // no registration here is waiting for a no-login record (that path is tested with real SQL in accountMerge.test.js)
            if (/^SELECT \* FROM setup_registration_claims WHERE user_id = \?/.test(q)) return [];
            if (/^SELECT user_id FROM setup_registration_claims WHERE requested_username = \? OR requested_email = \?/.test(q)) return [];
            // no name is blocked here (refusing names is tested in reservedNames.test.js)
            if (/^SELECT 1 FROM setup_blocked_usernames WHERE username = \?/.test(q)) return [];
            if (/^SELECT a\.id FROM setup_linux_accounts a LEFT JOIN setup_users u /.test(q)) return [];
            if (/^SELECT COALESCE\(c\.requested_username, u\.username\) AS username/.test(q)) return db.users.filter((u) => u.id === p[0]).map((u) => ({ username: `person${u.id}` }));
            if (/^SELECT account_type, status, registration_pending FROM setup_users WHERE id = \?/.test(q)) return db.users.filter((u) => u.id === p[0]);
            throw new Error(`unexpected query in test: ${q}`);
        },
        async beginTransaction() { db.inTx = true; db.snapshot = JSON.stringify(db.userRoles); },
        async commit() { db.inTx = false; },
        async rollback() { db.userRoles = JSON.parse(db.snapshot); db.inTx = false; },
        release() {}
    };
    db.pool = { getConnection: async () => conn };
    db.conn = conn;
    db.addUser = (id, status = 'active', roles = []) => {
        db.users.push({ id, status, email: `u${id}@example.org`, first_name: 'U', last_name: String(id), account_type: 'standard', registration_pending: status === 'inactive' ? 1 : 0 });
        for (const r of roles) db.userRoles.push({ user_id: id, role_id: roleId(r) });
    };
    db.rolesOf = (id) => db.userRoles.filter((r) => r.user_id === id).map((r) => db.roles.find((x) => x.id === r.role_id).role).sort();
    return db;
}

const svc = require('../src/core/services/rolesService');

describe('default role is a real stored row', () => {
    test('ensureDefaultRole gives facility_user to a user with no role, and never touches one who has a role', async () => {
        const db = makeDb(); db.addUser(1); db.addUser(2, 'active', ['administrator']);
        expect(await svc.ensureDefaultRole(db.conn, 1)).toBe(true);
        expect(db.rolesOf(1)).toEqual(['facility_user']);
        expect(await svc.ensureDefaultRole(db.conn, 2)).toBe(false);
        expect(db.rolesOf(2)).toEqual(['administrator']);
        expect(await svc.ensureDefaultRole(db.conn, 1)).toBe(false); // idempotent
        expect(db.rolesOf(1)).toEqual(['facility_user']);
    });

    test('setUserRole replaces the roles with the one chosen, does nothing when it already is that, refuses an unknown role', async () => {
        const db = makeDb(); db.addUser(1, 'active', ['facility_staff', 'facility_user']); db.addUser(2, 'active', ['facility_staff']);
        expect(await svc.setUserRole(db.conn, 1, 'facility_manager')).toBe(true);
        expect(db.rolesOf(1)).toEqual(['facility_manager']);
        expect(await svc.setUserRole(db.conn, 2, 'facility_staff')).toBe(false);
        await expect(svc.setUserRole(db.conn, 1, 'nonsense')).rejects.toMatchObject({ code: 'UNKNOWN_ROLE' });
        expect(db.rolesOf(1)).toEqual(['facility_manager']);
    });

    test('a failed write rolls the change back instead of leaving a user with no role', async () => {
        const db = makeDb(); db.addUser(1, 'active', ['facility_staff']);
        const orig = db.conn.query;
        db.conn.query = async (sql, p) => { if (/^\s*INSERT INTO setup_user_roles .*VALUES/.test(sql.replace(/\s+/g, ' '))) throw new Error('boom'); return orig(sql, p); };
        await expect(svc.setUserRole(db.conn, 1, 'facility_manager')).rejects.toThrow('boom');
        expect(db.rolesOf(1)).toEqual(['facility_staff']);
    });
});

describe('the one-time repair (runs at every start, idempotent)', () => {
    test('every active user with no role gets facility_user; others and inactive users are left alone', async () => {
        const db = makeDb();
        db.addUser(1, 'active'); db.addUser(2, 'active'); db.addUser(3, 'active', ['developer']); db.addUser(4, 'inactive'); db.addUser(5, 'active', ['facility_staff']);
        expect(await svc.backfillDefaultRoles(db.pool)).toBe(2);
        expect(db.rolesOf(1)).toEqual(['facility_user']);
        expect(db.rolesOf(2)).toEqual(['facility_user']);
        expect(db.rolesOf(3)).toEqual(['developer']);
        expect(db.rolesOf(4)).toEqual([]);
        expect(db.rolesOf(5)).toEqual(['facility_staff']);
        expect(await svc.backfillDefaultRoles(db.pool)).toBe(0); // second run changes nothing
    });
});

describe('Users routes (PUT /users/:id, approve)', () => {
    const request = require('supertest');
    let db; let app;
    beforeEach(() => {
        jest.resetModules();
        db = makeDb();
        db.addUser(10, 'inactive'); db.addUser(11, 'active', ['facility_staff']); db.addUser(12, 'active', ['developer']);
        jest.doMock('../src/core/config/database', () => db.pool);
        jest.doMock('../src/core/services/emailService', () => ({ sendEmail: async () => {}, sendLocalMail: async () => {} }));
        jest.doMock('../src/core/middleware/auth', () => ({
            authenticateToken: (req, res, next) => { req.user = { id: 1, roles: (req.headers['x-roles'] || '').split(',').filter(Boolean) }; next(); },
            checkRole: (allowed) => (req, res, next) => (req.user.roles.some((r) => allowed.includes(r)) ? next() : res.status(403).json({ success: false })),
            authenticateTokenOptional: (req, res, next) => next()
        }));
        const express = require('express');
        app = express(); app.use(express.json()); app.use('/users', require('../src/core/setup/routes/userRoutes'));
    });
    afterEach(() => { jest.dontMock('../src/core/config/database'); jest.dontMock('../src/core/middleware/auth'); jest.dontMock('../src/core/services/emailService'); });

    test('approving a user stores facility_user for them', async () => {
        const res = await request(app).post('/users/10/approve').set('x-roles', 'administrator').send({});
        expect(res.status).toBe(200);
        expect(db.users.find((u) => u.id === 10).status).toBe('active');
        expect(db.rolesOf(10)).toEqual(['facility_user']);
    });

    test('approving never replaces a role the user already holds', async () => {
        await request(app).post('/users/11/activate').set('x-roles', 'administrator').send({});
        expect(db.rolesOf(11)).toEqual(['facility_staff']);
    });

    test('saving the edit form with a role writes exactly that role', async () => {
        const res = await request(app).put('/users/10').set('x-roles', 'administrator').send({ first_name: 'A', role: 'facility_manager' });
        expect(res.status).toBe(200);
        expect(db.rolesOf(10)).toEqual(['facility_manager']);
    });

    test('saving without a role (the admin did not change it) leaves the stored roles alone, several roles included', async () => {
        db.addUser(13, 'active', ['facility_staff', 'facility_user']);
        const res = await request(app).put('/users/13').set('x-roles', 'administrator').send({ first_name: 'B' });
        expect(res.status).toBe(200);
        expect(db.rolesOf(13)).toEqual(['facility_staff', 'facility_user']);
    });

    test('saving a status of active from the form also stores the default role for a role-less user', async () => {
        await request(app).put('/users/10').set('x-roles', 'administrator').send({ status: 'active' });
        expect(db.rolesOf(10)).toEqual(['facility_user']);
    });

    test('an unknown role is refused and nothing changes', async () => {
        const res = await request(app).put('/users/11').set('x-roles', 'administrator').send({ role: 'wizard' });
        expect(res.status).toBe(400);
        expect(db.rolesOf(11)).toEqual(['facility_staff']);
    });

    test('only a developer can grant developer or change a developer; an administrator can set the other roles', async () => {
        expect((await request(app).put('/users/11').set('x-roles', 'administrator').send({ role: 'developer' })).status).toBe(403);
        expect((await request(app).put('/users/12').set('x-roles', 'administrator').send({ role: 'facility_user' })).status).toBe(403);
        expect(db.rolesOf(11)).toEqual(['facility_staff']);
        expect(db.rolesOf(12)).toEqual(['developer']);
        expect((await request(app).put('/users/11').set('x-roles', 'developer').send({ role: 'developer' })).status).toBe(200);
        expect(db.rolesOf(11)).toEqual(['developer']);
        expect((await request(app).put('/users/11').set('x-roles', 'administrator').send({ role: 'administrator' })).status).toBe(403); // 11 is now a developer
    });

    test('a non-admin cannot change roles at all', async () => {
        expect((await request(app).put('/users/11').set('x-roles', 'facility_user').send({ role: 'facility_manager' })).status).toBe(403);
    });
});

describe('registration stores the default role', () => {
    const request = require('supertest');
    for (const endpoint of ['/auth/register-smtp', '/auth/register-mail']) {
        test(`${endpoint}: the new (pending) user already holds a real facility_user row`, async () => {
            jest.resetModules();
            const db = makeDb();
            const base = db.conn.query;
            db.conn.query = async (sql, p = []) => {
                const q = sql.replace(/\s+/g, ' ').trim();
                if (/^SELECT id, username, account_type FROM setup_users WHERE (username|email) = \? FOR UPDATE/.test(q)) return [];
                if (/^INSERT INTO setup_users/.test(q)) { db.addUser(77, 'inactive'); return { insertId: 77 }; }
                if (/user_management_user_ids/.test(q)) return [];
                return base(sql, p);
            };
            jest.doMock('../src/core/config/database', () => db.pool);
            jest.doMock('../src/core/services/emailService', () => ({ sendEmail: async () => {}, sendLocalMail: async () => {} }));
            const express = require('express');
            const app = express(); app.use(express.json()); app.use('/auth', require('../src/core/routes/authRoutes'));
            const res = await request(app).post(endpoint).send({
                username: 'newuser', password: 'Passw0rd-long', first_name: 'N', last_name: 'U', email: 'n@example.org'
            });
            expect(res.status).toBeLessThan(400);
            expect(db.rolesOf(77)).toEqual(['facility_user']);
            jest.dontMock('../src/core/config/database'); jest.dontMock('../src/core/services/emailService');
        });
    }
});
