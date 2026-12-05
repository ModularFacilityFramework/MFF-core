// manifest "optionalCalls": calling a module on a user's behalf without requiring it, optionally only for users who
// hold one of the calling module's own pages, and failing cleanly when the target is not installed.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const express = require('express');
const request = require('supertest');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { createModuleBackgroundService } = require('../src/core/services/moduleBackground');
const { createDelegation, verifyDelegation, HEADER } = require('../src/core/services/moduleDelegation');
const { normalizeOptionalCalls } = require('../src/core/services/moduleManifestFetcher');
const { registerModule } = require('../src/core/services/moduleRegistry');
const { callModule } = require('../src/core/services/moduleBridge');

// "viewer" optionally calls "library" for holders of its page "databases"; "library" requires "viewer" and "queue".
const MODULES = [
    { id: 'viewer', requires: [], optionalCalls: [{ module: 'library', page: 'databases' }, { module: 'extra', page: null }], actsAsUsers: true },
    { id: 'library', requires: ['viewer', 'queue'], optionalCalls: [] },
    { id: 'queue', requires: [], optionalCalls: [] },
    { id: 'extra', requires: [], optionalCalls: [] }
];
const holder = { id: 1, group_id: null, roles: ['facility_user'] };   // viewer, with its page "databases"
const plain = { id: 2, group_id: null, roles: ['facility_user'] };    // viewer, without that page
const outsider = { id: 3, group_id: null, roles: ['facility_user'] }; // no module
const USERS = { holder, plain, outsider };
const grants = [
    ...[1, 2].map((id) => ({ module_id: 'viewer', subject_type: 'user', subject_id: id })),
    ...['library', 'queue', 'extra'].map((module_id) => ({ module_id, subject_type: 'user', subject_id: 99 }))
];
const access = createModuleAccessService({
    query: async (sql) => {
        if (sql.includes('_roles')) return [];
        // the page "databases" of viewer is granted to the holder only
        if (sql.includes('setup_module_page_access')) return [{ module_id: 'viewer', page_key: 'databases', subject_type: 'user', subject_id: holder.id }];
        return grants;
    },
    superuserRole: '',
    getRequires: (id) => (MODULES.find((m) => m.id === id) || {}).requires || [],
    getModuleList: () => MODULES,
    getPublicRoutes: () => [],
    isOpenPage: () => false
});

const authenticate = (req, res, next) => {
    const user = USERS[String(req.headers.authorization || '').replace(/^Bearer /, '')];
    if (!user) return res.status(401).end();
    req.user = user; next();
};

describe('the manifest list', () => {
    const opts = { selfId: 'viewer', requires: ['queue'], pageKeys: ['databases'] };
    test('ids, or a module with one of the caller\'s own pages', () => {
        expect(normalizeOptionalCalls(undefined, opts)).toEqual([]);
        expect(normalizeOptionalCalls(['extra', { module: 'library', page: 'databases' }], opts))
            .toEqual([{ module: 'extra', page: null }, { module: 'library', page: 'databases' }]);
    });
    test('anything else is refused rather than read loosely', () => {
        for (const bad of ['library', [''], [5], [{ page: 'databases' }], [{ module: 'library', pages: 'databases' }],
            [{ module: 'library', page: 'nope' }], ['viewer'], ['core'], ['queue'], ['extra', 'extra']]) {
            expect(() => normalizeOptionalCalls(bad, opts)).toThrow();
        }
    });
});

describe('through the real access gate', () => {
    const app = express();
    const router = (id) => {
        const r = express.Router();
        r.get('/data', access.requirePage(id, 'manage'), (req, res) => res.json({ via: req.delegatedFrom || null }));
        return r;
    };
    for (const id of ['library', 'queue', 'extra']) app.use(`/${id}`, access.moduleAccessGate(id, authenticate), router(id));
    const call = (user, target, caller) => {
        const req = request(app).get(`/${target}/data`).set('Authorization', `Bearer ${user}`);
        if (caller) req.set(HEADER, createDelegation({ caller, target, authorization: `Bearer ${user}` }));
        return req;
    };

    test('a holder of the named page is served, past the target\'s own page check; directly they still cannot open it', async () => {
        const res = await call('holder', 'library', 'viewer');
        expect(res.status).toBe(200);
        expect(res.body.via).toBe('viewer');
        expect((await call('holder', 'library')).status).toBe(404);
    });

    test('without that page, or without the calling module, nothing is opened', async () => {
        expect((await call('plain', 'library', 'viewer')).status).toBe(404);
        expect((await call('outsider', 'library', 'viewer')).status).toBe(404);
        // an entry with no page is open to every user of the caller
        expect((await call('plain', 'extra', 'viewer')).status).toBe(200);
        expect((await call('outsider', 'extra', 'viewer')).status).toBe(404);
    });

    test('only the listed target: not one the caller does not name', async () => {
        expect((await call('holder', 'queue', 'viewer')).status).toBe(404);
        expect((await call('holder', 'library', 'queue')).status).toBe(404);
    });

    test('the target\'s own requirements serve the same user down the chain, under the same page condition', async () => {
        expect((await call('holder', 'queue', 'library')).status).toBe(200);
        expect((await call('plain', 'queue', 'library')).status).toBe(404);
    });
});

describe('calls', () => {
    registerModule({ id: 'viewer', mountPath: '/viewer', optionalCalls: MODULES[0].optionalCalls });
    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });

    test('a target that is not installed fails cleanly, saying so', async () => {
        global.fetch = jest.fn();
        const res = await callModule('Bearer t', 'library', 'GET', '/data', { caller: 'viewer' });
        expect(res).toEqual({ ok: false, status: 0, data: null, error: "Module 'library' is not installed/active", notInstalled: true });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('an installed optional target gets core\'s delegation', async () => {
        registerModule({ id: 'extra', mountPath: '/extra' });
        let headers;
        global.fetch = jest.fn(async (url, init) => { headers = init.headers; return { ok: true, status: 200, headers: { get: () => 'application/json' }, arrayBuffer: async () => Buffer.from('{}') }; });
        await callModule('Bearer t', 'extra', 'GET', '/data', { caller: 'viewer' });
        expect(verifyDelegation(headers[HEADER], { target: 'extra', authorization: 'Bearer t' })).toEqual({ caller: 'viewer' });
    });

    test('background calls follow the same list and page condition', async () => {
        const people = { 1: holder, 2: plain };
        const sent = [];
        const svc = createModuleBackgroundService({
            run: async (sql, [id]) => (sql.startsWith('SELECT u.id') && people[id]
                ? [{ id, username: 'u', status: 'active', account_type: 'standard', registration_pending: 0, group_id: null, role: 'facility_user' }] : []),
            getModuleList: () => MODULES,
            canActFor: access.canActFor,
            canAccessPage: access.canAccessPage,
            callModule: async (token, target) => { sent.push(target); return { ok: true, status: 200, data: {}, error: null }; },
            signToken: () => 'token',
            getWorkspacePath: async () => ({})
        });
        expect((await svc.callModuleAsUser('viewer', 1, 'library', 'GET', '/data')).ok).toBe(true);
        expect(await svc.callModuleAsUser('viewer', 2, 'library', 'GET', '/data')).toMatchObject({ ok: false, refused: true, reason: 'no_access' });
        expect((await svc.callModuleAsUser('viewer', 2, 'extra', 'GET', '/data')).ok).toBe(true);
        expect(await svc.callModuleAsUser('viewer', 1, 'queue', 'GET', '/data')).toMatchObject({ reason: 'not_required' });
        expect(sent).toEqual(['library', 'extra']);
    });
});
