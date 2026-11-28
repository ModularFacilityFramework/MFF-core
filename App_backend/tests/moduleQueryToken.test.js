// A browser cannot send an Authorization header for <img src> or <a href>. A module opts such routes in with
// "queryTokenRoutes" in its manifest: on those, core's module gate also takes the access token from ?token=.
// Everywhere else the gate stays header only, and the module access check is the same however the token arrived.
// Real auth middleware, real module registry, real access service; only the database is a stand-in.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const users = {
    1: { username: 'alice', group_id: null, roles: ['facility_user'] },   // may use pics and other
    3: { username: 'carol', group_id: null, roles: ['facility_user'] },   // may use neither
    9: { username: 'dev', group_id: null, roles: ['developer'] }
};
const fakeQuery = async (sql, params = []) => {
    if (!sql.includes('FROM setup_users u')) return [];
    const u = users[params[0]];
    return u ? u.roles.map((role) => ({ ...u, role, email: `${u.username}@x` })) : [];
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const config = require('../src/core/config/app');
const { setPublicRoutes, setQueryTokenRoutes } = require('../src/core/services/moduleRegistry');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { normalizeQueryTokenRoutes } = require('../src/core/services/moduleLoader');
const { signAccessToken } = require('../src/core/services/jwtService');
const { authenticateToken, authenticateTokenFromHeaderOrQuery } = require('../src/core/middleware/auth');
const { redactUrl } = require('../src/core/services/logger');

setQueryTokenRoutes('pics', normalizeQueryTokenRoutes([
    { method: 'GET', path: '/images/:id' }, { path: '/files/*splat' }, { path: '/reports/:id' }
], 'pics'));
setPublicRoutes('pics', [{ method: 'GET', path: '/ticket/:t' }]);

const rules = [{ module_id: 'pics', subject_type: 'user', subject_id: 1 }, { module_id: 'other', subject_type: 'user', subject_id: 1 }];
const access = createModuleAccessService({
    query: async (sql) => (sql.includes('setup_module_page') || sql.includes('setup_module_access_roles') ? [] : rules),
    superuserRole: '', isOpenPage: () => false, getModuleList: () => [], getRequires: () => []
});

const who = (req, res) => res.json({ user: req.user ? req.user.username : null, viewAs: (req.user && req.user.viewAs && req.user.viewAs.mode) || null });

function makeApp() {
    const app = express();
    const pics = express.Router();
    pics.get('/images/:id', authenticateTokenFromHeaderOrQuery, who);      // as a module writes it today
    pics.get('/files/*splat', who);                                         // relying on the gate's req.user alone
    pics.get('/reports/:id', access.requirePage('pics', 'reports'), who);
    pics.get('/data', authenticateTokenFromHeaderOrQuery, who);             // accepts ?token= itself, but not opted in
    pics.get('/images/:id/original', authenticateTokenFromHeaderOrQuery, who);
    pics.get('/ticket/:t', who);
    pics.post('/images/:id', who);
    pics.delete('/images/:id', who);
    const other = express.Router();
    other.get('/images/:id', authenticateTokenFromHeaderOrQuery, who);
    app.use('/pics', access.moduleAccessGate('pics', authenticateToken, authenticateTokenFromHeaderOrQuery), pics);
    app.use('/other', access.moduleAccessGate('other', authenticateToken, authenticateTokenFromHeaderOrQuery), other);
    return app;
}
const app = makeApp();

const alice = signAccessToken({ sub: 1, username: 'alice' });
const carol = signAccessToken({ sub: 3, username: 'carol' });
const withToken = (path, token) => `${path}?token=${encodeURIComponent(token)}`;

describe('a route listed in queryTokenRoutes', () => {
    test('takes the access token from ?token= (GET and HEAD) and the module sees that user', async () => {
        const r = await request(app).get(withToken('/pics/images/5', alice));
        expect(r.status).toBe(200);
        expect(r.body.user).toBe('alice');
        expect((await request(app).head(withToken('/pics/images/5', alice))).status).toBe(200);
        expect((await request(app).get(withToken('/pics/files/a/b/c.png', alice))).body.user).toBe('alice');
        expect((await request(app).get(`/pics/images/5?size=2&token=${alice}`)).status).toBe(200);
    });
    test('still takes the header, and a header wins over the query', async () => {
        expect((await request(app).get('/pics/images/5').set('Authorization', `Bearer ${alice}`)).status).toBe(200);
        expect((await request(app).get(withToken('/pics/images/5', alice)).set('Authorization', 'Bearer nonsense')).status).toBe(401);
        expect((await request(app).get(withToken('/pics/images/5', alice)).set('Authorization', `Bearer ${carol}`)).status).toBe(404);
    });
    test('keeps the module access check: a signed-in user without the module gets 404', async () => {
        expect((await request(app).get(withToken('/pics/images/5', carol))).status).toBe(404);
        expect((await request(app).get(withToken('/pics/files/x.png', carol))).status).toBe(404);
    });
    test('keeps the page check of requirePage', async () => {
        expect((await request(app).get(withToken('/pics/reports/1', alice))).status).toBe(403);
        expect((await request(app).get(withToken('/pics/reports/1', signAccessToken({ sub: 9, username: 'dev' })))).status).toBe(200);
    });
    test('refuses a missing, bad, expired, forged or repeated token', async () => {
        const expired = jwt.sign({ sub: 1, username: 'alice', exp: Math.floor(Date.now() / 1000) - 60 }, process.env.JWT_ACCESS_SECRET);
        const forged = jwt.sign({ sub: 1, username: 'alice' }, 'some-other-secret');
        for (const url of ['/pics/images/5', '/pics/images/5?token=', '/pics/images/5?token=nonsense', withToken('/pics/images/5', expired),
            withToken('/pics/images/5', forged), `/pics/images/5?token=${alice}&token=${alice}`, `/pics/images/5?access_token=${alice}`]) {
            expect([url, (await request(app).get(url)).status]).toEqual([url, 401]);
        }
    });
    test('a background token for another module stays refused', async () => {
        const bg = signAccessToken({ sub: 1, username: 'alice', bg: { by: 'x', target: 'elsewhere' } });
        expect((await request(app).get(withToken('/pics/images/5', bg))).status).toBe(401);
    });
    test('a developer\'s "view as" token answers as the viewed user', async () => {
        const asCarol = signAccessToken({ sub: 9, username: 'dev', viewAs: { userId: 3 } });
        const asAlice = signAccessToken({ sub: 9, username: 'dev', viewAs: { userId: 1 } });
        expect((await request(app).get(withToken('/pics/images/5', asCarol))).status).toBe(404);
        expect((await request(app).get(withToken('/pics/images/5', asAlice))).body).toEqual({ user: 'alice', viewAs: 'user' });
    });
});

describe('everything else stays header only', () => {
    const refused = async (method, path) => expect([method, path, (await request(app)[method](withToken(path, alice))).status]).toEqual([method, path, 401]);
    test('a route that is not listed, even one that would accept ?token= itself', async () => {
        await refused('get', '/pics/data');
        await refused('get', '/pics/images/5/original');
        await refused('get', '/pics/images');
        await refused('get', '/pics/IMAGES/5');                                  // not the listed spelling: fails closed
        expect((await request(app).get('/pics/data').set('Authorization', `Bearer ${alice}`)).status).toBe(200);
    });
    test('any other method on a listed path', async () => {
        await refused('post', '/pics/images/5');
        await refused('delete', '/pics/images/5');
        expect((await request(app).post('/pics/images/5').set('Authorization', `Bearer ${alice}`)).status).toBe(200);
    });
    test('the same path in a module that listed nothing', () => refused('get', '/other/images/5'));
    test('a gate given no header-or-query check never reads ?token=', async () => {
        const plain = express();
        const router = express.Router();
        router.get('/images/:id', who);
        plain.use('/pics', access.moduleAccessGate('pics', authenticateToken), router);
        expect((await request(plain).get(withToken('/pics/images/5', alice))).status).toBe(401);
    });
    test('publicRoutes behave as before: no login, no user', async () => {
        expect((await request(app).get('/pics/ticket/abc')).body.user).toBeNull();
    });
});

describe('manifest entries', () => {
    let warn;
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => warn.mockRestore());
    test('GET routes with at least one fixed segment are kept', () => {
        const kept = normalizeQueryTokenRoutes([{ method: 'GET', path: '/images/:id' }, { path: '/:id/thumbnail' }, { path: '/files/*splat' }, { method: 'get', path: '/export.csv' }], 't');
        expect(kept.map((r) => r.path)).toEqual(['/images/:id', '/:id/thumbnail', '/files/*splat', '/export.csv']);
        expect(warn).not.toHaveBeenCalled();
    });
    test('the whole module, other methods and unsafe paths are dropped with a warning naming the field', () => {
        const bad = [{ path: '/*' }, { path: '/*splat' }, { path: '/:id' }, { path: '/:id/*' }, { method: 'POST', path: '/upload' }, { path: '/a/../b' }, { path: 'noslash' }, { path: '/' }, null];
        expect(normalizeQueryTokenRoutes(bad, 't')).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(bad.length);
        expect(warn.mock.calls[0][0]).toContain('"queryTokenRoutes"');
        expect(normalizeQueryTokenRoutes(undefined, 't')).toEqual([]);
        expect(normalizeQueryTokenRoutes('nope', 't')).toEqual([]);
    });
});

describe('request log', () => {
    test('never carries the token', () => {
        expect(redactUrl(`${config.apiBasePath}/files/a.png?token=eyJ.abc.def`)).toBe(`${config.apiBasePath}/files/a.png?token=[redacted]`);
        expect(redactUrl('/m/x?size=2&token=secret&b=1')).toBe('/m/x?size=2&token=[redacted]&b=1');
        expect(redactUrl('/m/x?TOKEN=secret&token=again')).toBe('/m/x?TOKEN=[redacted]&token=[redacted]');
        expect(redactUrl('/m/token=not-a-query')).toBe('/m/token=not-a-query');
        expect(redactUrl(undefined)).toBeUndefined();
    });
});
