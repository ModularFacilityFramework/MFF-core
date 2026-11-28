// "View as role / user" (developer tool) must show EXACTLY what that role or user sees after a real
// login: same GET /api/modules list and per-module `pages`, same answers from a module's gate and
// requirePage guard, same page-access list, same /auth/me. The view-as token is minted by the real
// POST /auth/view-as and the comparison runs the real Express app against an in-memory stand-in for
// the database, so a regression where view-as only changes the screen (and not the API) fails here.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser', 'facility_user'];

const USERS = {
    1: { id: 1, username: 'dev', email: 'dev@x', group_id: null, roles: ['developer'] },
    2: { id: 2, username: 'fu', email: 'fu@x', group_id: 10, roles: ['facility_user'] },
    3: { id: 3, username: 'fs', email: 'fs@x', group_id: null, roles: ['facility_staff'] },
    4: { id: 4, username: 'norole', email: 'norole@x', group_id: null, roles: [] },
    5: { id: 5, username: 'named', email: 'named@x', group_id: null, roles: ['facility_manager'] }
};

// Module grants. abc: roles facility_user + facility_staff, plus user 5 by name. slurm: group 10, plus the
// developer personally (user 1). open: nobody listed = everyone.
const MODULE_USER_GRANTS = [
    { module_id: 'abc', subject_type: 'user', subject_id: 5 },
    { module_id: 'slurm', subject_type: 'group', subject_id: 10 },
    { module_id: 'slurm', subject_type: 'user', subject_id: 1 }
];
const MODULE_ROLE_GRANTS = [
    { module_id: 'abc', role: 'facility_user' },
    { module_id: 'abc', role: 'facility_staff' }
];
// Page grants: abc "results" -> facility_staff + user 5. "run" is openByDefault with no grants; "setup" has none.
const PAGE_USER_GRANTS = [{ module_id: 'abc', page_key: 'results', subject_type: 'user', subject_id: 5 }];
const PAGE_ROLE_GRANTS = [{ module_id: 'abc', page_key: 'results', role: 'facility_staff' }];

const PAGE_ACCESS = [
    { id: 1, page_key: 'setup', page_name: 'Setup', parent_key: null, page_order: 1, allowed_roles: 'administrator', is_enabled: 1 },
    { id: 2, page_key: 'support', page_name: 'Support', parent_key: null, page_order: 2, allowed_roles: null, is_enabled: 1 },
    { id: 3, page_key: 'users', page_name: 'Users', parent_key: null, page_order: 3, allowed_roles: 'facility_staff,facility_manager', is_enabled: 1 }
];

function identityRows(id) {
    const u = USERS[id];
    if (!u) return [];
    if (!u.roles.length) return [{ username: u.username, email: u.email, group_id: u.group_id, role: null }];
    return u.roles.map((role) => ({ username: u.username, email: u.email, group_id: u.group_id, role }));
}

const fakeConn = {
    async query(sql, p = []) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (/FROM setup_users u LEFT JOIN setup_user_roles ur/.test(q)) return identityRows(Number(p[0]));
        if (/^SELECT id FROM setup_users WHERE id = \?/.test(q)) return USERS[Number(p[0])] ? [{ id: Number(p[0]) }] : [];
        if (/^SELECT id FROM setup_roles WHERE role = \?/.test(q)) return ROLES.includes(p[0]) ? [{ id: ROLES.indexOf(p[0]) + 1 }] : [];
        if (/FROM setup_module_access_roles/.test(q)) return MODULE_ROLE_GRANTS;
        if (/FROM setup_module_access\b/.test(q)) return MODULE_USER_GRANTS;
        if (/FROM setup_module_page_access_roles/.test(q)) return PAGE_ROLE_GRANTS;
        if (/FROM setup_module_page_access\b/.test(q)) return PAGE_USER_GRANTS;
        if (/FROM setup_page_access/.test(q)) return PAGE_ACCESS;
        if (/^SELECT id, username, first_name, last_name, email, status, totp_enabled FROM setup_users WHERE id = \?/.test(q)) {
            const u = USERS[Number(p[0])];
            return u ? [{ id: u.id, username: u.username, first_name: u.username, last_name: '', email: u.email, status: 'active', totp_enabled: 1 }] : [];
        }
        return [];
    },
    release() {},
    async beginTransaction() {},
    async commit() {},
    async rollback() {}
};

jest.mock('../src/core/config/database', () => ({
    getConnection: async () => fakeConn,
    query: (...a) => fakeConn.query(...a),
    end: async () => {}
}));

const express = require('express');
const request = require('supertest');
const app = require('../src/core/index');
const { registerModule } = require('../src/core/services/moduleRegistry');
const { signAccessToken } = require('../src/core/services/jwtService');
const { authenticateToken } = require('../src/core/middleware/auth');
const moduleAccessService = require('../src/core/services/moduleAccessService');

registerModule({
    id: 'abc', label: 'ABC', version: '1.0.0', mountPath: '/abc',
    declaredPages: [{ key: 'setup', label: 'Setup' }, { key: 'run', label: 'Run', openByDefault: true }, { key: 'results', label: 'Results' }]
});
registerModule({ id: 'slurm', label: 'Slurm', version: '1.0.0', mountPath: '/slurm', declaredPages: [] });
registerModule({ id: 'open', label: 'Open', version: '1.0.0', mountPath: '/open', declaredPages: [] });

// A module router the way moduleLoader mounts one: the module-level gate in front, requirePage per route.
const moduleApp = express();
moduleApp.use(express.json());
for (const id of ['abc', 'slurm', 'open']) {
    const router = express.Router();
    router.get('/ping', authenticateToken, (req, res) => res.json({ ok: true, as: req.user.username }));
    router.get('/setup', authenticateToken, moduleAccessService.requirePage(id, 'setup'), (req, res) => res.json({ page: 'setup' }));
    router.get('/run', authenticateToken, moduleAccessService.requirePage(id, 'run'), (req, res) => res.json({ page: 'run' }));
    router.get('/results', authenticateToken, moduleAccessService.requirePage(id, 'results'), (req, res) => res.json({ page: 'results' }));
    router.post('/results', authenticateToken, moduleAccessService.requirePage(id, 'results'), (req, res) => res.json({ saved: true }));
    moduleApp.use(`/${id}`, moduleAccessService.moduleAccessGate(id, authenticateToken), router);
}

const API = process.env.API_BASE_PATH || '/api';
const realToken = (id) => signAccessToken({ sub: id, username: USERS[id].username });
const bearer = (t) => ({ Authorization: `Bearer ${t}` });

async function viewAsToken(body, devToken = realToken(1)) {
    const res = await request(app).post(`${API}/auth/view-as`).set(bearer(devToken)).send(body);
    expect(res.statusCode).toBe(200);
    return res.body.accessToken;
}

// Everything a frontend or module could ask, answered for one token.
async function answers(token) {
    const h = bearer(token);
    const out = {};
    const modules = await request(app).get(`${API}/modules`).set(h);
    out.modules = modules.body.map((m) => ({ id: m.id, pages: m.pages }));
    const mine = await request(app).get(`${API}/page-access/my-pages`).set(h);
    out.myPages = mine.body.pages.map((p) => p.page_key);
    for (const key of ['setup', 'support', 'users']) {
        out[`check:${key}`] = (await request(app).get(`${API}/page-access/check/${key}`).set(h)).body.canAccess;
    }
    for (const id of ['abc', 'slurm', 'open']) {
        for (const route of ['ping', 'setup', 'run', 'results']) {
            const r = await request(moduleApp).get(`/${id}/${route}`).set(h);
            out[`${id}/${route}`] = [r.statusCode, route === 'ping' ? { ok: r.body.ok } : r.body];
        }
    }
    return out;
}

describe('view as USER shows exactly what a real login of that user shows', () => {
    test.each([
        ['facility_user', 2],
        ['facility_staff', 3],
        ['a user with no role', 4],
        ['a named user (user-level grants, facility_manager)', 5]
    ])('%s', async (_label, id) => {
        const real = await answers(realToken(id));
        const viewed = await answers(await viewAsToken({ userId: id }));
        expect(viewed).toEqual(real);
    });

    test('the identity behind /auth/me is the viewed user, roles included', async () => {
        const t = await viewAsToken({ userId: 5 });
        const me = await request(app).get(`${API}/auth/me`).set(bearer(t));
        expect(me.body.user.username).toBe('named');
        expect(me.body.roles).toEqual([{ role: 'facility_manager' }]);
        const dev = await request(app).get(`${API}/auth/me`).set(bearer(realToken(1)));
        expect(dev.body.roles).toEqual([{ role: 'developer' }]);
    });
});

describe('view as ROLE shows exactly what a user holding only that role sees', () => {
    // Real-login stand-ins with no group and no personal grants: 3 is facility_staff, 2 facility_user has group 10
    // (a slurm grant), so the facility_user comparison uses a clean copy of the same role.
    beforeAll(() => {
        USERS[6] = { id: 6, username: 'plain_fu', email: 'p@x', group_id: null, roles: ['facility_user'] };
    });
    afterAll(() => { delete USERS[6]; });

    test.each([
        ['facility_user', 6],
        ['facility_staff', 3],
        ['facility_manager', 5]
    ])('%s', async (role, realId) => {
        const real = await answers(realToken(realId));
        const viewed = await answers(await viewAsToken({ role }));
        if (role === 'facility_manager') {
            // user 5 also holds personal grants a role view must NOT carry over - compare against what the ROLE alone gets
            expect(viewed.modules.map((m) => m.id)).toEqual([]);      // 'open' has no grants = developer/administrator only
            expect(viewed['abc/results'][0]).toBe(404);
            expect(real.modules.map((m) => m.id)).toContain('abc');
        } else {
            expect(viewed).toEqual(real);
        }
    });

    test("a grant made to the developer personally does not leak into a role view", async () => {
        // slurm is granted to developer user 1 by name; viewing as facility_staff must not see it
        const t = await viewAsToken({ role: 'facility_staff' });
        const mods = await request(app).get(`${API}/modules`).set(bearer(t));
        expect(mods.body.map((m) => m.id)).not.toContain('slurm');
        expect((await request(moduleApp).get('/slurm/ping').set(bearer(t))).statusCode).toBe(404);
    });
});

describe('what the developer sees is NOT what a restricted user sees (the bug)', () => {
    test('the developer sees every module and page; facility_user does not', async () => {
        const dev = await answers(realToken(1));
        expect(dev.modules.map((m) => m.id)).toEqual(['abc', 'slurm', 'open']);
        expect(dev.modules[0].pages).toEqual(['setup', 'run', 'results']);
        const fu = await answers(await viewAsToken({ userId: 2 }));
        expect(fu.modules).toEqual([
            { id: 'abc', pages: ['run'] },
            { id: 'slurm', pages: null }
        ]);                                   // 'open' has no grants: developer/administrator only, so not here
        expect(fu['abc/setup'][0]).toBe(403);
        expect(fu['abc/results'][0]).toBe(403);
        expect(fu['abc/run']).toEqual([200, { page: 'run' }]);
        expect(fu.myPages).toEqual(['support']);
    });

    test('a role-less user sees no restricted module', async () => {
        const t = await viewAsToken({ userId: 4 });
        const mods = await request(app).get(`${API}/modules`).set(bearer(t));
        expect(mods.body.map((m) => m.id)).toEqual([]);
        expect((await request(moduleApp).get('/abc/ping').set(bearer(t))).statusCode).toBe(404);
    });
});

describe('view-as safety', () => {
    test('read-only: a write while viewing is refused, the same write as the real developer is not', async () => {
        const t = await viewAsToken({ userId: 3 });
        const blocked = await request(moduleApp).post('/abc/results').set(bearer(t)).send({});
        expect(blocked.statusCode).toBe(403);
        expect(blocked.body.error).toMatch(/read-only/i);
        // both fields, so no screen prints "undefined" for the one it expected
        expect(blocked.body.message).toBe(blocked.body.error);
        const real = await request(moduleApp).post('/abc/results').set(bearer(realToken(1))).send({});
        expect(real.statusCode).toBe(200);
    });

    test('only a developer can start it', async () => {
        for (const id of [2, 3, 4]) {
            const res = await request(app).post(`${API}/auth/view-as`).set(bearer(realToken(id))).send({ userId: 1 });
            expect(res.statusCode).toBe(403);
        }
        expect((await request(app).post(`${API}/auth/view-as`).send({ role: 'facility_user' })).statusCode).toBe(401);
    });

    test('a view-as token cannot start another view-as (no chaining, no way back to developer rights)', async () => {
        const t = await viewAsToken({ userId: 2 });
        const res = await request(app).post(`${API}/auth/view-as`).set(bearer(t)).send({ userId: 1 });
        expect(res.statusCode).toBe(403);
    });

    test('a forged view-as claim in a non-developer\'s token is rejected, not honoured', async () => {
        const forged = signAccessToken({ sub: 2, username: 'fu', viewAs: { userId: 1 } });
        const res = await request(app).get(`${API}/modules`).set(bearer(forged));
        // the token is invalid for authenticated routes
        expect((await request(app).get(`${API}/auth/me`).set(bearer(forged))).statusCode).toBe(401);
        // and the modules list refuses it too: no developer's list, and no signed-out list either
        expect(res.statusCode).toBe(401);
        expect(Array.isArray(res.body)).toBe(false);
    });

    test('unknown user or role, and a bad body, are refused', async () => {
        const dev = bearer(realToken(1));
        expect((await request(app).post(`${API}/auth/view-as`).set(dev).send({ userId: 999 })).statusCode).toBe(404);
        expect((await request(app).post(`${API}/auth/view-as`).set(dev).send({ role: 'wizard' })).statusCode).toBe(404);
        expect((await request(app).post(`${API}/auth/view-as`).set(dev).send({})).statusCode).toBe(400);
        expect((await request(app).post(`${API}/auth/view-as`).set(dev).send({ userId: 2, role: 'facility_user' })).statusCode).toBe(400);
    });

    test('the developer\'s own token is unchanged by all of this', async () => {
        const me = await request(app).get(`${API}/auth/me`).set(bearer(realToken(1)));
        expect(me.body.user.username).toBe('dev');
        expect((await request(moduleApp).post('/abc/results').set(bearer(realToken(1))).send({})).statusCode).toBe(200);
    });
});
