// A module acting for a user with no live request (abcfold advancing a user's queue with no browser open):
// refusals, the minted token's scope, the full path through the real auth middleware + module gate, and the audit.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

// One fake database behind core's pool: users + roles for the identity query, an audit table for inserts.
const users = {
    1: { id: 1, username: 'alice', status: 'active', account_type: 'standard', registration_pending: 0, group_id: null, roles: ['facility_user'] },   // may use abcfold
    2: { id: 2, username: 'bob', status: 'inactive', account_type: 'standard', registration_pending: 0, group_id: null, roles: ['facility_user'] },
    3: { id: 3, username: 'nologin', status: 'active', account_type: 'no_login', registration_pending: 0, group_id: null, roles: [] },
    4: { id: 4, username: 'pending', status: 'inactive', account_type: 'standard', registration_pending: 1, group_id: null, roles: [] },
    5: { id: 5, username: 'carol', status: 'active', account_type: 'standard', registration_pending: 0, group_id: null, roles: ['facility_user'] }    // may not use abcfold
};
const auditRows = [];
const fakeQuery = async (sql, params = []) => {
    if (sql.includes('INSERT INTO core_module_background_audit')) {
        const [module_id, target_id, user_id, method, path, outcome, reason, status] = params;
        auditRows.push({ module_id, target_id, user_id, method, path, outcome, reason, status });
        return { affectedRows: 1 };
    }
    if (sql.includes('FROM setup_users u')) {
        const u = users[params[0]];
        if (!u) return [];
        return (u.roles.length ? u.roles : [null]).map((role) => ({ ...u, role, email: `${u.username}@x` }));
    }
    return [];
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));

const express = require('express');
const request = require('supertest');
const config = require('../src/core/config/app');
const { registerModule } = require('../src/core/services/moduleRegistry');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { createModuleBackgroundService } = require('../src/core/services/moduleBackground');
const { createDelegation, HEADER } = require('../src/core/services/moduleDelegation');
const { signAccessToken, verifyAccessToken } = require('../src/core/services/jwtService');
const { authenticateToken } = require('../src/core/middleware/auth');

registerModule({ id: 'abcfold', label: 'ABCFold', requires: ['slurm'], mountPath: '/abcfold', actsAsUsers: true });
registerModule({ id: 'slurm', label: 'SLURM', requires: [], mountPath: '/slurm' });
registerModule({ id: 'plain', label: 'Plain', requires: ['slurm'], mountPath: '/plain' });            // requires slurm but never declared actsAsUsers
registerModule({ id: 'lonely', label: 'Lonely', requires: [], mountPath: '/lonely', actsAsUsers: true }); // declared, but requires nothing
const { getModules } = require('../src/core/services/moduleRegistry');

const rules = [{ module_id: 'abcfold', subject_type: 'user', subject_id: 1 }, { module_id: 'plain', subject_type: 'user', subject_id: 1 }, { module_id: 'lonely', subject_type: 'user', subject_id: 1 }];
const access = createModuleAccessService({
    query: async (sql) => (sql.includes('setup_module_access_roles') ? [] : rules),
    superuserRole: '', isOpenPage: () => false,
    getModuleList: () => getModules(), getRequires: (id) => (getModules().find((m) => m.id === id) || {}).requires || []
});

// slurm: the real auth middleware and the real module gate, a route that echoes who it saw
function makeApp() {
    const app = express();
    const slurm = express.Router();
    slurm.get('/external/jobs/:id', (req, res) => res.json({ user: req.user.username, via: req.delegatedFrom || null, backgroundBy: req.user.backgroundBy || null }));
    app.use(`${config.apiBasePath}/slurm`, access.moduleAccessGate('slurm', authenticateToken), slurm);
    app.get(`${config.apiBasePath}/users`, authenticateToken, (req, res) => res.json({ leaked: true }));
    app.get(`${config.apiBasePath}/modules-open`, (req, res) => res.json({}));
    return app;
}
const app = makeApp();

// stand-in for moduleBridge.callModule: same header logic, but into the test app instead of a socket
const calls = [];
const bridge = async (token, moduleId, method, path, { caller } = {}) => {
    calls.push({ token, moduleId, method, path, caller });
    const req = request(app)[method.toLowerCase()](`${config.apiBasePath}/${moduleId}${path}`).set('Authorization', token);
    const callerEntry = getModules().find((m) => m.id === caller);
    if (callerEntry && callerEntry.requires.includes(moduleId)) req.set(HEADER, createDelegation({ caller, target: moduleId, authorization: token }));
    const r = await req;
    return { ok: r.status < 300, status: r.status, data: r.body, error: r.status < 300 ? null : `HTTP ${r.status}` };
};

const svc = createModuleBackgroundService({
    run: fakeQuery,
    getModuleList: () => getModules(),
    canActFor: access.canActFor,
    callModule: bridge,
    signToken: signAccessToken,
    getWorkspacePath: async (user) => ({ active: true, path: `/ws/${user.id}`, reason: null })
});

beforeEach(() => { auditRows.length = 0; calls.length = 0; });

describe('callModuleAsUser', () => {
    test('works for a user of the calling module with no grant on the target, as that user, and is audited', async () => {
        const r = await svc.callModuleAsUser('abcfold', 1, 'slurm', 'GET', '/external/jobs/7?x=1');
        expect(r.ok).toBe(true);
        expect(r.data).toEqual({ user: 'alice', via: 'abcfold', backgroundBy: 'abcfold' });
        expect(auditRows).toEqual([{ module_id: 'abcfold', target_id: 'slurm', user_id: 1, method: 'GET', path: '/external/jobs/7', outcome: 'ok', reason: null, status: 200 }]);
    });
    test('the minted token is short-lived (60 s), names the user, and is scoped to the target', async () => {
        await svc.callModuleAsUser('abcfold', 1, 'slurm', 'GET', '/external/jobs/7');
        const payload = verifyAccessToken(calls[0].token.replace('Bearer ', ''));
        expect(payload.sub).toBe(1);
        expect(payload.bg).toEqual({ by: 'abcfold', target: 'slurm' });
        expect(payload.exp - payload.iat).toBe(60);
    });
    test('a module cannot pick the caller identity through opts', async () => {
        await svc.callModuleAsUser('abcfold', 1, 'slurm', 'GET', '/external/jobs/7', { caller: 'someone-else' });
        expect(calls[0].caller).toBe('abcfold');
    });
    const refused = async (caller, userId, target, reason) => {
        const r = await svc.callModuleAsUser(caller, userId, target, 'GET', '/external/jobs/7');
        expect(r).toMatchObject({ ok: false, status: 0, refused: true, reason });
        expect(calls).toHaveLength(0);                                        // never reached the target, no token minted
        expect(auditRows).toHaveLength(1);
        expect(auditRows[0]).toMatchObject({ module_id: caller, user_id: userId, outcome: 'refused', reason });
    };
    test('refused: module has not declared actsAsUsers', () => refused('plain', 1, 'slurm', 'not_declared'));
    test('refused: unknown module', () => refused('ghost', 1, 'slurm', 'not_declared'));
    test('refused: target not in the module\'s requires', () => refused('lonely', 1, 'slurm', 'not_required'));
    test('refused: inactive user', () => refused('abcfold', 2, 'slurm', 'user_unavailable'));
    test('refused: no-login account', () => refused('abcfold', 3, 'slurm', 'user_unavailable'));
    test('refused: pending registration', () => refused('abcfold', 4, 'slurm', 'user_unavailable'));
    test('refused: deleted / unknown / invalid user id', async () => {
        await refused('abcfold', 99, 'slurm', 'user_unavailable');
        auditRows.length = 0;
        expect((await svc.callModuleAsUser('abcfold', 'x', 'slurm', 'GET', '/a')).reason).toBe('user_unavailable');
    });
    test('refused: the user may not use the calling module (grant removed)', () => refused('abcfold', 5, 'slurm', 'no_access'));
    test('a failure from the target is reported and audited as failed', async () => {
        const r = await svc.callModuleAsUser('abcfold', 1, 'slurm', 'GET', '/nope/x');
        expect(r.ok).toBe(false);
        expect(auditRows[0]).toMatchObject({ outcome: 'failed', status: 404 });
    });
});

describe('the background token is only good on its own module', () => {
    const token = (bg) => signAccessToken({ sub: 1, username: 'alice', bg }, { expiresIn: '60s' });
    test('on the target module it is accepted (via the gate)', async () => {
        const r = await request(app).get(`${config.apiBasePath}/slurm/external/jobs/1`).set('Authorization', `Bearer ${token({ by: 'abcfold', target: 'slurm' })}`).set(HEADER, createDelegation({ caller: 'abcfold', target: 'slurm', authorization: `Bearer ${token({ by: 'abcfold', target: 'slurm' })}` }));
        expect(r.status).toBe(200);
    });
    test('on a core route it is refused (401)', async () => {
        const r = await request(app).get(`${config.apiBasePath}/users`).set('Authorization', `Bearer ${token({ by: 'abcfold', target: 'slurm' })}`);
        expect(r.status).toBe(401);
    });
    test('on another module\'s path it is refused (401)', async () => {
        const r = await request(app).get(`${config.apiBasePath}/slurm-evil/x`).set('Authorization', `Bearer ${token({ by: 'abcfold', target: 'slurm' })}`);
        expect(r.status).toBe(404);   // prefix match is on whole path segments: /slurm-evil is not /slurm
        const wrong = await request(app).get(`${config.apiBasePath}/users`).set('Authorization', `Bearer ${token({ by: 'abcfold', target: 'abcfold' })}`);
        expect(wrong.status).toBe(401);
    });
    test('a token for an unknown target module is refused', async () => {
        const r = await request(app).get(`${config.apiBasePath}/slurm/external/jobs/1`).set('Authorization', `Bearer ${token({ by: 'abcfold', target: 'ghost' })}`);
        expect(r.status).toBe(401);
    });
});

describe('getUserWorkspacePathForUserId', () => {
    test('active user of the module: the workspace, audited', async () => {
        expect(await svc.getUserWorkspacePathForUserId('abcfold', 1)).toEqual({ active: true, path: '/ws/1', reason: null });
        expect(auditRows[0]).toMatchObject({ module_id: 'abcfold', user_id: 1, method: 'WORKSPACE', outcome: 'ok' });
    });
    test('refused for a disabled user, a user without module access, and a module that did not declare actsAsUsers', async () => {
        for (const [caller, id] of [['abcfold', 2], ['abcfold', 5], ['plain', 1]]) {
            expect(await svc.getUserWorkspacePathForUserId(caller, id)).toEqual({ active: false, path: null, reason: 'forbidden' });
        }
        expect(auditRows.map((a) => a.outcome)).toEqual(['refused', 'refused', 'refused']);
    });
});
