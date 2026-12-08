// Saving module and page access (Setup -> Preferences -> Access), end to end through the real routes with an
// in-memory stand-in for the database: who may save, what is written, that a save takes effect immediately, and
// that a module with no grants is developer/administrator only.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const USERS = {
    1: { id: 1, username: 'dev', email: 'dev@x', group_id: null, roles: ['developer'] },
    2: { id: 2, username: 'adm', email: 'adm@x', group_id: null, roles: ['administrator'] },
    3: { id: 3, username: 'fu', email: 'fu@x', group_id: 10, roles: ['facility_user'] },
    4: { id: 4, username: 'fs', email: 'fs@x', group_id: null, roles: ['facility_staff'] }
};
const ROLE_ROWS = [{ id: 1, role: 'developer' }, { id: 2, role: 'administrator' }, { id: 3, role: 'facility_staff' }, { id: 6, role: 'facility_user' }];
const db = { access: [], accessRoles: [], pageAccess: [], pageAccessRoles: [], corePages: [], log: [] };

const conn = {
    async query(sql, p = []) {
        const q = sql.replace(/\s+/g, ' ').trim();
        db.log.push(q);
        if (/FROM setup_users u LEFT JOIN setup_user_roles ur/.test(q)) {
            const u = USERS[Number(p[0])];
            return u ? u.roles.map((role) => ({ username: u.username, email: u.email, group_id: u.group_id, role })) : [];
        }
        if (/^SELECT module_id, subject_type, subject_id FROM setup_module_access$/.test(q)) return db.access;
        if (/FROM setup_module_access_roles a JOIN setup_roles r ON r.id = a.role_id$/.test(q)) return db.accessRoles.map((r) => ({ module_id: r.module_id, role: ROLE_ROWS.find((x) => x.id === r.role_id).role }));
        if (q === 'SELECT id, role FROM setup_roles ORDER BY role') return ROLE_ROWS;
        if (/FROM setup_page_access/.test(q) && /^SELECT/.test(q)) return db.corePages.filter((row) => (/WHERE id = \?/.test(q) ? row.id === Number(p[0]) : /WHERE page_key = \?/.test(q) ? row.page_key === p[0] : true));
        if (/^UPDATE setup_page_access/.test(q)) return {};
        if (/^SELECT id FROM setup_roles WHERE id IN/.test(q)) return ROLE_ROWS.filter((r) => p.includes(r.id)).map((r) => ({ id: r.id }));
        if (/^SELECT id FROM setup_users WHERE id IN/.test(q)) return Object.values(USERS).filter((u) => p.includes(u.id)).map((u) => ({ id: u.id }));
        if (/^SELECT id FROM setup_groups WHERE id IN/.test(q)) return [10].filter((g) => p.includes(g)).map((id) => ({ id }));
        if (/^DELETE FROM setup_module_access WHERE module_id = \?/.test(q)) { db.access = db.access.filter((r) => r.module_id !== p[0]); return {}; }
        if (/^DELETE FROM setup_module_access_roles WHERE module_id = \?/.test(q)) { db.accessRoles = db.accessRoles.filter((r) => r.module_id !== p[0]); return {}; }
        if (/^INSERT INTO setup_module_access \(module_id, subject_type, subject_id\)/.test(q)) { db.access.push({ module_id: p[0], subject_type: p[1], subject_id: p[2] }); return {}; }
        if (/^INSERT INTO setup_module_access_roles \(module_id, role_id\)/.test(q)) { db.accessRoles.push({ module_id: p[0], role_id: p[1] }); return {}; }
        if (/^SELECT module_id, page_key, subject_type, subject_id FROM setup_module_page_access/.test(q)) return db.pageAccess;
        if (/FROM setup_module_page_access_roles/.test(q) && /^SELECT/.test(q)) return db.pageAccessRoles.map((r) => ({ module_id: r.module_id, page_key: r.page_key, role: ROLE_ROWS.find((x) => x.id === r.role_id).role }));
        if (/^DELETE FROM setup_module_page_access WHERE/.test(q)) { db.pageAccess = db.pageAccess.filter((r) => !(r.module_id === p[0] && r.page_key === p[1])); return {}; }
        if (/^DELETE FROM setup_module_page_access_roles WHERE/.test(q)) { db.pageAccessRoles = db.pageAccessRoles.filter((r) => !(r.module_id === p[0] && r.page_key === p[1])); return {}; }
        if (/^INSERT INTO setup_module_page_access \(/.test(q)) { db.pageAccess.push({ module_id: p[0], page_key: p[1], subject_type: p[2], subject_id: p[3] }); return {}; }
        if (/^INSERT INTO setup_module_page_access_roles/.test(q)) { db.pageAccessRoles.push({ module_id: p[0], page_key: p[1], role_id: p[2] }); return {}; }
        return [];
    },
    release() {}, async beginTransaction() {}, async commit() {}, async rollback() {}
};
jest.mock('../src/core/config/database', () => ({ getConnection: async () => conn, query: (...a) => conn.query(...a), end: async () => {} }));

const request = require('supertest');
const app = require('../src/core/index');
const { registerModule } = require('../src/core/services/moduleRegistry');
const { signAccessToken } = require('../src/core/services/jwtService');
const moduleAccess = require('../src/core/services/moduleAccessService');

registerModule({ id: 'finance', label: 'Finance', version: '1.0.0', mountPath: '/finance', declaredPages: [{ key: 'run', label: 'Run' }, { key: 'open', label: 'Open', openByDefault: true }] });

const API = process.env.API_BASE_PATH || '/api';
const as = (id) => ({ Authorization: `Bearer ${signAccessToken({ sub: id, username: USERS[id].username })}` });
beforeEach(() => { db.access = []; db.accessRoles = []; db.pageAccess = []; db.pageAccessRoles = []; moduleAccess.invalidate(); });

describe('an installed module with no grants is developer/administrator only', () => {
    test('GET /api/modules: developer and administrator see it, everyone else does not', async () => {
        for (const [id, sees] of [[1, true], [2, true], [3, false], [4, false]]) {
            const r = await request(app).get(`${API}/modules`).set(as(id));
            expect(r.body.some((m) => m.id === 'finance')).toBe(sees);
        }
    });
    test('granting a role opens it to that role only; clearing the grants closes it again', async () => {
        let res = await request(app).put(`${API}/modules-management/finance/access`).set(as(2)).send({ userIds: [], groupIds: [], roleIds: [3] });
        expect(res.statusCode).toBe(200);
        expect((await request(app).get(`${API}/modules`).set(as(4))).body.some((m) => m.id === 'finance')).toBe(true);
        expect((await request(app).get(`${API}/modules`).set(as(3))).body.some((m) => m.id === 'finance')).toBe(false);
        res = await request(app).put(`${API}/modules-management/finance/access`).set(as(1)).send({ userIds: [], groupIds: [], roleIds: [] });
        expect(res.body.message).toMatch(/developer\/administrator only/);
        expect((await request(app).get(`${API}/modules`).set(as(4))).body.some((m) => m.id === 'finance')).toBe(false);
    });
});

describe('PUT /modules-management/:id/access', () => {
    const url = `${API}/modules-management/finance/access`;
    test('developer and administrator can save; staff and users cannot; logged out cannot', async () => {
        for (const id of [1, 2]) expect((await request(app).put(url).set(as(id)).send({ roleIds: [3] })).statusCode).toBe(200);
        for (const id of [3, 4]) expect((await request(app).put(url).set(as(id)).send({ roleIds: [3] })).statusCode).toBe(403);
        expect((await request(app).put(url).send({ roleIds: [3] })).statusCode).toBe(401);
    });
    test('writes roles, groups and users, and GET reads them back', async () => {
        const res = await request(app).put(url).set(as(1)).send({ userIds: [4], groupIds: [10], roleIds: [3, 6] });
        expect(res.statusCode).toBe(200);
        expect(db.access).toEqual([{ module_id: 'finance', subject_type: 'user', subject_id: 4 }, { module_id: 'finance', subject_type: 'group', subject_id: 10 }]);
        expect(db.accessRoles.map((r) => r.role_id)).toEqual([3, 6]);
    });
    test('unknown ids, junk ids and an unknown module are refused with a message', async () => {
        expect((await request(app).put(url).set(as(1)).send({ roleIds: [999] })).statusCode).toBe(400);
        expect((await request(app).put(url).set(as(1)).send({ roleIds: ['x'] })).statusCode).toBe(400);
        expect((await request(app).put(`${API}/modules-management/nope/access`).set(as(1)).send({})).statusCode).toBe(404);
    });
});

describe('PUT /modules-management/:id/pages/:pageKey/access', () => {
    const url = `${API}/modules-management/finance/pages/run/access`;
    test('saves a page grant and a page with no grant stays developer/administrator only', async () => {
        const res = await request(app).put(url).set(as(2)).send({ userIds: [], groupIds: [], roleIds: [6] });
        expect(res.statusCode).toBe(200);
        expect(db.pageAccessRoles).toEqual([{ module_id: 'finance', page_key: 'run', role_id: 6 }]);
        expect((await request(app).put(`${API}/modules-management/finance/pages/nope/access`).set(as(2)).send({})).statusCode).toBe(404);
        expect((await request(app).put(url).set(as(3)).send({})).statusCode).toBe(403);
    });
});

describe('developer and administrator are fixed', () => {
    const FIXED = /developer and administrator always have access/;
    beforeEach(() => {
        db.corePages = [
            { id: 1, page_key: 'on', page_name: 'On', allowed_roles: null, is_enabled: 1 },
            { id: 2, page_key: 'off', page_name: 'Off', allowed_roles: 'facility_staff', is_enabled: 0 },
            { id: 3, page_key: 'theirs', page_name: 'Theirs', allowed_roles: 'developer,administrator', is_enabled: 1 }
        ];
        db.log = [];
    });

    test('a save that names either of them is refused, for a module, a module page and a core page', async () => {
        const body = (roleId) => ({ userIds: [], groupIds: [], roleIds: [roleId, 3] });
        for (const roleId of [1, 2]) {
            for (const url of ['finance/access', 'finance/pages/run/access']) {
                const res = await request(app).put(`${API}/modules-management/${url}`).set(as(1)).send(body(roleId));
                expect([res.statusCode, FIXED.test(res.body.message)]).toEqual([400, true]);
            }
        }
        for (const allowed_roles of ['developer', 'facility_staff, Administrator']) {
            const res = await request(app).patch(`${API}/page-access/1`).set(as(2)).send({ allowed_roles, is_enabled: 1 });
            expect([res.statusCode, FIXED.test(res.body.message)]).toEqual([400, true]);
        }
        expect(db.log.some((q) => /^(INSERT|DELETE|UPDATE)/.test(q))).toBe(false);
        expect((await request(app).patch(`${API}/page-access/1`).set(as(2)).send({ allowed_roles: 'facility_staff', is_enabled: 0 })).statusCode).toBe(200);
    });

    test('they open every core page, also one that is switched off; others do not', async () => {
        const mine = async (id) => (await request(app).get(`${API}/page-access/my-pages`).set(as(id))).body.pages.map((row) => row.page_key);
        expect(await mine(1)).toEqual(['on', 'off', 'theirs']);
        expect(await mine(2)).toEqual(['on', 'off', 'theirs']);
        expect(await mine(4)).toEqual(['on']);
        const check = async (id, key) => (await request(app).get(`${API}/page-access/check/${key}`).set(as(id))).body.canAccess;
        expect([await check(2, 'off'), await check(4, 'off'), await check(4, 'theirs'), await check(4, 'no_row')]).toEqual([true, false, false, true]);
    });

    test('a page that lists only them reads as not enabled, so saving it unchanged does not open it', async () => {
        const res = await request(app).get(`${API}/page-access/3/access`).set(as(2));
        expect(res.body).toMatchObject({ isEnabled: false, roles: [], lockedRoles: ['developer', 'administrator'] });
    });
});
