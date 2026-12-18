// coreApi.createEmbeddedApp (services/embeddedApp.js): ticket -> cookie, the proxy (HTTP and WebSocket), the hooks.
// The program is a small real HTTP server; core's own sign-in step for an identified route is imitated the way
// moduleIdentify.js does it (identify() -> req.user), so this tests what the helper does, not the gate.
const http = require('http');
const net = require('net');
const express = require('express');
const {
    createEmbeddedAppService, isEmbeddedPath, transformHtml, transformCss, shimSource, trackSource, rewriteLocation, matchesRoot, parseSetCookie, movedCookie, safeInside, readCookie
} = require('../src/core/services/embeddedApp');

const quiet = { warn: () => {}, error: () => {} };
let program; let programPort; let seen;
const sockets = new Set();
const renewals = [];
let server; let port; let reg; let embedded; let prepareCalls;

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
            if (req.url.startsWith('/style.css')) {
                res.writeHead(200, { 'Content-Type': 'text/css' });
                return res.end('@import "/assets/b.css"; body{background:url(/img/a.png)} i{background:url("/assets/c.png")} u{background:url(//cdn.example/x.png)}');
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
    const service = createEmbeddedAppService({
        apiBasePath: '/api',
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
    app.set('trust proxy', 1);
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
beforeEach(() => { renewals.length = 0; seen.length = 0; prepareCalls.length = 0; });

const call = (path, { method = 'GET', headers = {}, body } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined
});

async function signedIn(to) {
    const t = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: to ? { to } : {} });
    const { url } = await t.json();
    const first = await call(url, { headers: { 'X-Forwarded-Proto': 'https' } });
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
    test('answers with the program\'s address on this site (a path, no second address)', async () => {
        const res = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { to: '/projects?id=3' } });
        expect(res.status).toBe(200);
        const { url, expiresIn, base } = await res.json();
        expect(url).toMatch(/^\/api\/demo\/app\/projects\?id=3&ticket=[0-9a-f]{64}$/);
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
        const svc = createEmbeddedAppService({ apiBasePath: '/api', authenticateToken: (req, res, next) => { req.user = { id: 99 }; next(); }, logger: quiet });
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
        const again = await call(url);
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
        await call('/api/demo/app/plain?x=1', { headers: { Cookie: `${cookie}; mff_session=SECRET`, Origin: 'https://site.test', Referer: 'https://site.test/api/demo/app/page?y=2', 'Accept-Encoding': 'gzip' } });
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
        const svc = createEmbeddedAppService({ apiBasePath: '/api', authenticateToken: (req, res, next) => next(), logger: quiet });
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
        const data = await socketTo('/api/demo/app/websocket?a=1', { Cookie: `${cookie}; mff_session=SECRET`, Origin: 'https://site.test' });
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
        const svc = createEmbeddedAppService({ apiBasePath: '/api', authenticateToken: () => {}, logger: quiet });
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
        win.location = { origin: 'https://site.test', host: 'site.test', protocol: 'https:' };
        new Function('window', 'XMLHttpRequest', 'navigator', 'history', 'Element', 'location', 'fetch', 'WebSocket', 'EventSource', 'Request', shimSource({ base: '/api/m/app', roots }))(
            win, win.XMLHttpRequest, win.navigator, win.history, win.Element, win.location, win.fetch, win.WebSocket, win.EventSource, win.Request
        );
        return { win, calls };
    }
    test('root paths of the program go to the proxy, anything else is left', () => {
        const { win, calls } = page(['/api', '/websocket']);
        win.fetch('/api/x');
        win.fetch('https://site.test/api/y');
        win.fetch('/other');
        win.fetch('/api/m/app/api/already');
        win.fetch('https://cdn.example/api/z');
        const x = new win.XMLHttpRequest(); x.open('GET', '/api/q');
        new win.WebSocket('wss://site.test/websocket');
        new win.WebSocket('/websocket');
        new win.WebSocket('wss://elsewhere/websocket');
        new win.EventSource('/api/e');
        win.navigator.sendBeacon('/api/b');
        win.history.pushState({}, '', '/api/p');
        new win.Element().setAttribute('src', '/api/s.png');
        expect(calls).toEqual([
            ['fetch', '/api/m/app/api/x'], ['fetch', '/api/m/app/api/y'], ['fetch', '/other'], ['fetch', '/api/m/app/api/already'], ['fetch', 'https://cdn.example/api/z'],
            ['xhr', '/api/m/app/api/q'],
            ['ws', 'wss://site.test/api/m/app/websocket'], ['ws', 'wss://site.test/api/m/app/websocket'], ['ws', 'wss://elsewhere/websocket'],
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
describe('a program built for the host root (root: true), on MFF\'s own address', () => {
    let rootServer; let rootPort; let rootReg; let rootEmbedded;
    beforeAll(async () => {
        const service = createEmbeddedAppService({
            apiBasePath: '/api', logger: quiet,
            authenticateToken: (req, res, next) => { req.user = { id: Number(req.headers['x-user'] || 7) }; next(); }
        });
        const router = express.Router();
        rootReg = {};
        rootEmbedded = service.create('rooty', {
            mountPath: '/rooty',
            registerIdentifiedRoute: (p, o) => { rootReg.path = p; rootReg.identify = o.identify; },
            registerUpgradeHandler: (p, h, o) => { rootReg.upgrade = h; rootReg.identifyUp = o.identify; },
            onUserSignOut: () => {}
        }, {
            router, root: true, target: `http://127.0.0.1:${programPort}`, rootPaths: ['/api'],     // rootPaths is moot: every root path moves
            upstream: async () => ({ cookies: { 'cryosparc.session': 'S1' } })
        });
        const app = express();
        app.use((req, res, next) => (isEmbeddedPath(req.url) ? next() : express.json()(req, res, next)));
        app.use('/api/rooty', async (req, res, next) => {
            if (req.path === rootReg.path || req.path.startsWith(`${rootReg.path}/`)) {
                const who = await rootReg.identify(req);
                if (!who) return res.status(401).json({ error: 'Authentication required' });
                req.user = { id: who };
            }
            return next();
        }, router);
        rootServer = http.createServer(app);
        rootServer.on('upgrade', async (req, socket, head) => {
            const who = await rootReg.identifyUp(req);
            if (!who) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
            req.user = { id: who };
            return rootReg.upgrade(req, socket, head);
        });
        rootServer.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
        await new Promise((r) => rootServer.listen(0, '127.0.0.1', r));
        rootPort = rootServer.address().port;
    });
    afterAll(async () => { await new Promise((r) => rootServer.close(r)); });

    const rcall = (path, headers = {}) => fetch(`http://127.0.0.1:${rootPort}${path}`, { redirect: 'manual', headers });
    async function rootCookie(to) {
        const t = await fetch(`http://127.0.0.1:${rootPort}/api/rooty/app-ticket`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(to ? { to } : {}) });
        const { url } = await t.json();
        const first = await rcall(url);
        return { url, first, cookie: (first.headers.get('set-cookie') || '').split(';')[0] };
    }

    test('the program is served under the module\'s own path: the ticket address is a path of this site', async () => {
        const { url, first } = await rootCookie('/projects?a=1');
        expect(url).toMatch(/^\/api\/rooty\/app\/projects\?a=1&ticket=[0-9a-f]{64}$/);
        expect(first.status).toBe(303);
        expect(first.headers.get('location')).toBe('/api/rooty/app/projects?a=1');
        expect(first.headers.get('set-cookie')).toMatch(/^mffembed_rooty=[0-9a-f]{64}; Path=\/api\/rooty\/app; HttpOnly/);
        expect(rootEmbedded.base).toBe('/api/rooty/app');
    });
    test('every root path of its pages moves under the proxy, and its scripts say the page is at the program\'s own root', async () => {
        const { cookie } = await rootCookie();
        seen.length = 0;
        const res = await rcall('/api/rooty/app/page', { Cookie: cookie });
        const html = await res.text();
        expect(res.status).toBe(200);
        expect(html).toContain('href="/api/rooty/app/assets/a.css"');
        expect(html).toContain('src="/api/rooty/app/api/x.js"');
        expect(html).toContain('href="/api/rooty/app/other"');
        expect(html).toContain('action="/api/rooty/app/api/post"');
        expect(html).toContain('src="//cdn.example/x.png"');
        expect(html).toContain('<script src="/api/rooty/app/__mff/shim.js"></script>');
        const shim = await (await rcall('/api/rooty/app/__mff/shim.js', { Cookie: cookie })).text();
        expect(shim).toContain('V=true');
        expect(shim).toContain('R="*"');
        const track = await (await rcall('/api/rooty/app/__mff/track.js', { Cookie: cookie })).text();
        expect(track).toContain('V=true');
        expect(seen[0].url).toBe('/page');
        expect(seen[0].headers.cookie).toBe('cryosparc.session=S1');
    });
    test('its style sheets move their root paths too', async () => {
        const { cookie } = await rootCookie();
        const css = await (await rcall('/api/rooty/app/style.css', { Cookie: cookie })).text();
        expect(css).toBe('@import "/api/rooty/app/assets/b.css"; body{background:url(/api/rooty/app/img/a.png)} i{background:url("/api/rooty/app/assets/c.png")} u{background:url(//cdn.example/x.png)}');
    });
    test('a request body is not read by core, it goes to the program as it is', async () => {
        const { cookie } = await rootCookie();
        seen.length = 0;
        const res = await fetch(`http://127.0.0.1:${rootPort}/api/rooty/app/echo`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{"a":  1}' });
        expect(res.status).toBe(200);
        expect(seen[0].body).toBe('{"a":  1}');
    });
    test('nothing is passed on without the cookie', async () => {
        seen.length = 0;
        expect((await rcall('/api/rooty/app/page')).status).toBe(401);
        expect(seen).toHaveLength(0);
    });
});

describe('the page of a program built for the host root', () => {
    // the shim and the tracker run against a stand-in for the browser, at an address under the proxy
    function root(pathname, { search = '', hash = '' } = {}) {
        const calls = [];
        const win = { window: null };
        win.window = win;
        win.fetch = (i) => { calls.push(['fetch', typeof i === 'string' ? i : i.url]); };
        win.XMLHttpRequest = function XHR() {};
        win.XMLHttpRequest.prototype.open = function open(m, u) { calls.push(['xhr', u]); };
        win.WebSocket = function WS(u) { calls.push(['ws', u]); };
        win.EventSource = function ES() {};
        win.Request = function Request(u) { this.url = u; };
        win.navigator = { sendBeacon: () => true };
        const loc = { origin: 'https://site.test', host: 'site.test', protocol: 'https:', pathname, search, hash };
        loc.href = `https://site.test${pathname}${search}${hash}`;
        const go = (u) => {                      // what a browser does with the address bar
            const url = new URL(u, loc.href);
            Object.assign(loc, { pathname: url.pathname, search: url.search, hash: url.hash, href: url.href });
        };
        win.location = loc;
        win.history = {
            state: null,
            pushState: (st, t, u) => { calls.push(['push', u]); go(u); },
            replaceState: (st, t, u) => { calls.push(['replace', u]); go(u); }
        };
        win.Element = function Element() {};
        win.Element.prototype.setAttribute = function setAttribute(n, v) { calls.push(['attr', n, v]); };
        win.parent = { postMessage: (m) => calls.push(['post', m.path]) };
        win.addEventListener = () => {};
        const names = ['window', 'XMLHttpRequest', 'navigator', 'history', 'Element', 'location', 'fetch', 'WebSocket', 'EventSource', 'Request', 'parent'];
        const run = (code) => new Function(...names, code)(...names.map((n) => win[n]));
        return { win, calls, run };
    }
    const base = '/api/m/app';
    test('the address bar is made to say where the person is INSIDE the program', () => {
        const { calls, run } = root(`${base}/projects/3`, { search: '?tab=a' });
        run(shimSource({ base, roots: '*', virtualRoot: true }));
        expect(calls).toEqual([['replace', '/projects/3?tab=a']]);
    });
    test('the start page of the program is "/"', () => {
        const { calls, run } = root(base);
        run(shimSource({ base, roots: '*', virtualRoot: true }));
        expect(calls).toEqual([['replace', '/']]);
    });
    test('the program\'s own routing is left alone; everything it asks for goes through the proxy', () => {
        const { win, calls, run } = root(`${base}/projects`);
        run(shimSource({ base, roots: '*', virtualRoot: true }));
        calls.length = 0;
        win.history.pushState({}, '', '/projects/9');           // its router: the address stays the program's own
        win.fetch('/api/jobs');
        win.fetch('jobs/1');                                      // relative to the program's own address (/projects/9)
        win.fetch('https://site.test/api/x');
        win.fetch('https://cdn.example/api/z');
        new win.WebSocket('/websocket');
        new win.Element().setAttribute('src', '/assets/x.js');
        expect(calls).toEqual([
            ['push', '/projects/9'],
            ['fetch', `${base}/api/jobs`], ['fetch', `${base}/projects/jobs/1`], ['fetch', `${base}/api/x`], ['fetch', 'https://cdn.example/api/z'],
            ['ws', `wss://site.test${base}/websocket`], ['attr', 'src', `${base}/assets/x.js`]
        ]);
    });
    test('the tracker tells the page around it the address INSIDE the program, with the base in front', () => {
        const { win, calls, run } = root(`${base}/projects`);
        run(shimSource({ base, roots: '*', virtualRoot: true }));
        calls.length = 0;
        run(trackSource({ base, virtualRoot: true }));
        win.history.pushState({}, '', '/projects/9');
        expect(calls.filter((c) => c[0] === 'post').map((c) => c[1])).toEqual([`${base}/projects`, `${base}/projects/9`]);
    });
    test('the shim and the tracker are valid script', () => {
        expect(() => new Function(shimSource({ base, roots: '*', virtualRoot: true }))).not.toThrow();
        expect(() => new Function(trackSource({ base, virtualRoot: true }))).not.toThrow();
        expect(() => new Function(trackSource({ base }))).not.toThrow();
    });
    test('transformCss moves only root paths of the program', () => {
        expect(transformCss('a{background:url( "/x/y.png" )} @import \'/z.css\'; b{background:url(data:image/png;base64,AA)} c{background:url(//cdn/q.png)}', { base: '/b', roots: '*' }))
            .toBe('a{background:url("/b/x/y.png")} @import \'/b/z.css\'; b{background:url(data:image/png;base64,AA)} c{background:url(//cdn/q.png)}');
        expect(transformCss('a{background:url(/x.png)}', { base: '/b', roots: ['/api'] })).toBe('a{background:url(/x.png)}');
    });
    test('isEmbeddedPath: the program\'s address and what is under it, not the ticket route', () => {
        expect(isEmbeddedPath('/api/rooty/app')).toBe(true);
        expect(isEmbeddedPath('/api/rooty/app/x?a=1')).toBe(true);
        expect(isEmbeddedPath('/api/rooty/app-ticket')).toBe(false);
        expect(isEmbeddedPath('/api/other')).toBe(false);
    });
});
