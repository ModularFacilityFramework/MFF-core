// The apps origin (services/appsOrigin.js): a second port for module paths flagged "origin": "apps". A fixture module
// goes through the REAL loader (a folder in a temp dir), with the real gate, sign-in, access, WebSocket and apps-port
// code, and is asked over two real listening ports. Only the database is a stand-in.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const active = { status: 'active', account_type: 'standard', registration_pending: 0 };
const users = {
    1: { username: 'alice', roles: ['facility_user'], ...active },      // may use apx
    3: { username: 'carol', roles: ['facility_user'], ...active },      // may not
    9: { username: 'dev', roles: ['developer'], ...active }
};
const fakeQuery = async (sql, params = []) => {
    if (sql.includes('FROM setup_module_access ') || sql.endsWith('FROM setup_module_access')) return [{ module_id: 'apx', subject_type: 'user', subject_id: 1 }];
    if (!sql.includes('FROM setup_users u')) return [];
    const u = users[params[0]];
    return u ? u.roles.map((role) => ({ ...u, role, group_id: null, email: `${u.username}@x` })) : [];
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const express = require('express');
const { readAppsSettings, appsCrossSiteRefusal, createAppsListener } = require('../src/core/services/appsOrigin');
const { createModuleIdentifyService, normalizeIdentifiedRoutes, normalizeAppsRoutes } = require('../src/core/services/moduleIdentify');
const { createModuleUpgradeService } = require('../src/core/services/moduleUpgrade');
const { trustedOrigins, crossSiteRefusal } = require('../src/core/services/crossSite');
const { signAccessToken } = require('../src/core/services/jwtService');
const { loadModules } = require('../src/core/services/moduleLoader');
const access = require('../src/core/services/moduleAccessService');
const { authenticateToken, authenticateTokenFromHeaderOrQuery, loadActiveUserById, loadUserFromToken } = require('../src/core/middleware/auth');
const { getModules } = require('../src/core/services/moduleRegistry');

const APP = 'http://app.localhost:3000';
const APPS = 'http://app.localhost:5001';

describe('the two .env settings', () => {
    const base = { appsOrigin: 'https://lab.example.org:8443', appsPort: '5001', backendPort: 5000, frontendUrl: 'https://lab.example.org/MFF', corsOrigins: 'https://lab.example.org, http://10.0.0.5' };

    test('both empty means no apps origin', () => {
        expect(readAppsSettings({ backendPort: 5000, frontendUrl: APP })).toBeNull();
        expect(readAppsSettings({ appsOrigin: '  ', appsPort: '' })).toBeNull();
    });
    test('a good pair gives an origin without a path, the port and the app\'s own origins', () => {
        expect(readAppsSettings({ ...base, appsOrigin: ' HTTPS://Lab.Example.org:8443/ ' })).toEqual({
            origin: 'https://lab.example.org:8443', port: 5001, appOrigins: ['https://lab.example.org', 'http://10.0.0.5']
        });
        expect(readAppsSettings({ ...base, appsOrigin: 'https://apps.lab.example.org:443' }).origin).toBe('https://apps.lab.example.org');
        expect(readAppsSettings({ appsOrigin: 'http://localhost:5001', appsPort: '5001', backendPort: 5000, frontendUrl: 'http://localhost:3000' }).origin).toBe('http://localhost:5001');
    });
    test.each([
        ['only the address', { appsPort: '' }, /both, or neither/],
        ['only the port', { appsOrigin: '' }, /both, or neither/],
        ['not an address', { appsOrigin: 'lab.example.org' }, /not an address|http/],
        ['another scheme', { appsOrigin: 'wss://lab.example.org:8443' }, /http/],
        ['a path', { appsOrigin: 'https://lab.example.org:8443/apps' }, /no path/],
        ['a query', { appsOrigin: 'https://lab.example.org:8443/?x=1' }, /no path/],
        ['an empty fragment', { appsOrigin: 'https://lab.example.org:8443/#' }, /no path/],
        ['a user name', { appsOrigin: 'https://u:p@lab.example.org:8443' }, /no path/],
        ['a host that would break the header', { appsOrigin: 'https://a;b.example.org' }, /host name|not an address/],
        ['a port that is not one', { appsPort: '70000' }, /port number/],
        ['a port with letters', { appsPort: '5001x' }, /port number/],
        ['the backend\'s own port', { appsPort: '5000' }, /differ from BACKEND_PORT/],
        ['no app address at all', { frontendUrl: '', corsOrigins: '' }, /FRONTEND_URL or CORS_ORIGINS/],
        ['the app\'s own origin', { appsOrigin: 'https://lab.example.org' }, /must differ/],
        ['the app\'s own origin with the default port written out', { appsOrigin: 'https://lab.example.org:443' }, /must differ/],
        ['an origin listed in CORS_ORIGINS', { appsOrigin: 'http://10.0.0.5' }, /must differ/],
        ['the app\'s host over the other scheme (HSTS would merge them)', { appsOrigin: 'http://lab.example.org' }, /must differ/]
    ])('refused: %s', (_name, change, message) => {
        expect(() => readAppsSettings({ ...base, ...change })).toThrow(message);
    });
});

describe('the cross-site rule of the apps port', () => {
    const rule = (method, headers, options) => appsCrossSiteRefusal({ method, headers: { host: '127.0.0.1:5001', ...headers } }, APPS, options);
    const nav = (dest, extra = {}) => ({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': dest, ...extra });

    test('lets in its own pages and the app opening it', () => {
        expect(rule('POST', { origin: APPS, 'sec-fetch-site': 'same-origin' })).toBeNull();
        expect(rule('POST', { origin: APPS })).toBeNull();                       // no Sec-Fetch (plain HTTP elsewhere)
        expect(rule('GET', {})).toBeNull();
        expect(rule('GET', { 'sec-fetch-site': 'none' })).toBeNull();
        expect(rule('GET', nav('iframe'))).toBeNull();
        expect(rule('GET', nav('document'))).toBeNull();
    });
    test('refuses everything else', () => {
        expect(rule('POST', nav('iframe', { origin: APP }))).toBeTruthy();         // same-site form POST
        expect(rule('HEAD', nav('document'))).toBeTruthy();
        expect(rule('GET', nav('image'))).toBeTruthy();
        expect(rule('GET', nav('frame'))).toBeTruthy();
        expect(rule('GET', { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })).toBeTruthy();
        expect(rule('GET', { 'sec-fetch-site': 'same-site' })).toBeTruthy();
        expect(rule('GET', { ...nav('iframe'), 'sec-fetch-site': 'cross-site' })).toBeTruthy();
        expect(rule('POST', { origin: APP })).toBeTruthy();                        // the app's origin is not "own" here
        expect(rule('POST', { origin: 'null' })).toBeTruthy();
        expect(rule('POST', {})).toBeTruthy();
        expect(rule('POST', { origin: 'http://127.0.0.1:5001' })).toBeTruthy();    // matching the Host header is not enough
        expect(rule('GET', { origin: APP }, { safe: true })).toBeTruthy();         // a WebSocket from the app's pages
        expect(rule('GET', { origin: APPS }, { safe: true })).toBeNull();
    });
});

describe('the manifest key', () => {
    test('only "apps" is known; any other value drops the whole entry', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const list = [{ path: '/a', origin: 'apps' }, { path: '/b' }, { path: '/c', origin: 'app' }, { path: '/d', origin: true }, { path: '/e', origin: null }];
        expect(normalizeIdentifiedRoutes(list, 't')).toEqual(['/a', '/b']);
        warn.mockRestore();
    });
    test('listed twice, the flag wins', () => {
        const list = [{ path: '/a' }, { path: '/a/', origin: 'apps' }, { path: '/b' }];
        expect(normalizeAppsRoutes(list, normalizeIdentifiedRoutes(list, 't'))).toEqual(['/a']);
        expect(normalizeAppsRoutes(undefined, [])).toEqual([]);
    });
});

// ── a fixture module on both ports ──────────────────────────────────────────

const MANIFEST = {
    id: 'apx', label: 'Apps fixture', version: '1.0.0', mountPath: '/apx', backendEntry: 'backend.js', websocket: true,
    identifiedRoutes: [{ path: '/sessions/:id/proxy', origin: 'apps' }, { path: '/plain' }, { path: '/sessions/:id/proxy/unflagged' }],
    // none of these may open an apps path on the app's own port, nor replace the sign-in on the apps port
    publicRoutes: [{ method: 'GET', path: '/open/*' }, { method: 'GET', path: '/sessions/:id/proxy/health' }],
    queryTokenRoutes: [{ method: 'GET', path: '/sessions/:id/proxy/report' }]
};
// The module answers EVERY path it is reached on, so anything let through by mistake shows.
const BACKEND = `
const express = require(${JSON.stringify(require.resolve('express'))});
module.exports = (coreApi) => {
    const identify = async (req) => { const m = /(?:^|; )sess=(\\d+)/.exec(req.headers.cookie || ''); return m ? Number(m[1]) : null; };
    coreApi.registerIdentifiedRoute('/sessions/:id/proxy', { identify });
    coreApi.registerIdentifiedRoute('/plain', { identify });
    coreApi.registerIdentifiedRoute('/sessions/:id/proxy/unflagged', { identify });
    const accept = (req, socket) => socket.end('HTTP/1.1 101 Switching Protocols\\r\\n\\r\\n');
    coreApi.registerUpgradeHandler('/sessions', accept, { identify });
    coreApi.registerUpgradeHandler('/events', accept);
    const router = express.Router();
    router.use('/sessions/:id/proxy/own-headers', (req, res) => {
        res.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
        res.end('x');
    });
    router.use('/sessions/:id/proxy/writehead-object', (req, res) => {
        res.writeHead(200, 'Fine', { 'content-security-policy': "default-src 'none'", 'set-cookie': ['a=1', 'b=2'] });
        res.end('x');
    });
    router.use('/sessions/:id/proxy/writehead-array', (req, res) => {
        res.writeHead(201, ['Content-Security-Policy', 'sandbox', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2']);
        res.end('x');
    });
    router.use('/sessions/:id/proxy/body', (req, res) => {
        let raw = '';
        req.on('data', (d) => { raw += d; });
        req.on('end', () => res.json({ parsed: req.body === undefined ? null : req.body, raw }));
    });
    router.use('/sessions/:id/proxy/boom', () => { throw new Error('module failed'); });
    router.use('/falls-through', (req, res, next) => next());
    router.use((req, res) => res.json({ reached: req.baseUrl + req.path, user: req.user ? req.user.username : null, appsOrigin: coreApi.appsOrigin }));
    return { router, moduleId: 'apx', label: 'Apps fixture' };
};
`;

const fixtures = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-apps-'));
fs.mkdirSync(path.join(fixtures, 'apx'));
fs.writeFileSync(path.join(fixtures, 'apx', 'module.manifest.json'), JSON.stringify(MANIFEST));
fs.writeFileSync(path.join(fixtures, 'apx', 'backend.js'), BACKEND);

// One whole core, wired as index.js wires it. `settings` null = no apps origin.
function buildCore(settings) {
    const listener = settings ? createAppsListener(settings) : null;
    const identify = createModuleIdentifyService({
        loadActiveUser: loadActiveUserById, trusted: trustedOrigins({ frontendUrl: APP }),
        appsOrigin: settings && settings.origin, logger: { warn: () => {} }
    });
    const upgrade = createModuleUpgradeService({
        apiBasePath: '/api', getModules, loadUser: loadUserFromToken, loadUserById: loadActiveUserById,
        refuseCrossSite: (req) => crossSiteRefusal(req, trustedOrigins({ frontendUrl: APP }), { safe: true }),
        isAppsOnly: identify.isAppsOnly,
        apps: settings && { allows: identify.allowsOnApps, refuseCrossSite: (req) => appsCrossSiteRefusal(req, settings.origin, { safe: true }) },
        canAccess: access.canAccess, canAccessPage: access.canAccessPage, logger: { error: () => {}, warn: () => {} }
    });
    const app = express();
    app.use(express.json());
    loadModules(app, {
        _upgrade: upgrade, _identify: identify, _apps: listener, appsOrigin: settings ? settings.origin : null,
        authenticateToken, authenticateTokenFromHeaderOrQuery, apiBasePath: '/api'
    }, { dir: fixtures });
    return { app, listener, upgrade };
}

const listenMain = (core) => new Promise((resolve) => {
    const server = http.createServer(core.app);
    core.upgrade.attach(server);
    server.listen(0, '127.0.0.1', () => resolve(server));
});

let main; let apps; let core; let logs;
beforeAll(async () => {
    logs = [jest.spyOn(console, 'log'), jest.spyOn(console, 'warn'), jest.spyOn(console, 'error')].map((s) => s.mockImplementation(() => {}));
    core = buildCore({ origin: APPS, port: 0, appOrigins: [APP, 'https://lab.example.org'] });
    main = await listenMain(core);
    apps = await core.listener.listen(0);
    core.upgrade.attachApps(apps);
});
afterAll(async () => {
    for (const server of [main, apps]) await new Promise((r) => server.close(r));
    fs.rmSync(fixtures, { recursive: true, force: true });
    logs.forEach((s) => s.mockRestore());
});

// The path is sent exactly as written.
function send(server, method, target, { cookie, headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const all = { ...(cookie ? { Cookie: `sess=${cookie}` } : {}), ...headers };
        if (body !== undefined) all['Content-Length'] = Buffer.byteLength(body);
        const req = http.request({ host: '127.0.0.1', port: server.address().port, method, path: target, headers: all }, (res) => {
            let text = '';
            res.on('data', (d) => { text += d; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(text); } catch (_) { /* not JSON */ }
                resolve({ status: res.statusCode, message: res.statusMessage, headers: res.headers, raw: res.rawHeaders, body: json, text });
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}
function upgradeStatus(server, target, { cookie, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
        const socket = net.connect(server.address().port, '127.0.0.1', () => {
            const lines = [`GET ${target} HTTP/1.1`, 'Host: x', 'Upgrade: websocket', 'Connection: Upgrade',
                ...(cookie ? [`Cookie: sess=${cookie}`] : []), ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`)];
            socket.write(`${lines.join('\r\n')}\r\n\r\n`);
        });
        let text = '';
        socket.on('data', (d) => { text += d; });
        socket.on('close', () => resolve(Number((/^HTTP\/1\.1 (\d{3})/.exec(text) || [])[1] || 0)));
        socket.on('error', reject);
        socket.setTimeout(3000, () => { socket.destroy(); });
    });
}

const bearer = (id) => ({ Authorization: `Bearer ${signAccessToken({ sub: id, username: users[id].username })}` });
const token = (id) => signAccessToken({ sub: id, username: users[id].username });
const P = '/api/apx/sessions/7/proxy';
const ownMain = { Origin: APP };

describe('on the app\'s own port an apps path does not exist', () => {
    test('whatever signs the request: the module\'s cookie, a developer\'s token, ?token=, a public route', async () => {
        const forms = [P, `${P}/`, `${P}/ui/index.html`, `${P}/health`, `${P}/report?token=${token(9)}`, `${P}/unflagged`,
            '/api/apx/Sessions/7/PROXY', '/api/apx/sessions/7/Proxy/ui', '/API/APX/sessions/7/proxy', '/api/apx/sessions/7/%70roxy',
            '/api/apx/%73essions/7/proxy', `${P}?x=1`, `${P}/..;/x`];
        for (const target of forms) {
            for (const options of [{ cookie: 1, headers: ownMain }, { headers: bearer(9) }, {}]) {
                const r = await send(main, 'GET', target, options);
                expect([target, r.status, r.body && r.body.reached]).toEqual([target, 404, undefined]);
            }
        }
        for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']) {
            expect([method, (await send(main, method, `${P}/api`, { cookie: 1, headers: bearer(9) })).status]).toEqual([method, 404]);
        }
    });
    test('everything else of the module works as before', async () => {
        expect((await send(main, 'GET', '/api/apx/plain', { cookie: 1, headers: ownMain })).body.user).toBe('alice');
        expect((await send(main, 'GET', '/api/apx/data', { headers: bearer(1) })).body.user).toBe('alice');
        expect((await send(main, 'GET', '/api/apx/open/page')).status).toBe(200);
        expect((await send(main, 'GET', '/api/apx/sessions/7/other', { headers: bearer(1) })).status).toBe(200);
        expect((await send(main, 'GET', '/api/apx/sessions/7/proxyx', { headers: bearer(1) })).status).toBe(200);
    });
    test('its WebSocket too, in any spelling; the module\'s other sockets work as before', async () => {
        for (const target of [`${P}/ws`, '/api/apx/sessions/7/PROXY/ws', '/api/apx/sessions/7/%70roxy/ws']) {
            expect([target, await upgradeStatus(main, target, { cookie: 1, headers: ownMain })]).toEqual([target, 404]);
        }
        expect(await upgradeStatus(main, '/api/apx/sessions/7/other/ws', { cookie: 1, headers: ownMain })).toBe(101);
        expect(await upgradeStatus(main, `/api/apx/events?token=${token(1)}`)).toBe(101);
    });
});

describe('on the apps port', () => {
    const own = { Origin: APPS, 'Sec-Fetch-Site': 'same-origin' };
    const frame = { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' };

    test('the module\'s own sign-in and the usual access check, every method', async () => {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
            const r = await send(apps, method, `${P}/api/tokens`, { cookie: 1, headers: own });
            expect([method, r.status, r.body.user]).toEqual([method, 200, 'alice']);
        }
        const r = await send(apps, 'GET', P, { cookie: 1, headers: own });
        expect(r.body).toEqual({ reached: '/api/apx/sessions/7/proxy', user: 'alice', appsOrigin: APPS });
        expect((await send(apps, 'GET', P, { headers: own })).status).toBe(401);
        expect((await send(apps, 'GET', P, { cookie: 3, headers: own })).status).toBe(404);     // no module access
        expect((await send(apps, 'GET', P, { cookie: 9, headers: own })).status).toBe(200);
    });
    test('neither a public route, nor ?token=, nor core\'s token signs anyone in', async () => {
        expect((await send(apps, 'GET', `${P}/health`)).status).toBe(401);
        expect((await send(apps, 'GET', `${P}/report?token=${token(9)}`)).status).toBe(401);
        expect((await send(apps, 'GET', P, { headers: bearer(9) })).status).toBe(401);
    });
    test('the app may open it in a window or frame; nothing else from another origin gets in', async () => {
        for (const dest of ['iframe', 'document']) {
            expect((await send(apps, 'GET', `${P}/ui/`, { cookie: 1, headers: { ...frame, 'Sec-Fetch-Dest': dest } })).status).toBe(200);
        }
        const refused = [
            ['GET', { ...frame, 'Sec-Fetch-Site': 'cross-site' }],
            ['GET', { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty', Origin: APP }],
            ['GET', { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' }],
            ['POST', { ...frame, Origin: APP }],
            ['POST', { Origin: APP }],
            ['POST', {}],
            ['POST', { Origin: `http://127.0.0.1:${apps.address().port}` }]
        ];
        for (const [method, headers] of refused) {
            expect([method, headers, (await send(apps, method, P, { cookie: 1, headers })).status]).toEqual([method, headers, 403]);
        }
    });
    test('every other path is 404', async () => {
        const others = ['/', '/api', '/api/health', '/api/config', '/api/modules', '/api/auth/me', '/api/public-files/logo.png',
            '/api/files/x', '/api/apx', '/api/apx/data', '/api/apx/plain', '/api/apx/open/page', '/api/apx/sessions/7/other',
            '/api/apx/sessions/7/proxyx', `${P}/unflagged`, `${P}/unflagged/x`, '/api/apx/sessions/7/PROXY',
            '/api/apx/sessions/7/%70roxy', '/api/apx/falls-through', '/api/other/sessions/7/proxy'];
        for (const target of others) {
            for (const method of ['GET', 'POST']) {
                const r = await send(apps, method, target, { cookie: 9, headers: { ...own, ...bearer(9) } });
                expect([method, target, r.status, r.body.reached]).toEqual([method, target, 404, undefined]);
            }
        }
    });
    test('a path with "." or ".." in any form is refused', async () => {
        for (const tail of ['/../../data', '/%2e%2e/x', '/..;/x', '/..%2fx', '/x#/../y']) {
            const r = await send(apps, 'GET', P + tail, { cookie: 1, headers: own });
            expect([tail, r.status]).toEqual([tail, 400]);
        }
    });
    test('who may frame it is core\'s decision on every answer; no X-Frame-Options, no CORS', async () => {
        const policy = `frame-ancestors ${APP} https://lab.example.org 'self'`;
        expect(core.listener.framePolicy).toBe(policy);
        const answers = [
            await send(apps, 'GET', P, { cookie: 1, headers: own }),
            await send(apps, 'GET', P, { headers: own }),
            await send(apps, 'GET', '/api/config'),
            await send(apps, 'OPTIONS', P, { headers: { Origin: APP, 'Access-Control-Request-Method': 'GET' } }),
            await send(apps, 'GET', `${P}/boom`, { cookie: 1, headers: own }),
            await send(apps, 'GET', `${P}/%`, { cookie: 1, headers: own })
        ];
        for (const r of answers) {
            expect(r.headers['content-security-policy']).toContain(policy);
            expect(r.headers['x-frame-options']).toBeUndefined();
            expect(r.headers['x-content-type-options']).toBe('nosniff');
            expect(r.headers['cross-origin-opener-policy']).toBe('same-origin');
            expect(Object.keys(r.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
        }
        expect(answers[4].status).toBe(500);
        expect(answers[4].text).not.toContain('module failed');
    });
    test('a module\'s (or proxied server\'s) own policy is kept, and core\'s is added to it, however the headers are written', async () => {
        const values = (r, name) => r.raw.reduce((all, v, i) => (i % 2 === 0 && v.toLowerCase() === name ? [...all, r.raw[i + 1]] : all), []);
        const policy = core.listener.framePolicy;
        const set = await send(apps, 'GET', `${P}/own-headers`, { cookie: 1, headers: own });
        expect(values(set, 'content-security-policy')).toEqual(['sandbox allow-scripts', policy]);
        const object = await send(apps, 'GET', `${P}/writehead-object`, { cookie: 1, headers: own });
        expect([object.status, object.message]).toEqual([200, 'Fine']);
        expect(values(object, 'content-security-policy')).toEqual(['default-src \'none\'', policy]);
        expect(values(object, 'set-cookie')).toEqual(['a=1', 'b=2']);
        const array = await send(apps, 'GET', `${P}/writehead-array`, { cookie: 1, headers: own });
        expect(array.status).toBe(201);
        expect(values(array, 'content-security-policy')).toEqual(['sandbox', policy]);
        expect(values(array, 'set-cookie')).toEqual(['a=1', 'b=2']);
    });
    test('request bodies reach the module unread', async () => {
        const body = JSON.stringify({ a: 1, pad: 'x'.repeat(2 * 1024 * 1024) });      // over core's 1 MB JSON limit
        const r = await send(apps, 'POST', `${P}/body`, { cookie: 1, headers: { ...own, 'Content-Type': 'application/json' }, body });
        expect([r.status, r.body.parsed, r.body.raw.length]).toEqual([200, null, body.length]);
    });
    test('WebSocket: only a flagged path, with the module\'s sign-in, from the apps origin', async () => {
        const status = (target, options) => upgradeStatus(apps, target, options);
        expect(await status(`${P}/ws`, { cookie: 1, headers: { Origin: APPS } })).toBe(101);
        expect(await status(`${P}/ws`, { cookie: 1 })).toBe(101);                             // not a browser
        expect(await status(`${P}/ws`, { headers: { Origin: APPS } })).toBe(401);
        expect(await status(`${P}/ws`, { cookie: 3, headers: { Origin: APPS } })).toBe(404);
        expect(await status(`${P}/ws`, { cookie: 1, headers: { Origin: APP } })).toBe(403);
        expect(await status(`${P}/ws`, { cookie: 1, headers: { Origin: APP, 'Sec-Fetch-Site': 'same-site' } })).toBe(403);
        expect(await status(`${P}/ws`, { cookie: 1, headers: { 'Sec-Fetch-Site': 'same-site' } })).toBe(403);
        expect(await status(`${P}/ws`, { cookie: 1, headers: { Origin: 'https://evil.example.com' } })).toBe(403);
        expect(await status(`/api/apx/events?token=${token(9)}`, { headers: { Origin: APPS } })).toBe(404);   // core-token socket
        expect(await status('/api/apx/sessions/7/other/ws', { cookie: 1, headers: { Origin: APPS } })).toBe(404);
        expect(await status(`${P}/unflagged/ws`, { cookie: 1, headers: { Origin: APPS } })).toBe(404);
        expect(await status('/api/apx/sessions/7/PROXY/ws', { cookie: 1, headers: { Origin: APPS } })).toBe(404);
        expect(await status(`${P}/../events`, { cookie: 1, headers: { Origin: APPS } })).toBe(400);
    });
    test('listens on 127.0.0.1 only, and a taken port is an error, not a silent no-op', async () => {
        expect(apps.address().address).toBe('127.0.0.1');
        await expect(createAppsListener({ origin: APPS, port: 0, appOrigins: [APP] }).listen(apps.address().port)).rejects.toThrow(/EADDRINUSE/);
    });
});

describe('a core with no apps origin set up', () => {
    test('says null and serves a flagged path nowhere; the rest of the module works', async () => {
        const plain = buildCore(null);
        const server = await listenMain(plain);
        try {
            expect(plain.listener).toBeNull();
            expect((await send(server, 'GET', P, { cookie: 1, headers: ownMain })).status).toBe(404);
            expect((await send(server, 'GET', P, { headers: bearer(9) })).status).toBe(404);
            expect(await upgradeStatus(server, `${P}/ws`, { cookie: 1, headers: ownMain })).toBe(404);
            expect((await send(server, 'GET', '/api/apx/data', { headers: bearer(1) })).body.appsOrigin).toBeNull();
        } finally {
            await new Promise((r) => server.close(r));
        }
    });
});
