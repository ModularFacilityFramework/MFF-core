// A developer's account is changed only by a developer, and registration enforces its rules. Real SQL and the real
// routes: run with scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET); skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_accounts_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('accountSecurity.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('account security (real app)', () => {
    let admin, pool, app, request, signAccessToken, userRouter;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Passw0rdOK';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const put = (url, body, who) => request(app).put(`${API}${url}`).set(as(who)).send(body);
    const post = (url, body, who) => request(app).post(`${API}${url}`).set(as(who)).send(body);
    const del = (url, who) => request(app).delete(`${API}${url}`).set(as(who));
    const row = async (name) => (await pool.query('SELECT * FROM setup_users WHERE id = ?', [ids[name]]))[0];
    const rolesOf = async (name) => (await pool.query(
        'SELECT r.role FROM setup_user_roles u JOIN setup_roles r ON r.id = u.role_id WHERE u.user_id = ? ORDER BY r.role', [ids[name]])).map((x) => x.role);

    async function addUser(username, role, over = {}) {
        const columns = { username, password_hash: await bcrypt.hash(PW, 4), first_name: username, last_name: 'T',
            email: `${username}@example.org`, status: 'active', account_type: 'standard', registration_pending: 0,
            totp_enabled: 1, totp_secret: 'kept', ...over };
        const r = await pool.query(`INSERT INTO setup_users (${Object.keys(columns).join(', ')}) VALUES (${Object.keys(columns).map(() => '?').join(', ')})`, Object.values(columns));
        ids[username] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        userRouter = require('../src/core/setup/routes/userRoutes');
        request = require('supertest');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        for (const t of ['core_user_merge_log', 'setup_registration_claims', 'setup_user_preferences', 'setup_users']) await pool.query(`DELETE FROM ${t}`);
        require('../src/core/services/cache').del('users:all:default');
        await addUser('dev', 'developer');
        await addUser('dev2', 'developer');
        await addUser('adm', 'administrator');
        await addUser('plain', 'facility_user');
    });

    describe('an administrator cannot change or take over a developer account', () => {
        const attempts = [
            ['turn it into a no-login record (clears password and two-factor)', () => put(`/users/${ids.dev}`, { account_type: 'no_login' }, 'adm')],
            ['set a password', () => put(`/users/${ids.dev}`, { account_type: 'standard', password: 'An0therPassword' }, 'adm')],
            ['change the e-mail address (reset links and sign-in codes)', () => put(`/users/${ids.dev}`, { email: 'taken@example.org' }, 'adm')],
            ['change a name', () => put(`/users/${ids.dev}`, { first_name: 'Other' }, 'adm')],
            ['change the status through the edit form', () => put(`/users/${ids.dev}`, { status: 'inactive' }, 'adm')],
            ['change the status', () => put(`/users/${ids.dev}/status`, { status: 'inactive' }, 'adm')],
            ['approve', () => post(`/users/${ids.dev}/approve`, {}, 'adm')],
            ['reject', () => post(`/users/${ids.dev}/reject`, {}, 'adm')],
            ['activate', () => post(`/users/${ids.dev}/activate`, {}, 'adm')],
            ['switch workspace storage', () => put(`/users/${ids.dev}/workspace-storage`, { enabled: true }, 'adm')],
            ['delete', () => del(`/users/${ids.dev}`, 'adm')]
        ];

        test.each(attempts)('%s', async (_, attempt) => {
            const before = await row('dev');
            const res = await attempt();
            expect(res.status).toBe(403);
            expect(res.body.message).toBe('Only a developer can change a developer account.');
            expect(await row('dev')).toEqual(before);
            expect(await rolesOf('dev')).toEqual(['developer']);
        });

        test.each(['1e1', '0x5', '5abc', '5.0', '-5', ' 5'])('an id written as "%s" is refused, not read two ways', async (id) => {
            const res = await put(`/users/${encodeURIComponent(id)}`, { first_name: 'Other' }, 'adm');
            expect(res.status).toBe(400);
        });

        test.each(['developer', 'Developer', 'DEVELOPER', 'developer ', 'dévéloper'])(
            'and cannot give anyone the developer role by writing it "%s"', async (role) => {
                for (const target of ['adm', 'plain']) {
                    const res = await put(`/users/${ids[target]}`, { role }, 'adm');
                    expect([400, 403]).toContain(res.status);
                    expect(await rolesOf(target)).not.toContain('developer');
                }
            });

        test('approve & merge cannot take a developer account either', async () => {
            await pool.query("UPDATE setup_users SET account_type = 'no_login' WHERE id = ?", [ids.dev]);
            await pool.query('UPDATE setup_users SET registration_pending = 1, status = ? WHERE id = ?', ['inactive', ids.plain]);
            const res = await post(`/users/${ids.plain}/merge`, { target_id: ids.dev, fingerprint: 'x' }, 'adm');
            expect(res.status).toBe(409);
            expect((await row('dev')).account_type).toBe('no_login');
        });

        test('every route that changes the account named in its path has the guard', () => {
            // approve & merge refuses in its service (above); a project assignment changes no account
            const elsewhere = ['/:id/merge', '/:id/merge-preview', '/:id/project-assignment'];
            const unguarded = userRouter.stack
                .filter((l) => l.route && l.route.path.startsWith('/:id') && !elsewhere.includes(l.route.path))
                .filter((l) => Object.keys(l.route.methods).some((m) => m !== 'get'))
                .filter((l) => !l.route.stack.some((s) => s.name === 'guardDeveloper'))
                .map((l) => `${Object.keys(l.route.methods)} ${l.route.path}`);
            expect(unguarded).toEqual([]);
        });
    });

    describe('what still works', () => {
        test('a developer changes another developer account', async () => {
            expect((await put(`/users/${ids.dev2}`, { first_name: 'Renamed' }, 'dev')).status).toBe(200);
            expect((await put(`/users/${ids.dev2}/status`, { status: 'inactive' }, 'dev')).status).toBe(200);
            expect((await del(`/users/${ids.dev2}`, 'dev')).status).toBe(200);
        });

        test('an administrator changes other accounts', async () => {
            expect((await put(`/users/${ids.plain}`, { first_name: 'Renamed', role: 'facility_staff' }, 'adm')).status).toBe(200);
            expect(await rolesOf('plain')).toEqual(['facility_staff']);
            expect((await put(`/users/${ids.plain}/status`, { status: 'inactive' }, 'adm')).status).toBe(200);
            expect((await del(`/users/${ids.plain}`, 'adm')).status).toBe(200);
        });
    });

    describe('test accounts that hold the developer role (predetermined mode)', () => {
        let testers;
        let frontendUrl;
        beforeEach(async () => {
            frontendUrl = process.env.FRONTEND_URL;
            process.env.FRONTEND_URL = 'http://localhost:3000';
            await pool.query("REPLACE INTO core_deployment_mode (id, mode) VALUES (1, 'predetermined')");
            testers = require('../src/core/services/predeterminedUsers');
            await addUser('tester001', 'developer');
            await addUser('tester002', 'facility_user');
        });
        afterEach(async () => {
            if (frontendUrl === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = frontendUrl;
            await pool.query('DELETE FROM core_deployment_mode');
        });

        test('their passwords and status are left alone unless the caller may change them', async () => {
            const before = await row('tester001');
            const reset = await testers.resetPredeterminedTesterPasswords(pool);
            expect(reset.reset.map((t) => t.username)).toEqual(['tester002']);
            expect((await testers.setTesterLoginStatus(pool, false)).affected).toBe(1);
            expect(await row('tester001')).toEqual(before);
            expect((await row('tester002')).status).toBe('inactive');
        });

        test('a developer\'s request includes them', async () => {
            const reset = await testers.resetPredeterminedTesterPasswords(pool, { includeDevelopers: true });
            expect(reset.reset.map((t) => t.username)).toEqual(['tester001', 'tester002']);
            expect((await testers.setTesterLoginStatus(pool, false, { includeDevelopers: true })).affected).toBe(2);
        });

        test('the role is only found by its exact name', async () => {
            await expect(testers.generatePredeterminedUsers(pool, { count: 1, role: 'Developer' })).rejects.toThrow('does not exist');
        });
    });

    describe('registration enforces its rules', () => {
        const good = { username: 'newperson', password: PW, first_name: 'New', last_name: 'Person', email: 'new.person@example.org' };
        const register = (route, over) => request(app).post(`${API}/auth/${route}`).send({ ...good, ...over });
        const count = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM setup_users'))[0].n);

        describe.each(['register-smtp', 'register-mail'])('%s', (route) => {
            test.each([
                ['a username of two characters', { username: 'ab' }, 'username'],
                ['a username of spaces around one letter', { username: '   a   ' }, 'username'],
                ['a username longer than the column', { username: 'a'.repeat(51) }, 'username'],
                ['a short password', { password: 'Ab1' }, 'password'],
                ['a password without a digit', { password: 'Passwordonly' }, 'password'],
                ['a password without a capital', { password: 'passw0rdok' }, 'password'],
                ['a first name of spaces', { first_name: '   ' }, 'first_name'],
                ['a last name that is not text', { last_name: ['x'] }, 'last_name'],
                ['an e-mail address that is none', { email: 'not-an-address' }, 'email']
            ])('refuses %s and stores nothing', async (_, over, field) => {
                const before = await count();
                const res = await register(route, over);
                expect(res.status).toBe(400);
                expect(res.body.success).toBe(false);
                expect(res.body.fields).toEqual([field]);
                expect(typeof res.body.message).toBe('string');
                expect(JSON.stringify(res.body)).not.toContain(String(over.password || good.password));
                expect(await count()).toBe(before);
            });

            test('accepts a good registration, trimmed', async () => {
                const res = await register(route, { username: '  newperson  ', email: '  new.person@example.org ' });
                expect(res.status).toBe(200);
                const made = (await pool.query('SELECT * FROM setup_users WHERE username = ?', ['newperson']))[0];
                expect(made.email).toBe('new.person@example.org');
                expect(made.registration_pending).toBe(1);
            });
        });
    });
});
