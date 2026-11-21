// WebSocket upgrades for modules (services/moduleUpgrade.js): over a real HTTP server and raw sockets, core must
// authenticate and check module/page access BEFORE a module's handler gets the socket, strip the token, and refuse
// everything for modules that registered nothing.
const http = require('http');
const net = require('net');
const { createModuleUpgradeService, splitToken, normalizeHandlerPath } = require('../src/core/services/moduleUpgrade');

const USERS = {
    admin: { id: 1, username: 'adm', roles: ['administrator'] },
    user: { id: 2, username: 'u', roles: ['facility_user'] },
    nogrant: { id: 3, username: 'n', roles: ['facility_user'] },
    nopage: { id: 4, username: 'p', roles: ['facility_user'] },
    view: { id: 5, username: 'v', roles: ['facility_user'], viewAs: { mode: 'user' } }
};
const GRANTED = new Set(['admin', 'user', 'nopage', 'view']);   // by token
const PAGE_OK = new Set(['admin', 'user']);
const MODULES = [{ id: 'desk', mountPath: '/desk' }, { id: 'quiet', mountPath: '/quiet' }, { id: 'desk2', mountPath: '/desk/sub' }];

let server; let port; let svc; let seen;
beforeAll(async () => {
    svc = createModuleUpgradeService({
        apiBasePath: '/api',
        getModules: () => MODULES,
        loadUser: async (token) => { if (!USERS[token]) throw new Error('bad token'); return { ...USERS[token], _t: token }; },
        loadUserById: async (id) => { const t = { 1: 'admin', 2: 'user', 3: 'nogrant' }[id]; return t ? { ...USERS[t], _t: t } : null; },
        canAccess: async (user, moduleId) => GRANTED.has(user._t) && moduleId !== 'none',
        canAccessPage: async (user, moduleId, page) => PAGE_OK.has(user._t) && page === 'remote',
        logger: { error: () => {} }
    });
    seen = [];
    svc.register('desk', true, '/tunnel', (req, socket) => { seen.push({ url: req.url, query: req.query, user: req.user.username, rest: req.upgradePath, moduleId: req.moduleId }); socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); socket.end(); });
    svc.register('desk', true, '/guarded', (req, socket) => { seen.push({ url: req.url, guarded: true }); socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n'); socket.end(); }, { page: 'remote' });
    // identify: the module proves who it is with its own credential (a cookie), core loads that user and still checks access
    svc.register('desk', true, '/ticket', (req, socket) => { seen.push({ url: req.url, query: req.query, user: req.user.username, ticket: true }); socket.write('HTTP/1.1 101 Switching Protocols\r\n\r\n'); socket.end(); },
        { identify: async (req) => { const m = /(?:^|; )sess=([a-z0-9]+)/.exec(req.headers.cookie || ''); if (m && m[1] === 'boom') throw new Error('x'); return { s1: 2, s3: 3, s9: 99, sbad: null }[m && m[1]] ?? null; } });
    server = http.createServer((req, res) => res.end('http'));
    svc.attach(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { seen.length = 0; });

function upgrade(path, { headers = {}, upgradeHeader = 'websocket' } = {}) {
    return new Promise((resolve) => {
        const s = net.connect(port, '127.0.0.1', () => {
            const h = { Host: 'x', Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', ...headers };
            if (upgradeHeader) h.Upgrade = upgradeHeader;
            s.write(`GET ${path} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
        });
        let data = '';
        s.on('data', (d) => { data += d; });
        s.on('close', () => resolve(data.split('\r\n')[0] || 'closed'));
        s.on('error', () => resolve('error'));
    });
}

describe('module WebSocket upgrades', () => {
    test('a logged-in user with module access reaches the handler; token is removed, other query kept', async () => {
        const status = await upgrade('/api/desk/tunnel?token=user&width=800&x=1');
        expect(status).toMatch(/101/);
        expect(seen).toEqual([{ url: '/api/desk/tunnel?width=800&x=1', query: { width: '800', x: '1' }, user: 'u', rest: '/tunnel', moduleId: 'desk' }]);
    });
    test('the Authorization header works too (non-browser clients)', async () => {
        expect(await upgrade('/api/desk/tunnel', { headers: { Authorization: 'Bearer admin' } })).toMatch(/101/);
        expect(seen[0].user).toBe('adm');
    });
    test('no token / bad token: 401, handler never called', async () => {
        expect(await upgrade('/api/desk/tunnel')).toMatch(/401/);
        expect(await upgrade('/api/desk/tunnel?token=bogus')).toMatch(/401/);
        expect(seen).toEqual([]);
    });
    test('a user without access to the module gets 404 (same as the HTTP gate)', async () => {
        expect(await upgrade('/api/desk/tunnel?token=nogrant')).toMatch(/404/);
        expect(seen).toEqual([]);
    });
    test('a module with no handler registered is refused, whoever asks (even an administrator)', async () => {
        expect(await upgrade('/api/quiet/anything?token=admin')).toMatch(/404/);
        expect(await upgrade('/api/desk/other?token=admin')).toMatch(/404/);   // desk has a handler, but not for this path
        expect(seen).toEqual([]);
    });
    test('paths that are not under any module are refused', async () => {
        expect(await upgrade('/api/auth/login?token=admin')).toMatch(/404/);
        expect(await upgrade('/?token=admin')).toMatch(/404/);
        expect(await upgrade('/api/deskx/tunnel?token=admin')).toMatch(/404/);
        expect(seen).toEqual([]);
    });
    test('the longest mount path wins (desk2 mounted under /desk/sub has no handler: 404, not desk\'s)', async () => {
        expect(await upgrade('/api/desk/sub/tunnel?token=admin')).toMatch(/404/);
        expect(seen).toEqual([]);
    });
    test('a handler registered with { page } also needs that page', async () => {
        expect(await upgrade('/api/desk/guarded?token=nopage')).toMatch(/404/);
        expect(await upgrade('/api/desk/guarded?token=user')).toMatch(/101/);
        expect(seen.map((s) => s.guarded)).toEqual([true]);
    });
    test('"view as" identities are refused', async () => {
        expect(await upgrade('/api/desk/tunnel?token=view')).toMatch(/403/);
        expect(seen).toEqual([]);
    });
    test('a request that is not a WebSocket upgrade is refused', async () => {
        expect(await upgrade('/api/desk/tunnel?token=user', { upgradeHeader: 'h2c' })).toMatch(/400/);
        expect(seen).toEqual([]);
    });
    test('normal HTTP on the same server is untouched', async () => {
        const body = await new Promise((r) => http.get({ port, host: '127.0.0.1', path: '/api/desk/tunnel' }, (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => r(d)); }));
        expect(body).toBe('http');
    });
});

describe('options.identify (module-vouched identity)', () => {
    const cookie = (v) => ({ headers: { Cookie: `sess=${v}` } });
    test('the module credential identifies the user; the URL, including a third-party `token` param, is left alone', async () => {
        expect(await upgrade('/api/desk/ticket?token=GUAC&GUAC_ID=c1', cookie('s1'))).toMatch(/101/);
        expect(seen).toEqual([{ url: '/api/desk/ticket?token=GUAC&GUAC_ID=c1', query: { token: 'GUAC', GUAC_ID: 'c1' }, user: 'u', ticket: true }]);
    });
    test('an app JWT in ?token= is NOT accepted on such a handler', async () => {
        expect(await upgrade('/api/desk/ticket?token=admin')).toMatch(/401/);
        expect(seen).toEqual([]);
    });
    test('unknown/missing credential, identify throwing, or a user that no longer exists: 401', async () => {
        expect(await upgrade('/api/desk/ticket')).toMatch(/401/);
        expect(await upgrade('/api/desk/ticket', cookie('sbad'))).toMatch(/401/);
        expect(await upgrade('/api/desk/ticket', cookie('boom'))).toMatch(/401/);
        expect(await upgrade('/api/desk/ticket', cookie('s9'))).toMatch(/401/);
        expect(seen).toEqual([]);
    });
    test('core still checks module access for the identified user (revoked user refused at reconnect)', async () => {
        expect(await upgrade('/api/desk/ticket', cookie('s3'))).toMatch(/404/);
        expect(seen).toEqual([]);
    });
});

describe('registration rules', () => {
    const mk = () => createModuleUpgradeService({ apiBasePath: '/api', getModules: () => [], loadUser: async () => null, canAccess: async () => true, canAccessPage: async () => true, logger: { error: () => {} } });
    test('a module whose manifest does not declare "websocket": true cannot register', () => {
        expect(() => mk().register('desk', false, '/t', () => {})).toThrow(/"websocket": true/);
    });
    test('handler must be a function, path plain, no duplicates', () => {
        const s = mk();
        expect(() => s.register('desk', true, '/t', 'nope')).toThrow(/function/);
        expect(() => s.register('desk', true, 'no-slash', () => {})).toThrow(/start with/);
        expect(() => s.register('desk', true, '/a/../b', () => {})).toThrow();
        s.register('desk', true, '/t', () => {});
        expect(() => s.register('desk', true, '/t/', () => {})).toThrow(/already/);
    });
    test('options.identify must be a function', () => {
        expect(() => mk().register('desk', true, '/t', () => {}, { identify: 'x' })).toThrow(/identify/);
    });
    test('helpers', () => {
        expect(normalizeHandlerPath(undefined)).toBe('/');
        expect(normalizeHandlerPath('/a/')).toBe('/a');
        expect(splitToken('/x?token=abc&a=1&a=2')).toMatchObject({ url: '/x?a=1&a=2', token: 'abc' });
    });
});
