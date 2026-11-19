// A module may call a module it declares in "requires" on behalf of its user, even when that user has no grant on the
// called module (abcfold -> slurm); the user still cannot open the called module directly. Plus "publicRoutes": the
// only way a module route is reachable without a login (abcfold's report ticket link).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const express = require('express');
const request = require('supertest');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { createDelegation, verifyDelegation, HEADER, TTL_MS } = require('../src/core/services/moduleDelegation');
const { normalizePublicRoutes } = require('../src/core/services/moduleLoader');

const alice = { id: 1, group_id: null, roles: ['facility_user'] };   // may use abcfold only
const bob = { id: 2, group_id: null, roles: ['facility_user'] };     // may use slurm only
const carol = { id: 3, group_id: null, roles: ['facility_user'] };   // may use neither
const dave = { id: 4, group_id: null, roles: ['facility_user'] };   // may use alphapulldown only (which requires abcfold and slurm)
const USERS = { 'tok-alice': alice, 'tok-bob': bob, 'tok-carol': carol, 'tok-dave': dave };
const rows = [{ module_id: 'abcfold', subject_type: 'user', subject_id: 1 }, { module_id: 'slurm', subject_type: 'user', subject_id: 2 }, { module_id: 'alphapulldown', subject_type: 'user', subject_id: 4 }];
const REQUIRES = { abcfold: ['slurm'], slurm: [], alphapulldown: ['abcfold', 'slurm'] };
const PUBLIC = { abcfold: [{ method: 'GET', path: '/jobs/:id/report/:ticket/*' }], slurm: [] };

const svc = createModuleAccessService({
    query: async (sql) => (sql.includes('setup_module_access_roles') ? [] : rows),
    superuserRole: '',
    getRequires: (id) => REQUIRES[id] || [],
    getModuleList: () => Object.keys(REQUIRES).map((id) => ({ id, requires: REQUIRES[id] })),
    getPublicRoutes: (id) => PUBLIC[id] || [],
    isOpenPage: () => false
});

// stand-in for core's authenticateToken: the bearer token names the user
const authenticate = (req, res, next) => {
    const t = String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (!USERS[t]) return res.status(401).json({ error: 'no login' });
    req.user = USERS[t]; next();
};

function makeApp() {
    const app = express();
    const slurm = express.Router();
    slurm.get('/external/gpu-partitions', authenticate, svc.requirePage('jobs'), (req, res) => res.json({ ok: true, via: req.delegatedFrom || null }));
    slurm.get('/page', authenticate, svc.requirePage('jobs'), (req, res) => res.json({ ok: true }));
    const abc = express.Router();
    abc.get('/settings', (req, res) => res.json({ ok: true }));
    abc.get('/jobs/:id/report/:ticket/*splat', (req, res) => res.json({ ok: true, ticket: req.params.ticket, unauthenticated: !req.user }));
    app.use('/slurm', svc.moduleAccessGate('slurm', authenticate), slurm);
    app.use('/abcfold', svc.moduleAccessGate('abcfold', authenticate), abc);
    return app;
}
const app = makeApp();
const bearer = (t) => `Bearer ${t}`;
const delegated = (token, over = {}) => createDelegation({ caller: 'abcfold', target: 'slurm', authorization: bearer(token), ...over });

describe('delegation: abcfold -> slurm on behalf of a user with no slurm grant', () => {
    test('without delegation the user cannot open slurm (404), directly or otherwise', async () => {
        expect((await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-alice'))).status).toBe(404);
        expect((await request(app).get('/slurm/page').set('Authorization', bearer('tok-alice'))).status).toBe(404);
    });
    test('with core\'s delegation the call works, even past slurm\'s requirePage, and is marked as delegated', async () => {
        const r = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-alice')).set(HEADER, delegated('tok-alice'));
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ ok: true, via: 'abcfold' });
    });
    test('the delegation does not open anything else: the same header on a non-delegated user path still needs the user\'s own login', async () => {
        const r = await request(app).get('/slurm/page').set(HEADER, delegated('tok-alice'));
        expect(r.status).toBe(401);
    });
    test('a user who may use slurm directly is unaffected', async () => {
        expect((await request(app).get('/slurm/page').set('Authorization', bearer('tok-bob'))).status).toBe(403);   // page grant still decides for direct use
    });
    test('refused: the user may not use the CALLING module (carol has neither)', async () => {
        const r = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-carol')).set(HEADER, delegated('tok-carol'));
        expect(r.status).toBe(404);
    });
    test('refused: forged or altered, replayed on another token, for another target, expired', async () => {
        const good = delegated('tok-alice');
        const [body, sig] = good.split('.');
        const get = (header, token = 'tok-alice') => request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer(token)).set(HEADER, header);
        expect((await get(`${body}.${sig.slice(0, -2)}xx`)).status).toBe(404);                      // bad signature
        expect((await get('garbage')).status).toBe(404);
        expect((await get(good, 'tok-carol')).status).toBe(404);                                       // replayed on another user's token
        expect((await get(delegated('tok-alice', { target: 'alphapulldown' }))).status).toBe(404);   // signed for another module
        expect((await get(delegated('tok-alice', { now: () => Date.now() - TTL_MS - 1000 }))).status).toBe(404);   // expired
    });
    test('refused: the caller does not declare the target in "requires"', async () => {
        const r = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-alice'))
            .set(HEADER, createDelegation({ caller: 'carolmod', target: 'slurm', authorization: bearer('tok-alice') }));
        expect(r.status).toBe(404);
    });
    test('chain: a user of alphapulldown alone is served by abcfold, and through abcfold by slurm (requires is transitive)', async () => {
        const viaAbc = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-dave')).set(HEADER, delegated('tok-dave'));   // caller abcfold
        expect(viaAbc.status).toBe(200);
        const direct = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-dave')).set(HEADER,
            createDelegation({ caller: 'alphapulldown', target: 'slurm', authorization: bearer('tok-dave') }));
        expect(direct.status).toBe(200);
        expect((await request(app).get('/slurm/page').set('Authorization', bearer('tok-dave'))).status).toBe(404);   // still cannot open slurm
        expect((await request(app).get('/abcfold/settings').set('Authorization', bearer('tok-dave'))).status).toBe(404);   // nor abcfold
    });
    test('chain is one-way: a user of abcfold alone is NOT served for alphapulldown, and carol is served by nothing', async () => {
        const r = await request(app).get('/slurm/external/gpu-partitions').set('Authorization', bearer('tok-alice'))
            .set(HEADER, createDelegation({ caller: 'alphapulldown', target: 'slurm', authorization: bearer('tok-alice') }));
        expect(r.status).toBe(404);
    });
    test('verifyDelegation: genuine header is accepted only for its own target and token', () => {
        const h = createDelegation({ caller: 'abcfold', target: 'slurm', authorization: bearer('x') });
        expect(verifyDelegation(h, { target: 'slurm', authorization: bearer('x') })).toEqual({ caller: 'abcfold' });
        expect(verifyDelegation(h, { target: 'slurm', authorization: bearer('y') })).toBeNull();
        expect(verifyDelegation(h, { target: 'abcfold', authorization: bearer('x') })).toBeNull();
        expect(verifyDelegation(undefined, { target: 'slurm', authorization: 'x' })).toBeNull();
    });
});

describe('callModule attaches the delegation only for a declared requirement', () => {
    const { registerModule } = require('../src/core/services/moduleRegistry');
    const { callModule } = require('../src/core/services/moduleBridge');
    registerModule({ id: 'slurm', label: 'S', version: '1', mountPath: '/slurm', requires: [] });
    registerModule({ id: 'abcfold', label: 'A', version: '1', mountPath: '/abcfold', requires: ['slurm'] });
    registerModule({ id: 'alphapulldown', label: 'P', version: '1', mountPath: '/alpha', requires: ['slurm', 'abcfold'] });
    registerModule({ id: 'loner', label: 'L', version: '1', mountPath: '/loner', requires: [] });
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });
    const capture = () => {
        const seen = [];
        global.fetch = jest.fn(async (url, init) => { seen.push(init.headers); return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), arrayBuffer: async () => Buffer.from('{}') }; });
        global.fetch.mockImplementation(async (url, init) => { seen.push(init.headers); return { ok: true, status: 200, headers: { get: () => 'application/json' }, arrayBuffer: async () => Buffer.from('{}') }; });
        return seen;
    };
    test('declared: header present and it verifies for that token', async () => {
        const seen = capture();
        await callModule('Bearer t1', 'slurm', 'GET', '/external/x', { caller: 'abcfold' });
        expect(verifyDelegation(seen[0][HEADER], { target: 'slurm', authorization: 'Bearer t1' })).toEqual({ caller: 'abcfold' });
        expect(seen[0].Authorization).toBe('Bearer t1');
    });
    test('not declared, or no caller: plain user call, no header', async () => {
        const seen = capture();
        await callModule('Bearer t1', 'slurm', 'GET', '/x', { caller: 'loner' });
        await callModule('Bearer t1', 'slurm', 'GET', '/x');
        expect(seen[0][HEADER]).toBeUndefined();
        expect(seen[1][HEADER]).toBeUndefined();
    });
});

describe('publicRoutes', () => {
    const report = '/abcfold/jobs/7/report/abc123/index.html';
    test('a declared GET route is reachable with no login (the module authenticates it itself, e.g. by ticket)', async () => {
        const r = await request(app).get(report);
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject({ ticket: 'abc123', unauthenticated: true });
        expect((await request(app).get('/abcfold/jobs/7/report/abc123/sub/dir/app.js')).status).toBe(200);
        expect((await request(app).head(report)).status).toBe(200);
    });
    test('everything else still needs a login: other routes, other methods, a path that only looks similar', async () => {
        expect((await request(app).get('/abcfold/settings')).status).toBe(401);
        expect((await request(app).post(report)).status).toBe(401);
        expect((await request(app).get('/abcfold/jobs/7/report/abc123')).status).toBe(401);      // no file segment
        expect((await request(app).get('/abcfold/jobs/7/other/abc123/x')).status).toBe(401);
        expect((await request(app).get('/slurm/jobs/7/report/abc123/index.html')).status).toBe(401);   // only the declaring module
    });
    test('manifest entries are validated: GET only, simple paths, no "..", dropped otherwise', () => {
        const kept = normalizePublicRoutes([
            { method: 'GET', path: '/jobs/:id/report/:ticket/*' }, { path: '/jobs/:id/report/:ticket/*splat' }, { path: '/*' }
        ], 't');
        expect(kept.map((r) => r.path)).toEqual(['/jobs/:id/report/:ticket/*', '/jobs/:id/report/:ticket/*splat', '/*']);
        const dropped = normalizePublicRoutes([{ method: 'POST', path: '/a' }, { path: '/x/../y' }, { path: '/a b' }, { path: '/a/*/b' }, { path: 'noslash' }, null, { path: '/(a+)+' }], 't');
        expect(dropped).toEqual([]);
        expect(normalizePublicRoutes(undefined, 't')).toEqual([]);
        expect(normalizePublicRoutes('nope', 't')).toEqual([]);
    });
});
