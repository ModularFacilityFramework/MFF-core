// The two things a program on the person's OWN computer needs (CCP4 10's launchers): options.open (the module answers a
// few requests before any sign-in) and options.launcher (a ticket and a cookie for http://localhost:PORT), through core's
// REAL identified-route middleware (moduleIdentify.js) and the core route /open-app.
const http = require('http');
const express = require('express');
const { createModuleIdentifyService } = require('../src/core/services/moduleIdentify');
const { createEmbeddedAppService, launcherOriginOf } = require('../src/core/services/embeddedApp');
const { createOpenAppRouter } = require('../src/core/routes/openAppRoutes');

const quiet = { warn: () => {}, error: () => {} };
const LOCAL = 'http://localhost:5555';
let program; let programPort; let seen; let server; let port; let openCalls; let embeddedSvc;
const sockets = new Set();

beforeAll(async () => {
    seen = [];
    program = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body });
            if (req.url.startsWith('/page')) {
                res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': ['sess=abc; Path=/; HttpOnly'] });
                return res.end('<!doctype html><html><head><title>t</title><link href="/assets/a.css" rel="stylesheet"></head><body></body></html>');
            }
            if (req.url.startsWith('/redirect')) { res.writeHead(302, { Location: '/login?next=/a' }); return res.end(); }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ body }));
        });
    });
    program.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
    await new Promise((r) => program.listen(0, '127.0.0.1', () => { programPort = program.address().port; r(); }));

    const identify = createModuleIdentifyService({ loadActiveUser: async (id) => ({ id, username: `u${id}` }), trusted: new Set(['https://mff.test']), logger: quiet });
    const authenticateToken = (req, res, next) => {
        const t = req.headers.authorization;
        if (t === 'Bearer good') { req.user = { id: 7, username: 'u7' }; return next(); }
        if (t === 'Bearer other') { req.user = { id: 8, username: 'u8' }; return next(); }
        if (t === 'Bearer view') { req.user = { id: 7, username: 'u7', viewAs: { mode: 'user' } }; return next(); }
        return res.status(401).json({ error: 'no' });
    };
    embeddedSvc = createEmbeddedAppService({
        apiBasePath: '/api', getAppsOrigin: () => null, getSignInUrl: () => 'https://mff.test/MFF/open-app', authenticateToken,
        canAccess: async (user) => user.id === 7, canAccessPage: async () => true, logger: quiet
    });
    openCalls = [];
    const routers = {};
    const make = (id, extra) => {
        routers[id] = express.Router();
        embeddedSvc.create(id, {
            mountPath: `/${id}`,
            registerIdentifiedRoute: (p, o) => identify.register(id, ['/app'], p, o),
            registerUpgradeHandler: () => {},
            onUserSignOut: () => {}
        }, { router: routers[id], target: () => `http://127.0.0.1:${programPort}`, rootPaths: ['/assets'], injectScript: async () => 'window.X=1;', ...extra });
    };
    make('demo', {
        launcher: true,
        open: async ({ req, res, method, path }) => {
            openCalls.push({ method, path });
            if (method === 'GET' && path === 'whoareyou') { res.type('text/plain').send('CCP4 Cloud'); return true; }
            if (path === 'boom') throw new Error('broken');
            return false;
        }
    });
    make('plain', {});

    const app = express();
    app.use(express.json());
    app.use('/api/open-app', createOpenAppRouter({ embedded: embeddedSvc, authenticate: authenticateToken, logger: quiet }));
    for (const id of ['demo', 'plain']) {
        app.use(`/api/${id}`, (req, res, next) => {
            const own = identify.signInFor(id, req);
            return own ? own.authenticate(req, res, next) : next();
        }, routers[id]);
    }
    server = http.createServer(app);
    server.on('connection', (c) => { sockets.add(c); c.on('close', () => sockets.delete(c)); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
});
afterAll(async () => {
    for (const c of sockets) c.destroy();
    await new Promise((r) => server.close(r));
    await new Promise((r) => program.close(r));
});
beforeEach(() => { seen.length = 0; openCalls.length = 0; });

const call = (path, { method = 'GET', headers = {}, body } = {}) => fetch(`http://127.0.0.1:${port}${path}`, {
    method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined
});
const NAV_FROM_MFF = { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };

async function launcherSession(module = 'demo') {
    const t = await call(`/api/${module}/app-ticket`, { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: LOCAL } } });
    const { url } = await t.json();
    const redeemed = await call(`/api/${module}/app${url.slice(LOCAL.length)}`, { headers: NAV_FROM_MFF });
    return { cookie: (redeemed.headers.get('set-cookie') || '').split(';')[0], redeemed, url };
}

describe('options.open', () => {
    test('answers a request before any sign-in, with the path collapsed and the query removed', async () => {
        const res = await call('/api/demo/app//whoareyou?x=1');
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('CCP4 Cloud');
        expect(openCalls).toEqual([{ method: 'GET', path: 'whoareyou' }]);
        expect(seen).toHaveLength(0);
    });
    test('anything it does not answer still needs the sign-in, and is not passed on', async () => {
        const res = await call('/api/demo/app/jobs/1', { headers: { Accept: 'application/json' } });
        expect(res.status).toBe(401);
        expect(openCalls).toEqual([{ method: 'GET', path: 'jobs/1' }]);
        expect(seen).toHaveLength(0);
    });
    test('is not asked about the addresses core keeps for itself', async () => {
        await call('/api/demo/app/__mff/inject.js');
        expect(openCalls).toHaveLength(0);
    });
    test('a hook that fails answers 500 and nothing goes on', async () => {
        const res = await call('/api/demo/app/boom');
        expect(res.status).toBe(500);
        expect(seen).toHaveLength(0);
    });
    test('a module without the hook is not changed', async () => {
        expect((await call('/api/plain/app/whoareyou')).status).toBe(401);
    });
});

describe('launcher tickets', () => {
    test('only the person\'s own http://localhost or http://127.0.0.1 with a port is accepted', () => {
        expect(launcherOriginOf('http://localhost:5555')).toBe('http://localhost:5555');
        expect(launcherOriginOf('http://127.0.0.1:65535')).toBe('http://127.0.0.1:65535');
        for (const bad of ['http://localhost', 'https://localhost:5555', 'http://localhost:0', 'http://localhost:65536', 'http://localhost.evil.com:80',
            'http://evil.com:5555', 'http://localhost:5555/', 'http://localhost:5555/x', 'http://user@localhost:5555', 'http://[::1]:5555', '', null, 5, 'http://localhost:5555 ']) {
            expect(() => launcherOriginOf(bad)).toThrow();
        }
    });
    test('the ticket route answers an address on that origin and refuses another', async () => {
        const ok = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: LOCAL } } });
        expect(ok.status).toBe(200);
        expect((await ok.json()).url).toMatch(/^http:\/\/localhost:5555\/__mff\/open\?ticket=[0-9a-f]{64}$/);
        const bad = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: 'https://evil.example' } } });
        expect(bad.status).toBe(400);
    });
    test('needs core\'s sign-in, and a program without launcher: true says not found', async () => {
        expect((await call('/api/demo/app-ticket', { method: 'POST', body: { launcher: { origin: LOCAL } } })).status).toBe(401);
        const res = await call('/api/plain/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: LOCAL } } });
        expect(res.status).toBe(404);
    });
    test('the address sets a host-only cookie for the whole program and goes on to its root, once', async () => {
        const t = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: LOCAL }, to: '/projects' } });
        const { url } = await t.json();
        const path = `/api/demo/app${url.slice(LOCAL.length)}`;
        const first = await call(path, { headers: NAV_FROM_MFF });            // MFF's own page sends the browser here: cross-site
        expect(first.status).toBe(200);                                       // a page that goes on by itself, not a redirect
        expect(first.headers.get('location')).toBeNull();
        expect(first.headers.get('content-type')).toMatch(/text\/html/);
        const goes = await first.text();
        expect(goes).toContain('location.replace("/projects");');
        expect(goes).toContain('href="/projects"');
        const cookie = first.headers.get('set-cookie');
        expect(cookie).toMatch(/^mffembed_demo=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
        expect(cookie).not.toMatch(/Secure|Domain/i);
        expect([401, 403]).toContain((await call(path, { headers: NAV_FROM_MFF })).status);         // one use
    });
    test('a launcher ticket works at the open address only, and is not used up elsewhere', async () => {
        const t = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: { launcher: { origin: LOCAL } } });
        const ticket = (await t.json()).url.split('ticket=')[1];
        expect((await call(`/api/demo/app/page?ticket=${ticket}`, { headers: { 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json' } })).status).toBe(401);
        expect((await call(`/api/demo/app/__mff/open?ticket=${ticket}`, { headers: NAV_FROM_MFF })).status).toBe(200);
    });
    test('the cross-site exception is for the launcher ticket only: an ordinary one still refuses a cross-site request', async () => {
        const t = await call('/api/demo/app-ticket', { method: 'POST', headers: { Authorization: 'Bearer good' }, body: {} });
        expect(t.status).toBe(409);        // no apps address in this test: nothing else makes an ordinary ticket here
        const res = await call('/api/demo/app/page?ticket=' + '0'.repeat(64), { headers: NAV_FROM_MFF });
        expect(res.status).toBe(403);
    });
});

describe('a launcher session', () => {
    test('passes the program through with nothing moved under the base, and scripts at root-relative addresses', async () => {
        const { cookie } = await launcherSession();
        const page = await call('/api/demo/app/page', { headers: { cookie, 'Sec-Fetch-Site': 'same-origin', Accept: 'text/html', Referer: `${LOCAL}/projects/1` } });
        expect(page.status).toBe(200);
        const html = await page.text();
        expect(html).toContain('<script src="/__mff/inject.js"></script>');
        expect(html).toContain('href="/assets/a.css"');
        expect(html).not.toContain('/api/demo');
        expect(html).not.toContain('shim.js');
        expect(html).not.toContain('track.js');
        expect(seen[0].headers.referer).toBe(`http://127.0.0.1:${programPort}/projects/1`);
        const redirect = await call('/api/demo/app/redirect', { headers: { cookie, 'Sec-Fetch-Site': 'same-origin' } });
        expect(redirect.headers.get('location')).toBe('/login?next=/a');
        const inject = await call('/api/demo/app/__mff/inject.js', { headers: { cookie, 'Sec-Fetch-Site': 'same-origin' } });
        expect(await inject.text()).toBe('window.X=1;');
    });
    test('its own localhost address is "own" for a request that changes something, another address is not', async () => {
        const { cookie } = await launcherSession();
        const post = (origin) => call('/api/demo/app/echo', { method: 'POST', headers: { cookie, ...(origin ? { Origin: origin } : {}) }, body: { a: 1 } });
        expect((await post(LOCAL)).status).toBe(200);
        expect((await post('http://localhost:6666')).status).toBe(403);
        expect((await post('https://evil.example')).status).toBe(403);
        expect((await post(null)).status).toBe(403);
    });
    test('an address of the same kind is not own without a launcher session', async () => {
        const res = await call('/api/demo/app/echo', { method: 'POST', headers: { Origin: LOCAL }, body: { a: 1 } });
        expect(res.status).toBe(403);
    });
});

describe('a person with no session who asks for a page', () => {
    test('gets a page that sends them to MFF\'s sign-in from the address they came on', async () => {
        const res = await call('/api/demo/app/', { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Site': 'none' } });
        expect(res.status).toBe(401);
        expect(res.headers.get('content-type')).toMatch(/text\/html/);
        const html = await res.text();
        expect(html).toContain('"https://mff.test/MFF/open-app"');
        expect(html).toContain('"demo"');
        expect(html).toContain('location.origin');
        const noFetchHeaders = await call('/api/demo/app/', { headers: { Accept: 'text/html,application/xhtml+xml' } });
        expect(noFetchHeaders.headers.get('content-type')).toMatch(/text\/html/);
    });
    test('MFF\'s own frame and every other request get the plain answer', async () => {
        const frame = await call('/api/demo/app/', { headers: { 'Sec-Fetch-Dest': 'iframe' } });
        expect(frame.status).toBe(401);
        expect(frame.headers.get('content-type')).toMatch(/json/);
        const post = await call('/api/demo/app/', { method: 'POST', headers: { 'Sec-Fetch-Dest': 'document' } });
        expect(post.headers.get('content-type')).toMatch(/json/);
        const plain = await call('/api/plain/app/', { headers: { 'Sec-Fetch-Dest': 'document' } });
        expect(plain.headers.get('content-type')).toMatch(/json/);
    });
});

describe('POST /open-app', () => {
    const ask = (body, token = 'good') => call('/api/open-app', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body });
    test('gives the one-time address on the person\'s local proxy', async () => {
        const res = await ask({ module: 'demo', return: 'http://127.0.0.1:4000' });
        expect(res.status).toBe(200);
        const { url } = await res.json();
        expect(url).toMatch(/^http:\/\/127\.0\.0\.1:4000\/__mff\/open\?ticket=[0-9a-f]{64}$/);
        const redeemed = await call(`/api/demo/app${url.slice('http://127.0.0.1:4000'.length)}`, { headers: NAV_FROM_MFF });
        expect(redeemed.status).toBe(200);
    });
    test('refuses an address that is not the person\'s own computer', async () => {
        expect((await ask({ module: 'demo', return: 'https://evil.example' })).status).toBe(400);
        expect((await ask({ module: 'demo', return: 'http://localhost' })).status).toBe(400);
        expect((await ask({ module: 'demo' })).status).toBe(400);
    });
    test('the same not-found for a module with no such program, an unknown one, and one the person may not use', async () => {
        expect((await ask({ module: 'plain', return: LOCAL })).status).toBe(404);
        expect((await ask({ module: 'nothing', return: LOCAL })).status).toBe(404);
        expect((await ask({ module: '../x', return: LOCAL })).status).toBe(404);
        expect((await ask({ module: 'demo', return: LOCAL }, 'other')).status).toBe(404);
    });
    test('needs core\'s own sign-in and is refused while viewing as another person', async () => {
        expect((await ask({ module: 'demo', return: LOCAL }, null)).status).toBe(401);
        expect((await ask({ module: 'demo', return: LOCAL }, 'view')).status).toBe(403);
    });
});
