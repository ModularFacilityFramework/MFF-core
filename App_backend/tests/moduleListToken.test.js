// A page reloaded after the access token expired: the module list must answer 401 (so the frontend renews the token
// and asks again), never the signed-out list, which names every module; and no module data may be served meanwhile.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const USERS = {
    1: { id: 1, username: 'adm', email: 'adm@x', group_id: null, roles: ['administrator'] },
    2: { id: 2, username: 'fu', email: 'fu@x', group_id: null, roles: ['facility_user'] }
};
let mockDatabaseDown = false;
const conn = {
    async query(sql, p = []) {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (/FROM setup_users u LEFT JOIN setup_user_roles ur/.test(q)) {
            const u = USERS[Number(p[0])];
            return u ? u.roles.map((role) => ({ username: u.username, email: u.email, group_id: u.group_id, role })) : [];
        }
        // "granted" is open to facility_user; "closed" has no grants (developer/administrator only)
        if (/FROM setup_module_access_roles/.test(q)) return [{ module_id: 'granted', role: 'facility_user' }];
        return [];
    },
    release() {}, async beginTransaction() {}, async commit() {}, async rollback() {}
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => { if (mockDatabaseDown) throw new Error('connect ECONNREFUSED'); return conn; },
    query: (...a) => conn.query(...a),
    end: async () => {}
}));
let mockFilterBroken = false;
jest.mock('../src/core/services/moduleAccessService', () => {
    const real = jest.requireActual('../src/core/services/moduleAccessService');
    return { ...real, filterModulesFor: async (...a) => { if (mockFilterBroken) throw new Error('boom'); return real.filterModulesFor(...a); } };
});

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const app = require('../src/core/index');
const { registerModule } = require('../src/core/services/moduleRegistry');
const { signAccessToken } = require('../src/core/services/jwtService');
const { authenticateToken } = require('../src/core/middleware/auth');
const moduleAccess = require('../src/core/services/moduleAccessService');

const IDS = ['closed', 'granted'];
for (const id of IDS) registerModule({ id, label: id, version: '1.0.0', mountPath: `/${id}`, declaredPages: [] });

// Mounted the way moduleLoader.js mounts a module: core's gate with core's authenticateToken in front of the router.
// The route itself has no check of its own, so only the gate stands between the caller and the data.
const reached = jest.fn();
const moduleApp = express();
for (const id of IDS) {
    const router = express.Router();
    router.all('/data', (req, res) => { reached(id); res.json({ secret: id }); });
    moduleApp.use(`/${id}`, moduleAccess.moduleAccessGate(id, authenticateToken), router);
}

const API = process.env.API_BASE_PATH || '/api';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const good = (id) => signAccessToken({ sub: id, username: USERS[id].username });
const expired = (id) => signAccessToken({ sub: id, username: USERS[id].username }, { expiresIn: -60 });
const list = (headers = {}) => request(app).get(`${API}/modules`).set(headers);

let errors;
beforeEach(() => {
    mockDatabaseDown = false;
    mockFilterBroken = false;
    reached.mockClear();
    moduleAccess.invalidate();
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => errors.mockRestore());

const REFUSED = [
    ['an expired token', () => expired(2)],
    ['an expired token of an administrator', () => expired(1)],
    ['a token signed with another key', () => jwt.sign({ sub: 1, username: 'adm' }, 'not-the-key')],
    ['text that is not a token', () => 'undefined'],
    ['a background token outside its module', () => signAccessToken({ sub: 2, username: 'fu', bg: { target: 'granted', by: 'other' } })],
    ['a view-as claim by someone who is not a developer', () => signAccessToken({ sub: 2, username: 'fu', viewAs: { userId: 1 } })]
];

describe('GET /api/modules', () => {
    test('with no token: the signed-out list, as before', async () => {
        const res = await list();
        expect(res.statusCode).toBe(200);
        expect(res.body.map((m) => m.id)).toEqual(IDS);
    });

    test('with a good token: only what this user may use', async () => {
        const res = await list(bearer(good(2)));
        expect(res.body.map((m) => m.id)).toEqual(['granted']);
    });

    test.each(REFUSED)('%s: 401 and no list', async (_label, token) => {
        const res = await list(bearer(token()));
        expect(res.statusCode).toBe(401);
        expect(Array.isArray(res.body)).toBe(false);
        expect(JSON.stringify(res.body)).not.toMatch(/closed|granted/);
    });

    test('the token cannot be checked (database down): 503 and no list, not a 401 that would sign the user out', async () => {
        mockDatabaseDown = true;
        const res = await list(bearer(good(2)));
        expect(res.statusCode).toBe(503);
        expect(Array.isArray(res.body)).toBe(false);
    });

    test('the list cannot be filtered: 503, never the unfiltered list', async () => {
        mockFilterBroken = true;
        const res = await list(bearer(good(2)));
        expect(res.statusCode).toBe(503);
        expect(JSON.stringify(res.body)).not.toMatch(/closed|granted/);
    });

    test('another Authorization scheme (a web server\'s own Basic login) is not a sign-in to the app', async () => {
        const res = await list({ Authorization: 'Basic dXNlcjpwYXNz' });
        expect(res.statusCode).toBe(200);
        expect(res.body.every((m) => m.pages === null)).toBe(true);
    });
});

describe('the module gate in that state: no module data', () => {
    test.each(REFUSED.filter(([label]) => !label.startsWith('a background')))('%s: 401 on every module, reads and writes', async (_label, token) => {
        for (const id of IDS) {
            for (const method of ['get', 'post', 'delete']) {
                const res = await request(moduleApp)[method](`/${id}/data`).set(bearer(token()));
                expect(res.statusCode).toBe(401);
                expect(res.body.secret).toBeUndefined();
            }
        }
        expect(reached).not.toHaveBeenCalled();
    });

    test('no token at all: 401', async () => {
        for (const id of IDS) expect((await request(moduleApp).get(`/${id}/data`)).statusCode).toBe(401);
        expect(reached).not.toHaveBeenCalled();
    });

    test('after renewing the token: a module the user may not use stays closed (404), a granted one opens', async () => {
        expect((await request(moduleApp).get('/closed/data').set(bearer(good(2)))).statusCode).toBe(404);
        expect(reached).not.toHaveBeenCalled();
        expect((await request(moduleApp).get('/granted/data').set(bearer(good(2)))).body).toEqual({ secret: 'granted' });
    });
});
