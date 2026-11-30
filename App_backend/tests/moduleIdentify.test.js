// A module's own sign-in for proxied applications (coreApi.registerIdentifiedRoute): the module says who the user is
// from its own cookie or ticket; core refuses cross-site requests, loads that user, refuses an account that can no
// longer sign in, and runs the module access check - on every request, for every method, on the listed paths only.
// Real auth middleware, real user loader, real access service and gate; only the database is a stand-in.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const active = { status: 'active', account_type: 'standard', registration_pending: 0 };
const users = {
    1: { username: 'alice', roles: ['facility_user'], ...active },      // may use pics
    3: { username: 'carol', roles: ['facility_user'], ...active },      // may not
    4: { username: 'gone', roles: ['facility_user'], ...active, status: 'deactivated' },
    5: { username: 'record', roles: ['facility_user'], ...active, account_type: 'record' },
    6: { username: 'pending', roles: ['facility_user'], ...active, registration_pending: 1 },
    9: { username: 'dev', roles: ['developer'], ...active }
};
let dbDown = false;
const fakeQuery = async (sql, params = []) => {
    if (dbDown) throw new Error('database is down');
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
const { setPublicRoutes, setQueryTokenRoutes } = require('../src/core/services/moduleRegistry');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');
const { createModuleIdentifyService, normalizeIdentifiedRoutes, hasDotSegment } = require('../src/core/services/moduleIdentify');
const { createModuleUpgradeService } = require('../src/core/services/moduleUpgrade');
const { trustedOrigins, crossSiteRefusal } = require('../src/core/services/crossSite');
const { signAccessToken } = require('../src/core/services/jwtService');
const { createDelegation, HEADER: DELEGATION_HEADER } = require('../src/core/services/moduleDelegation');
const { authenticateToken, authenticateTokenFromHeaderOrQuery, loadActiveUserById } = require('../src/core/middleware/auth');
const { redactUrl } = require('../src/core/services/logger');

setPublicRoutes('pics', [{ method: 'GET', path: '/proxy/health' }, { method: 'GET', path: '/open/*' }]);
setQueryTokenRoutes('pics', [{ method: 'GET', path: '/proxy/report' }, { method: 'GET', path: '/images/*' }]);

const rules = [{ module_id: 'pics', subject_type: 'user', subject_id: 1 }, { module_id: 'pics', subject_type: 'user', subject_id: 4 }];
let revoked = false;
const access = createModuleAccessService({
    query: async (sql) => (sql.includes('setup_module_page') || sql.includes('setup_module_access_roles') ? [] : (revoked ? [{ module_id: 'pics', subject_type: 'user', subject_id: 99 }] : rules)),
    superuserRole: '', isOpenPage: () => false, getModuleList: () => [], getRequires: (id) => (id === 'caller' ? ['pics'] : [])
});

const warnings = [];
const trusted = trustedOrigins({ frontendUrl: 'https://facility.example.org/app', corsOrigins: 'http://10.1.2.3, http://dev.example.org:3000' });
const identifyService = createModuleIdentifyService({
    loadActiveUser: loadActiveUserById, trusted, timeoutMs: 200,
    logger: { warn: (fields, message) => warnings.push({ ...fields, message }) }
});

// The module's own credential: a cookie "sess=<what identify answers>".
const asked = [];
const identify = async (req, { params }) => {
    const m = /(?:^|; )sess=([^;]+)/.exec(req.headers.cookie || '');
    const value = m && m[1];
    asked.push({ url: req.originalUrl, params, value });
    if (value === 'boom') throw new Error('bad cookie sess=boom?token=secret');
    if (value === 'hang') return new Promise(() => {});
    const answers = { alice: 1, aliceObject: { userId: '1' }, carol: 3, gone: 4, record: 5, pending: 6, nobody: 77, dev: 9, yes: true, list: ['1'], text: '1abc', neg: -1, empty: '' };
    return value in answers ? answers[value] : null;
};

const declared = normalizeIdentifiedRoutes([{ path: '/proxy' }, { path: '/sessions/:id/proxy/' }, { path: '/console' }], 'pics');
identifyService.register('pics', declared, '/proxy', { identify });
identifyService.register('pics', declared, '/sessions/:id/proxy', { identify });
identifyService.register('pics', declared, '/console', { identify, page: 'console' });

const who = (req, res) => res.json({
    user: req.user ? req.user.username : null, by: (req.user && req.user.identifiedBy) || null,
    viewAs: (req.user && req.user.viewAs) || null, query: req.query, delegatedFrom: req.delegatedFrom || null, method: req.method
});
const app = express();
const router = express.Router();
router.use(who);
app.use('/pics', access.moduleAccessGate('pics', authenticateToken, authenticateTokenFromHeaderOrQuery, identifyService.signInFor), router);
app.use('/other', access.moduleAccessGate('other', authenticateToken, authenticateTokenFromHeaderOrQuery, identifyService.signInFor), router);

const upgraded = [];
const asks = [];
const upgradeService = createModuleUpgradeService({
    apiBasePath: '', getModules: () => [{ id: 'pics', mountPath: '/pics' }],
    loadUser: async () => ({ id: 1, username: 'alice' }), loadUserById: loadActiveUserById,
    refuseCrossSite: (req) => crossSiteRefusal(req, trusted, { safe: true }),
    canAccess: access.canAccess, canAccessPage: access.canAccessPage, logger: { error: () => {}, warn: () => {} }
});
const accept = (req, socket) => { upgraded.push(req.user.username); socket.end('HTTP/1.1 101 Switching Protocols\r\n\r\n'); };
upgradeService.register('pics', true, '/ws', accept, { identify: async (req) => { asks.push(1); return identify(req, { params: {} }); } });
upgradeService.register('pics', true, '/plain', accept);

let server; let port;
beforeAll((done) => {
    server = http.createServer(app);
    upgradeService.attach(server);
    server.listen(0, '127.0.0.1', () => { port = server.address().port; done(); });
});
afterAll((done) => { server.close(done); });
beforeEach(() => { asked.length = 0; asks.length = 0; upgraded.length = 0; warnings.length = 0; dbDown = false; revoked = false; access.invalidate(); });

const HOST = 'mff.local:8080';
// What a browser sends for the application's own request over plain HTTP: no Sec-Fetch-*, an Origin on a change.
const own = { Origin: `http://${HOST}` };
// Raw request: the path is sent exactly as written (no client-side resolving of "..").
function send(method, path, { cookie, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const all = { Host: HOST, ...(cookie ? { Cookie: `sess=${cookie}` } : {}), ...headers };
        const req = http.request({ host: '127.0.0.1', port, method, path, headers: all }, (res) => {
            let text = '';
            res.on('data', (d) => { text += d; });
            res.on('end', () => {
                let body = null;
                try { body = JSON.parse(text); } catch (_) { /* HEAD */ }
                resolve({ status: res.statusCode, headers: res.headers, body });
            });
        });
        req.on('error', reject);
        req.end();
    });
}
const statusOf = async (...args) => (await send(...args)).status;

const PARAMETER_FORMS = ['..;', '..;x=1', '.;', '.%2e;', '%2e%2e;a', '..%3b', '..;%2fa', 'a%2f..;', '..%00', 'x#/../..', 'x#'];

describe('a path the module signs in itself', () => {
    test('every method, the path itself and everything under it, as the user the module names', async () => {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
            for (const path of ['/pics/proxy', '/pics/proxy/', '/pics/proxy/api/tokens', '/pics/proxy/js/app.js']) {
                const r = await send(method, path, { cookie: 'alice', headers: own });
                expect([method, path, r.status, r.body.user, r.body.by]).toEqual([method, path, 200, 'alice', 'pics']);
            }
        }
        expect(await statusOf('HEAD', '/pics/proxy/x', { cookie: 'alice' })).toBe(200);
        expect((await send('GET', '/pics/proxy/x', { cookie: 'aliceObject' })).body.user).toBe('alice');
    });
    test('":name" segments reach identify() as params', async () => {
        expect(await statusOf('GET', '/pics/sessions/42/proxy/index.html', { cookie: 'alice' })).toBe(200);
        expect(await statusOf('DELETE', '/pics/sessions/a%20b/proxy', { cookie: 'alice', headers: own })).toBe(200);
        expect(asked.map((a) => a.params)).toEqual([{ id: '42' }, { id: 'a b' }]);
    });
    test('the Authorization header belongs to the proxied application: ignored, in both directions', async () => {
        const junk = await send('GET', '/pics/proxy/x', { cookie: 'alice', headers: { Authorization: 'Bearer apps-own-token' } });
        expect([junk.status, junk.body.user]).toEqual([200, 'alice']);
        const bearer = `Bearer ${signAccessToken({ sub: 1, username: 'alice' })}`;
        expect(await statusOf('GET', '/pics/proxy/x', { headers: { Authorization: bearer } })).toBe(401);
    });
    test('the query is left exactly as sent, including the application\'s own "token"', async () => {
        const r = await send('GET', '/pics/proxy/api/session?token=GUAC&ticket=T1', { cookie: 'alice' });
        expect(r.body.query).toEqual({ token: 'GUAC', ticket: 'T1' });
    });
    test('tells the browser to send its real Origin on the application\'s own requests', async () => {
        expect((await send('GET', '/pics/proxy/x', { cookie: 'alice' })).headers['referrer-policy']).toBe('same-origin');
    });
    test('module access is checked on every request, so a revoked user is out at once', async () => {
        expect(await statusOf('POST', '/pics/proxy/x', { cookie: 'carol', headers: own })).toBe(404);
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'alice' })).toBe(200);
        revoked = true;
        access.invalidate();
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'alice' })).toBe(404);
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'dev' })).toBe(200);
    });
    test('a delegation header gives no way round the access check', async () => {
        const authorization = `Bearer ${signAccessToken({ sub: 3, username: 'carol' })}`;
        const headers = { Authorization: authorization, [DELEGATION_HEADER]: createDelegation({ caller: 'caller', target: 'pics', authorization }) };
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'carol', headers })).toBe(404);
    });
    test('{ page } also needs that page', async () => {
        expect(await statusOf('GET', '/pics/console/x', { cookie: 'alice' })).toBe(403);
        expect(await statusOf('GET', '/pics/console/x', { cookie: 'dev' })).toBe(200);
    });
    test('no answer, a nonsense answer or an unknown user: 401', async () => {
        for (const cookie of [undefined, 'junk', 'nobody', 'yes', 'list', 'text', 'neg', 'empty']) {
            expect([cookie, await statusOf('GET', '/pics/proxy/x', { cookie })]).toEqual([cookie, 401]);
        }
    });
    test('an account that can no longer sign in is refused, whatever the module\'s cookie says', async () => {
        for (const cookie of ['gone', 'record', 'pending']) {
            expect([cookie, await statusOf('GET', '/pics/proxy/x', { cookie })]).toEqual([cookie, 401]);
        }
    });
    test('identify() throwing is 401 and no longer than a log line; not answering or a database error is 503', async () => {
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'boom' })).toBe(401);
        expect(warnings[0].message).toBe('identify() failed');
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'hang' })).toBe(503);
        dbDown = true;
        expect(await statusOf('GET', '/pics/proxy/x', { cookie: 'alice' })).toBe(503);
    });
    test('"." and ".." segments, encoded or not, are refused before identify() is asked', async () => {
        for (const path of ['/pics/proxy/../data', '/pics/proxy/a/./b', '/pics/proxy/%2e%2e/data', '/pics/proxy/.%2E', '/pics/proxy/a%2f..%2fb', '/pics/proxy/%5c..%5cx', '/pics/proxy/%E0%A4%A']) {
            expect([path, await statusOf('GET', path, { cookie: 'alice' })]).toEqual([path, 400]);
        }
        expect(asked).toEqual([]);
        expect(await statusOf('GET', '/pics/proxy/..hidden/a..b/.well-known', { cookie: 'alice' })).toBe(200);
        expect(hasDotSegment('/a/b.c/')).toBe(false);
    });
    test('the forms some servers behind a proxy read as "." or "..": ";" parameters, a NUL, a raw "#"', async () => {
        for (const segment of PARAMETER_FORMS) {
            const path = `/pics/proxy/${segment}/data`;
            expect([path, await statusOf('GET', path, { cookie: 'alice' })]).toEqual([path, 400]);
        }
        expect(asked).toEqual([]);
    });
    test('";" parameters on an ordinary segment, and dots, ";" or "#" in the query, are the application\'s own', async () => {
        for (const path of ['/pics/proxy/app;jsessionid=1/a', '/pics/proxy/...;/a', '/pics/proxy/a%23b', '/pics/proxy/x?next=/../a%23b&p=..;']) {
            expect([path, await statusOf('GET', path, { cookie: 'alice' })]).toEqual([path, 200]);
        }
    });
});

describe('"." and ".." paths on the other ways in', () => {
    test('a publicRoutes wildcard does not open such a path', async () => {
        expect(await statusOf('GET', '/pics/open/a/b.txt')).toBe(200);
        for (const segment of ['..', '.', '%2e%2e', '..%2f..', ...PARAMETER_FORMS]) {
            const path = `/pics/open/${segment}/data`;
            expect([path, await statusOf('GET', path)]).toEqual([path, 401]);
        }
    });
    test('a queryTokenRoutes wildcard does not take ?token= for such a path', async () => {
        const token = signAccessToken({ sub: 1, username: 'alice' });
        expect(await statusOf('GET', `/pics/images/a.png?token=${token}`)).toBe(200);
        for (const segment of ['..', '%2e%2e', '..;']) {
            const path = `/pics/images/${segment}/data`;
            expect([path, await statusOf('GET', `${path}?token=${token}`)]).toEqual([path, 401]);
        }
    });
});

describe('cross-site requests', () => {
    const browser = (site, origin) => ({ 'Sec-Fetch-Site': site, ...(origin ? { Origin: origin } : {}) });
    const evil = 'https://evil.example.com';
    test('with Sec-Fetch-Site (HTTPS, localhost)', async () => {
        const cases = [
            ['POST', browser('same-origin', `http://${HOST}`), 200],
            ['GET', browser('same-origin'), 200],
            ['GET', browser('none'), 200],
            ['POST', browser('none'), 403],
            ['GET', browser('cross-site'), 403],                                       // <img>, window.location, iframe
            ['POST', browser('cross-site', evil), 403],
            ['DELETE', browser('cross-site', 'null'), 403],
            ['GET', browser('same-site'), 403],                                        // a neighbouring host of the same site
            ['POST', browser('same-site', 'https://other.example.org'), 403],
            ['POST', browser('same-site', 'https://facility.example.org'), 200],       // FRONTEND_URL
            ['POST', browser('cross-site', 'http://dev.example.org:3000'), 200]        // CORS_ORIGINS
        ];
        for (const [method, headers, expected] of cases) {
            expect([method, headers, await statusOf(method, '/pics/proxy/x', { cookie: 'alice', headers })]).toEqual([method, headers, expected]);
        }
    });
    test('without it (plain HTTP): the Origin header decides, and a change must carry one', async () => {
        const cases = [
            ['POST', { Origin: `http://${HOST}` }, 200],
            ['POST', { Origin: `https://${HOST.toUpperCase()}` }, 200],
            ['PUT', { Origin: 'http://10.1.2.3' }, 200],
            ['POST', { Origin: evil }, 403],
            ['GET', { Origin: evil }, 403],
            ['POST', { Origin: 'http://mff.local:8081' }, 403],                        // same host, another port
            ['POST', { Origin: 'http://mff.local' }, 403],
            ['POST', { Origin: 'null' }, 403],
            ['POST', { Origin: '' }, 403],
            ['POST', { Origin: evil, 'X-Forwarded-Host': 'evil.example.com' }, 403],
            ['POST', {}, 403],
            ['PATCH', { Referer: `http://${HOST}/` }, 403],
            ['GET', {}, 200]
        ];
        for (const [method, headers, expected] of cases) {
            expect([method, headers, await statusOf(method, '/pics/proxy/x', { cookie: 'alice', headers })]).toEqual([method, headers, expected]);
        }
    });
    test('refused before identify() is asked, so a one-time ticket is not used up, and the log says why without the URL', async () => {
        expect(await statusOf('POST', '/pics/proxy/x?ticket=SECRET', { cookie: 'alice', headers: { Origin: evil } })).toBe(403);
        expect(asked).toEqual([]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0].origin).toBe(evil);
        expect(JSON.stringify(warnings)).not.toContain('SECRET');
    });
    test('trusted origins ignore paths, spaces and rubbish', () => {
        expect([...trustedOrigins({ frontendUrl: 'https://A.example.org/x/y', corsOrigins: ' http://b:1 ,, *, nonsense' })]).toEqual(['https://a.example.org', 'http://b:1']);
        expect([...trustedOrigins()]).toEqual([]);
    });
});

describe('everything outside the listed paths still needs core\'s token', () => {
    test('the module cookie opens nothing else', async () => {
        for (const path of ['/pics/data', '/pics/proxyx', '/pics/PROXY/x', '/pics//proxy/x', '/pics/%70roxy/x', '/pics/sessions/1', '/pics/sessions/1/2/proxy', '/pics/', '/other/proxy/x']) {
            expect([path, await statusOf('GET', path, { cookie: 'alice' })]).toEqual([path, 401]);
        }
        expect(asked).toEqual([]);
    });
    test('and there the token works as before', async () => {
        const r = await send('POST', '/pics/data', { headers: { Authorization: `Bearer ${signAccessToken({ sub: 1, username: 'alice' })}` } });
        expect([r.status, r.body.user, r.body.by]).toEqual([200, 'alice', null]);
    });
    test('publicRoutes stay public; an identified path wins over queryTokenRoutes', async () => {
        const open = await send('GET', '/pics/proxy/health');
        expect([open.status, open.body.user]).toEqual([200, null]);
        const token = signAccessToken({ sub: 1, username: 'alice' });
        expect(await statusOf('GET', `/pics/proxy/report?token=${token}`)).toBe(401);
        expect(await statusOf('GET', '/pics/proxy/report', { cookie: 'alice' })).toBe(200);
    });
});

describe('WebSocket upgrades with { identify }', () => {
    const upgrade = (path, headers = {}) => new Promise((resolve) => {
        const s = net.connect(port, '127.0.0.1', () => {
            const h = { Host: HOST, Connection: 'Upgrade', Upgrade: 'websocket', ...headers };
            s.write(`GET ${path} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
        });
        let data = '';
        s.on('data', (d) => { data += d; });
        s.on('close', () => resolve(data.split('\r\n')[0] || 'closed'));
        s.on('error', () => resolve('error'));
    });
    test('another site\'s page is refused before identify(); this app\'s pages and non-browser clients get in', async () => {
        for (const Origin of ['https://evil.example.com', 'null', 'http://mff.local:8081']) {
            expect(await upgrade('/pics/ws', { Origin, Cookie: 'sess=alice' })).toMatch(/403/);
        }
        expect(asks).toEqual([]);
        for (const headers of [{ Origin: `http://${HOST}` }, { Origin: 'https://facility.example.org' }, {}]) {
            expect(await upgrade('/pics/ws', { ...headers, Cookie: 'sess=alice' })).toMatch(/101/);
        }
        expect(upgraded).toEqual(['alice', 'alice', 'alice']);
    });
    test('a deactivated, no-login or pending account is refused', async () => {
        for (const cookie of ['gone', 'record', 'pending', 'yes']) {
            expect(await upgrade('/pics/ws', { Cookie: `sess=${cookie}` })).toMatch(/401/);
        }
        expect(upgraded).toEqual([]);
    });
    test('a "." or ".." path is refused before identify(), however the handler signs in', async () => {
        for (const segment of ['..', '%2e%2e', '..%2f..', ...PARAMETER_FORMS]) {
            for (const base of ['/pics/ws', '/pics/plain']) {
                const path = `${base}/${segment}/data?token=whatever`;
                expect([path, await upgrade(path, { Cookie: 'sess=alice' })]).toEqual([path, 'HTTP/1.1 400 Bad Request']);
            }
        }
        expect(asks).toEqual([]);
        expect(upgraded).toEqual([]);
    });
    test('handlers signed in by core\'s token are not affected by the Origin check', async () => {
        expect(await upgrade('/pics/plain?token=whatever', { Origin: 'https://evil.example.com' })).toMatch(/101/);
    });
});

describe('loadActiveUserById', () => {
    test('the same identity shape as other sign-ins, only for an account that can sign in', async () => {
        expect(await loadActiveUserById('1')).toEqual({ id: 1, username: 'alice', email: 'alice@x', group_id: null, roles: ['facility_user'] });
        for (const bad of [4, 5, 6, 77, 0, 1.5, true, ['1'], ' 1', '0x1', null, undefined, {}]) {
            expect([bad, await loadActiveUserById(bad)]).toEqual([bad, null]);
        }
    });
});

describe('manifest "identifiedRoutes" and registration', () => {
    let warn;
    beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => warn.mockRestore());
    test('plain paths with at least one fixed segment are kept', () => {
        expect(normalizeIdentifiedRoutes([{ path: '/proxy' }, { path: '/sessions/:id/proxy/' }, { path: '/:id/app' }, { path: '/proxy' }], 't'))
            .toEqual(['/proxy', '/sessions/:id/proxy', '/:id/app']);
        expect(warn).not.toHaveBeenCalled();
        expect(normalizeIdentifiedRoutes(undefined, 't')).toEqual([]);
    });
    test('the whole module, wildcards, a method and unsafe paths are dropped with a warning', () => {
        const bad = [{ path: '/' }, { path: '/:id' }, { path: '/:a/:b' }, { path: '/proxy/*' }, { path: '/*splat' }, { path: 'proxy' }, { path: '/a/../b' }, { path: '/a//b' }, { path: '/a(b)' }, { method: 'GET', path: '/proxy' }, { path: 7 }, '/proxy', null];
        expect(normalizeIdentifiedRoutes(bad, 't')).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(bad.length);
        expect(normalizeIdentifiedRoutes('nope', 't')).toEqual([]);
    });
    test('only a listed path can be registered, once, with an identify function', () => {
        const s = createModuleIdentifyService({ loadActiveUser: async () => null });
        expect(() => s.register('t', [], '/proxy', { identify })).toThrow(/does not list/);
        expect(() => s.register('t', ['/proxy'], '/proxy/deeper', { identify })).toThrow(/does not list/);
        expect(() => s.register('t', ['/proxy'], '/proxy', {})).toThrow(/identify/);
        s.register('t', ['/proxy'], '/proxy/', { identify });
        expect(() => s.register('t', ['/proxy'], '/proxy', { identify })).toThrow(/already/);
        expect(s.registeredPaths('t')).toEqual(['/proxy']);
        expect(s.signInFor('t', { path: '/proxy/x' })).not.toBeNull();
        s.unregisterModule('t');
        expect(s.signInFor('t', { path: '/proxy/x' })).toBeNull();
    });
});

describe('request log', () => {
    test('never carries a module\'s ticket either', () => {
        expect(redactUrl('/m/sessions/1/proxy/?ticket=abc&x=1&token=def')).toBe('/m/sessions/1/proxy/?ticket=[redacted]&x=1&token=[redacted]');
    });
});
