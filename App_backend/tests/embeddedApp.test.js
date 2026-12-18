// coreApi.createEmbeddedApp (services/embeddedApp.js): ticket -> cookie, the proxy (HTTP and WebSocket), the hooks.
// The program is a small real HTTP server; core's own sign-in step for an identified route is imitated the way
// moduleIdentify.js does it (identify() -> req.user), so this tests what the helper does, not the gate.
const http = require('http');
const net = require('net');
const express = require('express');
const {
    createEmbeddedAppService, transformHtml, shimSource, rewriteLocation, matchesRoot, parseSetCookie, movedCookie, safeInside, readCookie
} = require('../src/core/services/embeddedApp');

const quiet = { warn: () => {}, error: () => {} };
let program; let programPort; let seen;
const sockets = new Set();
const renewals = [];
let server; let port; let appsOrigin; let reg; let embedded; let prepareCalls;

function startProgram() {
    seen = [];
    program = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body });
            if (req.url.startsWith('/page')) {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'", 'Set-Cookie': ['sess=abc; Path=/; HttpOnly'] });
                return res.end('<!doctype html><html><head><title>t</title><link href="/assets/a.css" rel="stylesheet"><script src="/api/x.js"></script></head><body><a href="/other">o</a><img src="//cdn.example/x.png"><form action="/api/post"></form></body></html>');
            }
            if (req.url.startsWith('/redirect')) { res.writeHead(302, { Location: '/login?next=/a' }); return res.end(); }
            if (req.url.startsWith('/guarded')) {
                if (String(req.headers.cookie || '').includes('tok=good')) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('in'); }
                res.writeHead(401, { 'Content-Type': 'text/plain' }); return res.end('login please');
            }
            if (req.url.startsWith('/redirect-abs')) { res.writeHead(302, { Location: `http://127.0.0.1:${programPort}/z` }); return res.end(); }
            if (req.url.startsWith('/echo')) { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': ['other=1; Path=/'] }); return res.end(JSON.stringify({ body })); }
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            return res.end('plain');
        });
    });
    // WebSocket: 101 and echo
    program.on('upgrade', (req, socket) => {
        seen.push({ upgrade: true, url: req.url, headers: req.headers });
        socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
        socket.on('data', (d) => socket.write(`echo:${d}`));
        socket.on('error', () => {});
    });
    program.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
    return new Promise((r) => program.listen(0, '127.0.0.1', () => { programPort = program.address().port; r(); }));
}

beforeAll(async () => {
    await startProgram();
    appsOrigin = 'https://apps.test:8444';
    const service = createEmbeddedAppService({
        apiBasePath: '/api',
        getAppsOrigin: () => appsOrigin,
        authenticateToken: (req, res, next) => {
            if (req.headers.authorization === 'Bearer good') { req.user = { id: 7, username: 'u' }; return next(); }
            if (req.headers.authorization === 'Bearer view') { req.user = { id: 7, username: 'u', viewAs: { mode: 'user' } }; return next(); }
            return res.status(401).json({ error: 'no' });
        },
        logger: quiet
    });
    reg = {};
    prepareCalls = [];
    const router = express.Router();
    embedded = service.create('demo', {
        mountPath: '/demo',
        registerIdentifiedRoute: (p, o) => { reg.path = p; reg.identify = o.identify; },
        registerUpgradeHandler: (p, h, o) => { reg.upgradePath = p; reg.upgrade = h; reg.identifyUp = o.identify; },
        onUserSignOut: (h) => { reg.signOut = h; }
    }, {
        router,
        target: () => `http://127.0.0.1:${programPort}`,
        rootPaths: ['/api', '/assets'],
        prepare: async ({ user }) => { prepareCalls.push(user.id); if (user.id === 99) throw Object.assign(new Error('no account'), { status: 403 }); return { data: { token: 'T7' }, cookies: { app: 'jar1' } }; },
        upstream: async ({ session, path }) => ({ headers: { 'x-app-token': session.data.token, 'x-path': path }, cookies: { extra: 'e1' } }),
        intercept: async ({ user, req, res, path }) => {
            if (path !== '/_signin' || req.method !== 'POST') return false;
            res.json({ for: user.id, viaCookie: Boolean(req.headers.cookie) });
            return true;
        },
        transformHtml: async ({ html, user }) => html.replace('<title>t</title>', `<title>t</title><!--for ${user.id}-->`),
        responseHeaders: { 'Document-Isolation-Policy': 'isolate-and-require-corp' },
        upstreamResponse: async ({ status, path }) => { renewals.push([status, path]); return status === 401 ? { retryWith: { cookies: { tok: 'good' } } } : null; },
        injectScript: async ({ user }) => `window.MFF_USER=${user.id};`
    });

    const app = express();
    app.use(express.json());
    // what core does for an identified route: identify(), then req.user
    app.use('/api/demo', async (req, res, next) => {
        if (req.path === reg.path || req.path.startsWith(`${reg.path}/`)) {
            const who = await reg.identify(req);
            if (!who) return res.status(401).json({ error: 'Authentication required' });
            req.user = { id: who };
        }
        return next();
    }, router);
    server = http.createServer(app);
    server.on('upgrade', async (req, socket, head) => {
        const who = await reg.identifyUp(req);
        if (!who) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
        req.user = { id: who };
        return reg.upgrade(req, socket, head);
    });
    server.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
afterAll(async () => {
    for (const c of sockets) c.destroy();
    await new Promise((r) => server.close(r));
    await new Promise((r) => program.close(r));
});
beforeEach(() => { renewals.length = 0; seen.length = 0; prepareCalls.length = 0; appsOrigin = 'https://apps.test:8444'; });

const call = (path, { method = 'GET', headers = {}, body } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined
});

async function signedIn(to) {
    const t = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: to ? { to } : {} });
    const { url } = await t.json();
    const inner = url.replace('https://apps.test:8444', '');
    const first = await call(inner);
    const cookie = first.headers.get('set-cookie').split(';')[0];
    return { cookie, first, url };
}

describe('the ticket', () => {
    test('needs core\'s own sign-in', async () => {
        expect((await call('/api/demo/app-ticket', { method: 'POST' })).status).toBe(401);
    });
    test('is refused while viewing as another person', async () => {
        const res = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer view' } });
        expect(res.status).toBe(403);
    });
    test('says so when the apps address is not set up', async () => {
        appsOrigin = null;
        const res = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' } });
        expect(res.status).toBe(409);
        expect((await res.json()).error).toMatch(/APPS_ORIGIN/);
    });
    test('answers with the program\'s address on the apps origin', async () => {
        const res = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { to: '/projects?id=3' } });
        expect(res.status).toBe(200);
        const { url, expiresIn, base } = await res.json();
        expect(url).toMatch(/^https:\/\/apps\.test:8444\/api\/demo\/app\/projects\?id=3&ticket=[0-9a-f]{64}$/);
        expect(expiresIn).toBe(60);
        expect(base).toBe('/api/demo/app');
        expect(prepareCalls).toEqual([7]);
    });
    test('an address inside the program that is not a plain path is refused', async () => {
        for (const to of ['//evil.example/x', 'http://evil.example/', '/a/../b', '/a b']) {
            const res = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { to } });
            expect(res.status).toBe(400);
        }
    });
    test('a refusal from prepare() is passed on', async () => {
        const router = express.Router();
        const svc = createEmbeddedAppService({ apiBasePath: '/api', getAppsOrigin: () => 'https://a.test', authenticateToken: (req, res, next) => { req.user = { id: 99 }; next(); }, logger: quiet });
        svc.create('x', { mountPath: '/x', registerIdentifiedRoute: () => {}, registerUpgradeHandler: () => {} }, {
            router, target: 'http://127.0.0.1:1', prepare: async () => { throw Object.assign(new Error('no account'), { status: 403 }); }
        });
        const app = express(); app.use(express.json()); app.use('/api/x', router);
        const s = http.createServer(app); await new Promise((r) => s.listen(0, '127.0.0.1', r));
        const res = await fetch(`http://127.0.0.1:${s.address().port}/api/x/app-ticket`, { method: 'POST' });
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe('no account');
        await new Promise((r) => s.close(r));
    });
});

describe('ticket -> cookie', () => {
    test('the ticket gives an HttpOnly cookie once and the person is sent on without it', async () => {
        const { first, url } = await signedIn('/page');
        expect(first.status).toBe(303);
        const cookie = first.headers.get('set-cookie');
        expect(cookie).toMatch(/^mffembed_demo=[0-9a-f]{64}; Path=\/api\/demo\/app; HttpOnly; SameSite=Lax/);
        expect(cookie).toMatch(/; Secure/);
        expect(first.headers.get('location')).toBe('/api/demo/app/page');
        // used up
        const again = await call(url.replace('https://apps.test:8444', ''));
        expect(again.status).toBe(401);
    });
    test('no cookie and no ticket is refused, and the program is not asked', async () => {
        expect((await call('/api/demo/app/page')).status).toBe(401);
        expect((await call('/api/demo/app/page?ticket=nope')).status).toBe(401);
        expect(seen).toHaveLength(0);
    });
    test('a ticket is read on GET only', async () => {
        const t = await (await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' } })).json();
        const ticket = t.url.split('ticket=')[1];
        expect((await call(`/api/demo/app/page?ticket=${ticket}`, { method: 'POST', body: { a: 1 } })).status).toBe(401);
    });
});

describe('the proxy', () => {
    test('HTML: root paths move under the proxy, the scripts go in, frame blocking goes out', async () => {
        const { cookie } = await signedIn();
        const res = await call('/api/demo/app/page', { headers: { Cookie: cookie } });
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toMatch(/<head><script src="\/api\/demo\/app\/__mff\/shim\.js"><\/script><script src="\/api\/demo\/app\/__mff\/track\.js"><\/script><script src="\/api\/demo\/app\/__mff\/inject\.js"><\/script>/);
        expect(html).toContain('href="/api/demo/app/assets/a.css"');
        expect(html).toContain('src="/api/demo/app/api/x.js"');
        expect(html).toContain('action="/api/demo/app/api/post"');
        expect(html).toContain('href="/other"');                      // not one of the root paths
        expect(html).toContain('src="//cdn.example/x.png"');          // another host
        expect(res.headers.get('x-frame-options')).toBeNull();
        expect(res.headers.get('content-security-policy')).toBe("default-src 'self'");
        expect(Number(res.headers.get('content-length'))).toBe(Buffer.byteLength(html));
    });
    test('the program sees its own address, the hooks\' headers and cookies, and none of the browser\'s', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        await call('/api/demo/app/plain?x=1', { headers: { Cookie: `${cookie}; mff_session=SECRET`, Origin: 'https://apps.test:8444', Referer: 'https://apps.test:8444/api/demo/app/page?y=2', 'Accept-Encoding': 'gzip' } });
        const got = seen[0];
        expect(got.url).toBe('/plain?x=1');
        expect(got.headers.host).toBe(`127.0.0.1:${programPort}`);
        expect(got.headers.cookie).toBe('app=jar1; extra=e1');
        expect(got.headers.cookie).not.toMatch(/SECRET|mffembed/);
        expect(got.headers['x-app-token']).toBe('T7');
        expect(got.headers['x-path']).toBe('/plain');
        expect(got.headers.origin).toBe(`http://127.0.0.1:${programPort}`);
        expect(got.headers.referer).toBe(`http://127.0.0.1:${programPort}/page?y=2`);
        expect(got.headers['accept-encoding']).toBe('identity');
    });
    test('the program\'s own cookies stay on the server and go back on the next request', async () => {
        const { cookie } = await signedIn();
        const page = await call('/api/demo/app/page', { headers: { Cookie: cookie } });
        expect(page.headers.get('set-cookie')).toBeNull();
        seen.length = 0;
        await call('/api/demo/app/plain', { headers: { Cookie: cookie } });
        expect(seen[0].headers.cookie).toBe('app=jar1; sess=abc; extra=e1');
    });
    test('Location moves under the proxy', async () => {
        const { cookie } = await signedIn();
        const res = await call('/api/demo/app/redirect', { headers: { Cookie: cookie } });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('/api/demo/app/login?next=/a');
    });
    test('a JSON body that core has read is sent on', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        const res = await call('/api/demo/app/echo', { method: 'POST', headers: { Cookie: cookie }, body: { a: 1 } });
        expect((await res.json()).body).toBe('{"a":1}');
        expect(seen[0].method).toBe('POST');
    });
    test('the shim and the module\'s script are served to the signed-in person only', async () => {
        const { cookie } = await signedIn();
        expect((await call('/api/demo/app/__mff/shim.js')).status).toBe(401);
        const shim = await call('/api/demo/app/__mff/shim.js', { headers: { Cookie: cookie } });
        expect(shim.headers.get('content-type')).toMatch(/javascript/);
        const code = await shim.text();
        expect(code).toContain('"/api/demo/app"');
        expect(() => new Function(code)).not.toThrow();
        const inject = await call('/api/demo/app/__mff/inject.js', { headers: { Cookie: cookie } });
        expect(await inject.text()).toBe('window.MFF_USER=7;');
        expect(inject.headers.get('cache-control')).toBe('no-store');
        const track = await (await call('/api/demo/app/__mff/track.js', { headers: { Cookie: cookie } })).text();
        expect(() => new Function(track)).not.toThrow();
        expect(track).toContain("mffEmbed:'location'");
        expect((await call('/api/demo/app/__mff/other', { headers: { Cookie: cookie } })).status).toBe(404);
        expect(seen).toHaveLength(0);
    });
    test('a path that is not the program\'s own is refused', async () => {
        const { cookie } = await signedIn();
        expect((await call('/api/demo/app//evil.example/x', { headers: { Cookie: cookie } })).status).toBe(400);
        expect(seen).toHaveLength(0);
    });
    test('a program that is not running is a 502 with a plain message', async () => {
        const router = express.Router();
        const svc = createEmbeddedAppService({ apiBasePath: '/api', getAppsOrigin: () => 'https://a.test', authenticateToken: (req, res, next) => next(), logger: quiet });
        let identify;
        svc.create('x', { mountPath: '/x', registerIdentifiedRoute: (p, o) => { identify = o.identify; }, registerUpgradeHandler: () => {} }, { router, target: 'http://127.0.0.1:1', label: 'The program' });
        const app = express();
        app.use('/api/x', async (req, res, next) => { req.mffEmbedSession = { jar: {}, data: {} }; next(); }, router);
        void identify;
        // with no session the proxy refuses before it connects; the connect failure is covered by the answer below
        const s = http.createServer(app); await new Promise((r) => s.listen(0, '127.0.0.1', r));
        const res = await fetch(`http://127.0.0.1:${s.address().port}/api/x/app/page`);
        expect(res.status).toBe(502);
        expect((await res.json()).error).toBe('The program did not answer');
        await new Promise((r) => s.close(r));
    });
});

describe('what the module adds', () => {
    test('a path of its own is answered by the module and never reaches the program', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        const res = await call('/api/demo/app/_signin', { method: 'POST', headers: { Cookie: cookie }, body: {} });
        expect(await res.json()).toEqual({ for: 7, viaCookie: true });
        expect(seen).toHaveLength(0);
        expect((await call('/api/demo/app/_signin', { method: 'POST', body: {} })).status).toBe(401);
        // another method or path still goes through
        expect((await call('/api/demo/app/_signin', { headers: { Cookie: cookie } })).status).toBe(200);
        expect(seen).toHaveLength(1);
    });
    test('the module may change the HTML, and adds headers to every answer', async () => {
        const { cookie } = await signedIn();
        const page = await call('/api/demo/app/page', { headers: { Cookie: cookie } });
        expect(await page.text()).toContain('<title>t</title><!--for 7-->');
        expect(page.headers.get('document-isolation-policy')).toBe('isolate-and-require-corp');
        const plain = await call('/api/demo/app/plain', { headers: { Cookie: cookie } });
        expect(plain.headers.get('document-isolation-policy')).toBe('isolate-and-require-corp');
    });
});

describe('a program that loses its sign-in', () => {
    test('a read that is refused is asked again once with the fresh cookie the module gave', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        const res = await call('/api/demo/app/guarded', { headers: { Cookie: cookie } });
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('in');
        expect(seen.map((x) => x.url)).toEqual(['/guarded', '/guarded']);
        expect(renewals).toEqual([[401, '/guarded']]);
        // kept: the next request goes straight through
        seen.length = 0;
        expect((await call('/api/demo/app/guarded', { headers: { Cookie: cookie } })).status).toBe(200);
        expect(seen).toHaveLength(1);
    });
    test('a request with a body is not asked again, but the next one works', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        const first = await call('/api/demo/app/guarded', { method: 'POST', headers: { Cookie: cookie }, body: { a: 1 } });
        expect(first.status).toBe(401);
        expect(seen).toHaveLength(1);
        expect((await call('/api/demo/app/guarded', { method: 'POST', headers: { Cookie: cookie }, body: { a: 1 } })).status).toBe(200);
    });
    test('setCookies replaces what the program holds for a person, and null removes it', async () => {
        const { cookie } = await signedIn();
        embedded.setCookies(7, { app: 'new', extra2: 'x' });
        seen.length = 0;
        await call('/api/demo/app/plain', { headers: { Cookie: cookie } });
        expect(seen[0].headers.cookie).toBe('app=new; extra2=x; extra=e1');
        embedded.setCookies(7, { extra2: null });
        seen.length = 0;
        await call('/api/demo/app/plain', { headers: { Cookie: cookie } });
        expect(seen[0].headers.cookie).toBe('app=new; extra=e1');
    });
});

describe('sessions end', () => {
    test('when the person signs out', async () => {
        const { cookie } = await signedIn();
        expect((await call('/api/demo/app/plain', { headers: { Cookie: cookie } })).status).toBe(200);
        reg.signOut({ userId: 7, reason: 'logout' });
        expect((await call('/api/demo/app/plain', { headers: { Cookie: cookie } })).status).toBe(401);
    });
    test('end(userId) ends them too', async () => {
        const { cookie } = await signedIn();
        embedded.end(7);
        expect((await call('/api/demo/app/plain', { headers: { Cookie: cookie } })).status).toBe(401);
    });
});

describe('WebSocket', () => {
    function socketTo(path, headers = {}) {
        return new Promise((resolve) => {
            const s = net.connect(port, '127.0.0.1', () => {
                const h = { Host: 'x', Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', ...headers };
                s.write(`GET ${path} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
            });
            let data = '';
            s.on('data', (d) => {
                data += d;
                if (data.includes('\r\n\r\n') && !data.includes('echo:')) s.write('ping');
                if (data.includes('echo:ping')) { s.destroy(); resolve(data); }
            });
            s.on('close', () => resolve(data));
            s.on('error', () => resolve(data));
        });
    }
    test('without the cookie it is refused', async () => {
        expect(await socketTo('/api/demo/app/websocket')).toMatch(/^HTTP\/1\.1 401/);
    });
    test('with the cookie it is passed to the program, which sees its own address and the held cookies', async () => {
        const { cookie } = await signedIn();
        seen.length = 0;
        const data = await socketTo('/api/demo/app/websocket?a=1', { Cookie: `${cookie}; mff_session=SECRET`, Origin: 'https://apps.test:8444' });
        expect(data).toMatch(/^HTTP\/1\.1 101/);
        expect(data).toContain('echo:ping');
        const got = seen.find((s) => s.upgrade);
        expect(got.url).toBe('/websocket?a=1');
        expect(got.headers.cookie).toBe('app=jar1; extra=e1');
        expect(got.headers.origin).toBe(`http://127.0.0.1:${programPort}`);
        expect(got.headers.host).toBe(`127.0.0.1:${programPort}`);
        expect(got.headers['x-app-token']).toBe('T7');
    });
});

describe('registration', () => {
    test('uses the manifest path and the ticket path next to it', () => {
        expect(reg.path).toBe('/app');
        expect(reg.upgradePath).toBe('/app');
        expect(embedded.ticketPath).toBe('/app-ticket');
        expect(embedded.base).toBe('/api/demo/app');
    });
    test('refuses what cannot work', () => {
        const svc = createEmbeddedAppService({ apiBasePath: '/api', getAppsOrigin: () => null, authenticateToken: () => {}, logger: quiet });
        const make = (options) => svc.create('m', { mountPath: '/m', registerIdentifiedRoute: () => {}, registerUpgradeHandler: () => {} }, { router: express.Router(), target: 'http://127.0.0.1:1', ...options });
        expect(() => make({ router: null })).toThrow(/router/);
        expect(() => make({ target: '' })).toThrow(/target/);
        expect(() => make({ path: '/a/../b' })).toThrow(/path/);
        expect(() => make({ cookies: 'keep' })).toThrow(/cookies/);
        expect(() => make({ rootPaths: ['api'] })).toThrow(/rootPaths/);
        expect(() => make({ prepare: 1 })).toThrow(/prepare/);
        expect(() => make({ rootPaths: '*', cookies: 'pass' })).not.toThrow();
    });
});

describe('the shim in a page', () => {
    // the script run against a stand-in for the browser: what it sends on, and to where
    function page(roots) {
        const calls = [];
        const win = {};
        win.window = win;
        win.fetch = (i) => { calls.push(['fetch', typeof i === 'string' ? i : i.url]); };
        win.XMLHttpRequest = function XHR() {};
        win.XMLHttpRequest.prototype.open = function open(m, u) { calls.push(['xhr', u]); };
        win.WebSocket = function WS(u) { calls.push(['ws', u]); };
        win.EventSource = function ES(u) { calls.push(['sse', u]); };
        win.Request = function Request(u) { this.url = u; };
        win.navigator = { sendBeacon: (u) => { calls.push(['beacon', u]); return true; } };
        win.history = { pushState: (st, t, u) => { calls.push(['push', u]); } };
        win.Element = function Element() {};
        win.Element.prototype.setAttribute = function setAttribute(n, v) { calls.push(['attr', n, v]); };
        win.location = { origin: 'https://apps.test:8444', host: 'apps.test:8444', protocol: 'https:' };
        new Function('window', 'XMLHttpRequest', 'navigator', 'history', 'Element', 'location', 'fetch', 'WebSocket', 'EventSource', 'Request', shimSource({ base: '/api/m/app', roots }))(
            win, win.XMLHttpRequest, win.navigator, win.history, win.Element, win.location, win.fetch, win.WebSocket, win.EventSource, win.Request
        );
        return { win, calls };
    }
    test('root paths of the program go to the proxy, anything else is left', () => {
        const { win, calls } = page(['/api', '/websocket']);
        win.fetch('/api/x');
        win.fetch('https://apps.test:8444/api/y');
        win.fetch('/other');
        win.fetch('/api/m/app/api/already');
        win.fetch('https://cdn.example/api/z');
        const x = new win.XMLHttpRequest(); x.open('GET', '/api/q');
        new win.WebSocket('wss://apps.test:8444/websocket');
        new win.WebSocket('/websocket');
        new win.WebSocket('wss://elsewhere/websocket');
        new win.EventSource('/api/e');
        win.navigator.sendBeacon('/api/b');
        win.history.pushState({}, '', '/api/p');
        new win.Element().setAttribute('src', '/api/s.png');
        expect(calls).toEqual([
            ['fetch', '/api/m/app/api/x'], ['fetch', '/api/m/app/api/y'], ['fetch', '/other'], ['fetch', '/api/m/app/api/already'], ['fetch', 'https://cdn.example/api/z'],
            ['xhr', '/api/m/app/api/q'],
            ['ws', 'wss://apps.test:8444/api/m/app/websocket'], ['ws', 'wss://apps.test:8444/api/m/app/websocket'], ['ws', 'wss://elsewhere/websocket'],
            ['sse', '/api/m/app/api/e'], ['beacon', '/api/m/app/api/b'], ['push', '/api/m/app/api/p'], ['attr', 'src', '/api/m/app/api/s.png']
        ]);
    });
    test('with "*" every root path moves, other hosts and protocol-relative addresses do not', () => {
        const { win, calls } = page('*');
        win.fetch('/anything');
        win.fetch('//cdn/x');
        expect(calls).toEqual([['fetch', '/api/m/app/anything'], ['fetch', '//cdn/x']]);
    });
});

describe('the pure parts', () => {
    test('matchesRoot', () => {
        expect(matchesRoot('/api/x', ['/api'], '/b')).toBe(true);
        expect(matchesRoot('/api', ['/api'], '/b')).toBe(true);
        expect(matchesRoot('/apix', ['/api'], '/b')).toBe(false);
        expect(matchesRoot('//cdn/x', '*', '/b')).toBe(false);
        expect(matchesRoot('/b/x', '*', '/b')).toBe(false);
        expect(matchesRoot('/z', '*', '/b')).toBe(true);
        expect(matchesRoot('x', '*', '/b')).toBe(false);
    });
    test('rewriteLocation', () => {
        expect(rewriteLocation('/a', '/b', 'http://h:1')).toBe('/b/a');
        expect(rewriteLocation('http://h:1/a?x=1', '/b', 'http://h:1')).toBe('/b/a?x=1');
        expect(rewriteLocation('http://other/a', '/b', 'http://h:1')).toBe('http://other/a');
        expect(rewriteLocation('//cdn/a', '/b', 'http://h:1')).toBe('//cdn/a');
        expect(rewriteLocation('relative', '/b', 'http://h:1')).toBe('relative');
    });
    test('transformHtml puts the scripts first and only moves quoted root paths', () => {
        const out = transformHtml('<html><head></head><body><a href=\'/api/a\'>x</a></body></html>', { base: '/b', roots: ['/api'], injectInline: false });
        expect(out).toBe('<html><head><script src="/b/__mff/shim.js"></script><script src="/b/__mff/track.js"></script></head><body><a href=\'/b/api/a\'>x</a></body></html>');
        expect(transformHtml('plain', { base: '/b', roots: [], injectInline: false })).toBe('<script src="/b/__mff/shim.js"></script><script src="/b/__mff/track.js"></script>plain');
    });
    test('the shim is valid script and names the base and the roots', () => {
        const code = shimSource({ base: '/api/m/app', roots: ['/api', '/websocket'] });
        expect(() => new Function(code)).not.toThrow();
        expect(code).toContain('"/api/m/app"');
        expect(code).toContain('["/api","/websocket"]');
        expect(shimSource({ base: '/b', roots: '*' })).toContain('R="*"');
    });
    test('cookies', () => {
        expect(parseSetCookie('a=b; Path=/; HttpOnly')).toEqual({ name: 'a', value: 'b', remove: false });
        expect(parseSetCookie('a=; Path=/').remove).toBe(true);
        expect(parseSetCookie('a=b; Max-Age=0').remove).toBe(true);
        expect(parseSetCookie('a=b; Expires=Thu, 01 Jan 1970 00:00:00 GMT').remove).toBe(true);
        expect(parseSetCookie('junk')).toBeNull();
        expect(movedCookie('a=b; Domain=x.org; Path=/; Secure; HttpOnly', '/api/m/app', false)).toBe('a=b; HttpOnly; Path=/api/m/app/; SameSite=Lax');
        expect(readCookie('x=1; mffembed_demo=abc; y=2', 'mffembed_demo')).toBe('abc');
        expect(readCookie('x=1', 'mffembed_demo')).toBeNull();
    });
    test('safeInside', () => {
        expect(safeInside(undefined)).toBe('/');
        expect(safeInside('/a?b=1')).toBe('/a?b=1');
        expect(() => safeInside('a')).toThrow();
        expect(() => safeInside('//x')).toThrow();
        expect(() => safeInside('/a#b')).toThrow();
    });
});

// A program built for the host root (options.root): it owns every address of the apps origin that no module mount
// answers, with core's own checks done by the helper. Real apps listener and upgrade service.
describe('root mode', () => {
    const { createAppsListener, appsCrossSiteRefusal } = require('../src/core/services/appsOrigin');
    const { createModuleUpgradeService } = require('../src/core/services/moduleUpgrade');
    const ORIGIN = 'https://apps.test:8444';
    let listener; let appsServer; let appsPort; let moduleServer; let modulePort; let access; let rootSeen;
    const rootSockets = new Set();

    beforeAll(async () => {
        access = { users: { 7: { id: 7, username: 'u' }, 8: { id: 8, username: 'gone' } }, allowed: new Set([7]) };
        listener = createAppsListener({ origin: ORIGIN, port: 0, appOrigins: ['https://app.test'] });
        const upgrade = createModuleUpgradeService({ apiBasePath: '/api', getModules: () => [], loadUser: async () => null, canAccess: async () => false, canAccessPage: async () => false, logger: quiet });
        const service = createEmbeddedAppService({
            apiBasePath: '/api', getAppsOrigin: () => ORIGIN, logger: quiet,
            authenticateToken: (req, res, next) => { req.user = { id: Number(req.headers['x-user']) }; next(); },
            apps: listener, upgrade,
            loadActiveUser: async (id) => access.users[id] || null,
            canAccess: async (user, moduleId) => moduleId === 'rooty' && access.allowed.has(user.id),
            canAccessPage: async () => true,
            refuseCrossSite: (req) => appsCrossSiteRefusal(req, ORIGIN),
            refuseCrossSiteSocket: (req) => appsCrossSiteRefusal(req, ORIGIN, { safe: true })
        });
        const router = express.Router();
        service.create('rooty', { mountPath: '/rooty', registerIdentifiedRoute: () => { throw new Error('not for root'); }, registerUpgradeHandler: () => { throw new Error('not for root'); } }, {
            router, root: true, target: `http://127.0.0.1:${programPort}`, rootPaths: ['/api'],
            upstream: async () => ({ cookies: { 'cryosparc.session': 'S1' } })
        });
        const app = express(); app.use(express.json()); app.use('/api/rooty', router);
        moduleServer = http.createServer(app);
        await new Promise((r) => moduleServer.listen(0, '127.0.0.1', r));
        modulePort = moduleServer.address().port;
        appsServer = await listener.listen(0);
        appsPort = appsServer.address().port;
        upgrade.attachApps(appsServer);
        for (const s of [moduleServer, appsServer]) s.on('connection', (c) => { rootSockets.add(c); c.on('close', () => rootSockets.delete(c)); });
        rootSeen = seen;
    });
    afterAll(async () => {
        for (const c of rootSockets) c.destroy();
        await new Promise((r) => moduleServer.close(r));
        await new Promise((r) => appsServer.close(r));
    });

    const apps = (path, headers = {}) => fetch(`http://127.0.0.1:${appsPort}${path}`, { redirect: 'manual', headers });
    async function ticket(userId = 7, to) {
        const res = await fetch(`http://127.0.0.1:${modulePort}/api/rooty/app-ticket`, { method: 'POST', headers: { 'x-user': String(userId), 'Content-Type': 'application/json' }, body: JSON.stringify(to ? { to } : {}) });
        return (await res.json()).url;
    }
    async function cookieFor(userId = 7, to) {
        const url = await ticket(userId, to);
        const first = await apps(url.replace(ORIGIN, ''));
        return { first, cookie: (first.headers.get('set-cookie') || '').split(';')[0], url };
    }

    test('the ticket address is on the root of the apps origin', async () => {
        const url = await ticket(7, '/projects?a=1');
        expect(url).toMatch(/^https:\/\/apps\.test:8444\/__mff\/open\?ticket=[0-9a-f]{64}&to=%2Fprojects%3Fa%3D1$/);
    });
    test('the ticket gives a cookie for the whole origin, once, and sends the person to the page asked for', async () => {
        const { first, cookie, url } = await cookieFor(7, '/projects?a=1');
        expect(first.status).toBe(303);
        expect(first.headers.get('location')).toBe('/projects?a=1');
        expect(first.headers.get('set-cookie')).toMatch(/^mffembed_rooty=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/);
        expect(cookie).toMatch(/^mffembed_rooty=/);
        expect((await apps(url.replace(ORIGIN, ''))).status).toBe(401);
    });
    test('every address goes to the program as it is, with its own root paths left alone and no shim', async () => {
        const { cookie } = await cookieFor();
        rootSeen.length = 0;
        const res = await apps('/page?z=1', { Cookie: `${cookie}; mff_session=SECRET` });
        const html = await res.text();
        expect(res.status).toBe(200);
        expect(html).toContain('href="/assets/a.css"');
        expect(html).toContain('src="/api/x.js"');
        expect(html).not.toContain('__mff/shim.js');
        expect(html).toContain('<script src="/__mff/track.js"></script>');
        expect(res.headers.get('x-frame-options')).toBeNull();
        expect(rootSeen[0].url).toBe('/page?z=1');
        expect(rootSeen[0].headers.cookie).toBe('cryosparc.session=S1');
        const redirect = await apps('/redirect', { Cookie: cookie });
        expect(redirect.headers.get('location')).toBe('/login?next=/a');
    });
    test('without the cookie, or for a person who may not use the module, nothing is passed on', async () => {
        rootSeen.length = 0;
        expect((await apps('/page')).status).toBe(401);
        const { cookie } = await cookieFor(8);
        expect((await apps('/page', { Cookie: cookie })).status).toBe(404);
        access.users[7] = null;
        const { cookie: other } = await cookieFor(7);
        expect((await apps('/page', { Cookie: other })).status).toBe(401);
        access.users[7] = { id: 7, username: 'u' };
        expect(rootSeen).toHaveLength(0);
    });
    test('a request that changes something and does not come from the apps origin is refused', async () => {
        const { cookie } = await cookieFor();
        const res = await fetch(`http://127.0.0.1:${appsPort}/echo`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
        expect(res.status).toBe(403);
    });
    test('WebSocket at the root of the origin', async () => {
        const { cookie } = await cookieFor();
        rootSeen.length = 0;
        const data = await new Promise((resolve) => {
            const s = net.connect(appsPort, '127.0.0.1', () => {
                s.write(`GET /websocket?a=1 HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: ${cookie}\r\n\r\n`);
            });
            let got = '';
            s.on('data', (d) => { got += d; if (got.includes('\r\n\r\n') && !got.includes('echo:')) s.write('ping'); if (got.includes('echo:ping')) { s.destroy(); resolve(got); } });
            s.on('close', () => resolve(got));
            s.on('error', () => resolve(got));
        });
        expect(data).toMatch(/^HTTP\/1\.1 101/);
        expect(data).toContain('echo:ping');
        const got = rootSeen.find((x) => x.upgrade);
        expect(got.url).toBe('/websocket?a=1');
        expect(got.headers.cookie).toBe('cryosparc.session=S1');
    });
    test('a second program cannot take the same root', () => {
        expect(() => listener.setFallback(() => {})).toThrow(/already owns/);
    });
});
