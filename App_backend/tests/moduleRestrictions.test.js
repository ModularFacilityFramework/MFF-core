// coreApi.registerAccessRestriction: a module narrows itself, or one of its pages, to the users its own rule accepts.
// developer/administrator/SUPERUSER_ROLE are never asked, it can only take access away, and anything but `true` means no. Real auth middleware, real
// tokens, real access service, gate, identified route and WebSocket upgrade; only the database is a stand-in.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const account = { status: 'active', account_type: 'standard', registration_pending: 0 };
const users = {
    1: { username: 'owner', roles: ['facility_user'], ...account },
    2: { username: 'dev', roles: ['developer'], ...account },
    3: { username: 'boss', roles: ['administrator'], ...account },
    4: { username: 'root', roles: ['sysadmin'], ...account },          // SUPERUSER_ROLE
    5: { username: 'plain', roles: ['facility_user'], ...account }
};
const fakeQuery = async (sql, params = []) => {
    if (!sql.includes('FROM setup_users u')) return [];
    const u = users[params[0]];
    return u ? u.roles.map((role) => ({ ...u, role, group_id: null, email: `${u.username}@x` })) : [];
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));

const http = require('http');
const net = require('net');
const express = require('express');
const { setPublicRoutes } = require('../src/core/services/moduleRegistry');
const { createModuleRestrictionService } = require('../src/core/services/moduleRestrictions');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { createModuleIdentifyService, normalizeIdentifiedRoutes } = require('../src/core/services/moduleIdentify');
const { createModuleUpgradeService } = require('../src/core/services/moduleUpgrade');
const { signAccessToken } = require('../src/core/services/jwtService');
const { createDelegation, HEADER: DELEGATION_HEADER } = require('../src/core/services/moduleDelegation');
const { authenticateToken, authenticateTokenFromHeaderOrQuery, loadUserById, loadActiveUserById } = require('../src/core/middleware/auth');

const identity = (id) => ({ id, username: users[id].username, roles: [...users[id].roles], group_id: null });
const everyone = Object.keys(users).map(Number).map(identity);
const onlyOwner = (user) => user.username === 'owner';
const warned = [];
const newRestrictions = (extra = {}) => createModuleRestrictionService({ loadUser: loadUserById, logger: { warn: (m) => warned.push(m) }, superuserRole: 'sysadmin', ...extra });

describe('the rules themselves', () => {
    beforeEach(() => { warned.length = 0; });

    test('no rule: everyone passes, signed in or not', async () => {
        const r = newRestrictions();
        expect(await r.passes(null, 'desk')).toBe(true);
        expect(await r.passes(identity(5), 'desk', 'run')).toBe(true);
        expect([r.restricts('desk'), r.restrictedPages('desk')]).toEqual([false, []]);
    });

    test('only the value true lets a user through; no user never does', async () => {
        for (const [answer, expected] of [[true, true], [false, false], ['yes', false], [1, false], [{}, false], [undefined, false]]) {
            const r = newRestrictions();
            r.register('desk', [], () => answer);
            expect([answer, await r.passes(identity(1), 'desk')]).toEqual([answer, expected]);
            const later = newRestrictions();
            later.register('desk', [], async () => answer);
            expect([answer, await later.passes(identity(1), 'desk')]).toEqual([answer, expected]);
        }
        const r = newRestrictions();
        r.register('desk', [], () => true);
        expect(await r.passes(null, 'desk')).toBe(false);
        expect(await r.passes(undefined, 'desk')).toBe(false);
    });

    test('a throw or no answer in time is a no, logged once a minute', async () => {
        let clock = 0;
        const r = newRestrictions({ timeoutMs: 30, now: () => clock });
        r.register('boom', [], () => { throw new Error('config unreadable'); });
        r.register('hang', [], () => new Promise(() => {}));
        for (let i = 0; i < 3; i++) expect(await r.passes(identity(1), 'boom')).toBe(false);
        expect(await r.passes(identity(1), 'hang')).toBe(false);
        expect(warned).toHaveLength(2);
        expect(warned[0]).toContain('config unreadable');
        clock = 61 * 1000;
        await r.passes(identity(1), 'boom');
        expect(warned).toHaveLength(3);
    });

    test('several rules must all say yes, and a rule cannot change the identity it was given', async () => {
        const r = newRestrictions();
        r.register('desk', [], (u) => { u.roles.push('developer'); u.username = 'owner'; return true; });
        r.register('desk', [], onlyOwner);
        const plain = identity(5);
        expect(await r.passes(plain, 'desk')).toBe(false);
        expect(plain).toEqual(identity(5));
        expect(await r.passes(identity(1), 'desk')).toBe(true);
    });

    test('a registration core cannot make sense of closes the whole module, even if the module swallows the error', async () => {
        for (const bad of [[null], [onlyOwner, null], [onlyOwner, 'run'], [onlyOwner, { pages: 'run' }], [onlyOwner, { page: 'nope' }], [onlyOwner, { page: 7 }]]) {
            const r = newRestrictions();
            expect(() => r.register('desk', ['run'], ...bad)).toThrow('the whole module is closed');
            expect([bad.length, await r.passes(identity(1), 'desk')]).toEqual([bad.length, false]);
        }
        const fine = newRestrictions();
        fine.register('desk', ['run'], onlyOwner, {});
        fine.register('desk', ['run'], onlyOwner, { page: 'run' });
        expect([fine.restricts('desk'), fine.restricts('desk', 'run'), fine.restrictedPages('desk')]).toEqual([true, true, ['run']]);
        fine.unregisterModule('desk');
        expect(fine.restricts('desk')).toBe(false);
    });

    test('developer, administrator and the superuser role are never asked, whatever the rule says', async () => {
        const r = newRestrictions();
        r.register('desk', [], () => { throw new Error('asked'); });
        for (const id of [2, 3, 4]) expect(await r.passes(identity(id), 'desk')).toBe(true);
        expect(await r.passes(identity(1), 'desk')).toBe(false);
        expect(() => r.register('lab', [], 'not a function')).toThrow();   // closes the module to everyone else only
        expect([await r.passes(identity(3), 'lab'), await r.passes(identity(1), 'lab')]).toEqual([true, false]);
    });

    test('"view as": the viewed identity AND the developer behind it must both pass', async () => {
        const r = newRestrictions();
        r.register('desk', [], onlyOwner);
        const devAsOwner = { ...identity(1), viewAs: { realUserId: 2, realUsername: 'dev', mode: 'user' } };
        const ownerAsPlain = { ...identity(5), viewAs: { realUserId: 1, realUsername: 'owner', mode: 'user' } };
        const ownerAsRole = { ...identity(1), roles: ['facility_user'], viewAsRoleOnly: true, viewAs: { realUserId: 1, realUsername: 'owner', mode: 'role' } };
        expect(await r.passes(devAsOwner, 'desk')).toBe(true);
        expect(await r.passes({ ...identity(5), viewAs: { realUserId: 2, realUsername: 'dev', mode: 'user' } }, 'desk')).toBe(false);
        expect(await r.passes(ownerAsPlain, 'desk')).toBe(false);
        expect(await r.passes(ownerAsRole, 'desk')).toBe(true);
        expect(await r.passes({ ...identity(1), viewAs: { realUserId: 99 } }, 'desk')).toBe(false);
        const down = newRestrictions({ loadUser: async () => { throw new Error('database is down'); } });
        down.register('desk', [], () => true);
        expect(await down.passes(devAsOwner, 'desk')).toBe(false);
    });
});

// ── With core's access checks ───────────────────────────────────────────
// "desk" is closed to its owner; "lab" is open to facility users but its page "keys" is the owner's alone.
// The grants let the owner and plain use desk and lab, so every refusal below comes from the restriction.
const restrictions = newRestrictions();
restrictions.register('desk', [], onlyOwner);
restrictions.register('lab', ['bench', 'keys'], onlyOwner, { page: 'keys' });
const moduleList = [{ id: 'desk', requires: ['slurm'] }, { id: 'lab', requires: ['desk'] }, { id: 'slurm', requires: [] }];
const access = createModuleAccessService({
    restrictions,
    query: async (sql) => {
        if (sql.includes('setup_module_page') || sql.includes('setup_module_access_roles')) return [];
        return ['desk', 'lab'].flatMap((module_id) => [1, 5].map((subject_id) => ({ module_id, subject_type: 'user', subject_id })));
    },
    superuserRole: 'sysadmin', isOpenPage: () => true, getModuleList: () => moduleList,
    getRequires: (id) => (moduleList.find((m) => m.id === id) || { requires: [] }).requires
});
const names = async (check) => {
    const out = [];
    for (const u of everyone) if (await check(u)) out.push(u.username);
    return out;
};

describe('core asks the rule everywhere it says yes', () => {
    test('it never refuses developer/administrator, and never adds anyone the grants leave out', async () => {
        expect(await names((u) => access.canAccess(u, 'desk'))).toEqual(['owner', 'dev', 'boss', 'root']);
        expect(await names((u) => access.canAccess(u, 'lab'))).toEqual(['owner', 'dev', 'boss', 'root', 'plain']);
        const strict = createModuleAccessService({ restrictions: (() => { const r = newRestrictions(); r.register('desk', [], () => true); return r; })(), query: async () => [], superuserRole: '' });
        expect(await names((u) => strict.canAccess(u, 'desk'))).toEqual(['dev', 'boss']);   // no grant: still closed to the rest
    });

    test('module list, signed in and not', async () => {
        const ids = async (u) => (await access.filterModulesFor(u, moduleList)).map((m) => m.id);
        expect(await ids(identity(1))).toEqual(['desk', 'lab']);
        for (const id of [2, 3, 4]) expect(await ids(identity(id))).toEqual(['desk', 'lab', 'slurm']);
        expect(await ids(identity(5))).toEqual(['lab']);
        expect(access.anonymousModules(moduleList).map((m) => m.id)).toEqual(['lab', 'slurm']);
    });

    test('a restricted page: not allowed, not listed, not even named', async () => {
        const pages = [{ key: 'bench', label: 'Bench' }, { key: 'keys', label: 'Keys' }];
        const keys = pages.map((p) => p.key);
        expect(await names((u) => access.canAccessPage(u, 'lab', 'keys'))).toEqual(['owner', 'dev', 'boss', 'root']);
        expect(await access.allowedPagesFor(identity(5), 'lab', keys)).toEqual(['bench']);
        expect(await access.allowedPagesFor(identity(1), 'lab', keys)).toEqual(['bench', 'keys']);
        expect((await access.visiblePages(identity(5), 'lab', pages)).map((p) => p.key)).toEqual(['bench']);
        expect((await access.visiblePages(identity(1), 'lab', pages)).map((p) => p.key)).toEqual(['bench', 'keys']);
        expect((await access.visiblePages(undefined, 'lab', pages)).map((p) => p.key)).toEqual(['bench']);
        // a restricted module has no pages for anyone it refuses
        expect(await access.allowedPagesFor(identity(5), 'desk', ['one'])).toEqual([]);
        expect(await access.canAccessPage(identity(5), 'desk', 'one')).toBe(false);
    });

    test('acting for a user (delegation, background): a module that refuses the user does not serve them', async () => {
        expect(await access.canActFor(identity(5), 'desk')).toBe(false);   // plain may use lab, which requires desk
        expect(await access.canActFor(identity(2), 'desk')).toBe(true);
        expect(await access.canActFor(identity(1), 'desk')).toBe(true);
        expect(await access.canActFor(identity(2), 'slurm')).toBe(true);
    });

    const runPage = async (middleware, req) => {
        let status = 200;
        await middleware(req, { status: (s) => { status = s; return { json: () => {} }; } }, () => {});
        return status;
    };

    test('requirePage, also on a delegated call, and it never fails open on a restriction', async () => {
        const keys = access.requirePage('lab', 'keys');
        expect(await runPage(keys, { user: identity(5) })).toBe(403);
        expect(await runPage(keys, { user: identity(1) })).toBe(200);
        expect(await runPage(keys, { user: identity(2) })).toBe(200);
        expect(await runPage(keys, { user: identity(5), delegatedFrom: 'other' })).toBe(403);
        expect(await runPage(keys, { user: identity(1), delegatedFrom: 'other' })).toBe(200);
        expect(await runPage(access.requirePage('lab', 'bench'), { user: identity(5), delegatedFrom: 'other' })).toBe(200);
        expect(await runPage(access.requirePage('lab', ['keys', 'bench']), { user: identity(5) })).toBe(200);   // any one page
        const broken = createModuleAccessService({ restrictions, query: async () => [], superuserRole: '', isOpenPage: () => { throw new Error('registry broken'); } });
        expect(await runPage(broken.requirePage('lab', 'keys'), { user: identity(5) })).toBe(403);
        expect(await runPage(broken.requirePage('lab', 'bench'), { user: identity(5) })).toBe(200);   // grants alone still fail open
    });
});

describe('over HTTP and WebSocket', () => {
    const identifyService = createModuleIdentifyService({ loadActiveUser: loadActiveUserById, logger: { warn: () => {} } });
    identifyService.register('desk', normalizeIdentifiedRoutes([{ path: '/proxy' }], 'desk'), '/proxy', {
        identify: (req) => (/sess=(\d+)/.exec(req.headers.cookie || '') || [])[1]
    });
    setPublicRoutes('desk', [{ method: 'GET', path: '/health' }]);
    const app = express();
    const router = express.Router();
    router.use((req, res) => res.json({ user: req.user ? req.user.username : null, delegatedFrom: req.delegatedFrom || null }));
    app.use('/desk', access.moduleAccessGate('desk', authenticateToken, authenticateTokenFromHeaderOrQuery, identifyService.signInFor), router);
    const upgrades = [];
    const upgradeService = createModuleUpgradeService({
        apiBasePath: '', getModules: () => [{ id: 'desk', mountPath: '/desk' }],
        loadUser: async (token) => identity(Number(token)), loadUserById: loadActiveUserById,
        canAccess: access.canAccess, canAccessPage: access.canAccessPage, logger: { error: () => {}, warn: () => {} }
    });
    const accept = (req, socket) => { upgrades.push(req.user.username); socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n'); };
    upgradeService.register('desk', true, '/ws', accept);
    upgradeService.register('desk', true, '/own', accept, { identify: (req) => (/sess=(\d+)/.exec(req.headers.cookie || '') || [])[1] });

    let server; let port;
    beforeAll((done) => {
        server = http.createServer(app);
        upgradeService.attach(server);
        server.listen(0, '127.0.0.1', () => { port = server.address().port; done(); });
    });
    afterAll((done) => { server.close(done); });

    const bearer = (id, claim) => `Bearer ${signAccessToken({ sub: id, username: users[id].username, ...(claim ? { viewAs: claim } : {}) })}`;
    const get = (path, headers = {}) => new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path, headers }, (res) => {
            let text = '';
            res.on('data', (d) => { text += d; });
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
        }).on('error', reject);
    });
    const statuses = async (path, headersFor) => {
        const out = {};
        for (const u of everyone) out[u.username] = (await get(path, headersFor(u.id))).status;
        return out;
    };
    const allButPlain = { owner: 200, dev: 200, boss: 200, root: 200, plain: 404 };

    test('the module API answers 404, as for no access, to a user the rule refuses', async () => {
        expect(await statuses('/desk/api/things', (id) => ({ Authorization: bearer(id) }))).toEqual(allButPlain);
    });

    test('a path the module signs in itself is refused the same way', async () => {
        expect(await statuses('/desk/proxy/index.html', (id) => ({ Cookie: `sess=${id}` }))).toEqual(allButPlain);
    });

    test('a signed call from a module that requires it is refused too', async () => {
        const call = async (id) => {
            const authorization = bearer(id);
            return (await get('/desk/api/things', { Authorization: authorization, [DELEGATION_HEADER]: createDelegation({ caller: 'lab', target: 'desk', authorization }) })).status;
        };
        expect([await call(5), await call(3), await call(1)]).toEqual([404, 200, 200]);
    });

    test('"view as" shows what the viewed identity gets', async () => {
        const as = async (id, claim) => (await get('/desk/api/things', { Authorization: bearer(id, claim) })).status;
        expect(await as(2, { userId: 1 })).toBe(200);      // a developer viewing as the owner
        users[1].roles = ['developer'];
        expect(await as(1, { userId: 5 })).toBe(404);      // the owner (a developer here) viewing as someone refused
        // (view as a role: the rule would let the owner through, but a grant to a named user never counts then)
        expect(await as(1, { role: 'facility_user' })).toBe(404);
        users[1].roles = ['facility_user'];
        expect(await as(2, { role: 'developer' })).toBe(200);
    });

    test('a route the module declared public has no user to ask about and stays the module\'s to protect', async () => {
        expect((await get('/desk/health')).status).toBe(200);
    });

    test('WebSocket upgrades, with core\'s token and with the module\'s own sign-in', async () => {
        const upgrade = (path, headers = '') => new Promise((resolve, reject) => {
            const socket = net.connect(port, '127.0.0.1', () => {
                socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${headers}\r\n`);
            });
            let text = '';
            socket.on('data', (d) => { text += d; });
            socket.on('end', () => resolve(Number(text.split(' ')[1])));
            socket.on('error', reject);
        });
        upgrades.length = 0;
        expect([await upgrade('/desk/ws', 'Authorization: Bearer 5\r\n'), await upgrade('/desk/ws', 'Authorization: Bearer 3\r\n'), await upgrade('/desk/ws', 'Authorization: Bearer 1\r\n')]).toEqual([404, 101, 101]);
        expect([await upgrade('/desk/own', 'Cookie: sess=5\r\n'), await upgrade('/desk/own', 'Cookie: sess=1\r\n')]).toEqual([404, 101]);
        expect(upgrades).toEqual(['boss', 'owner', 'owner']);
    });
});
