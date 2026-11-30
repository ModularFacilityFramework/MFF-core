// The apps origin: a second address of this deployment, for pages that are NOT MFF's own - a web application shown
// through a module's proxy, and whatever its jobs write. On MFF's own address such a page's scripts could read the
// sign-in tokens MFF keeps in the browser. On another origin the browser keeps them apart.
//
// Two settings in App_backend/.env, both or neither:
//   APPS_ORIGIN        the public address, e.g. https://lab.example.org:8443 (a different port or host name from the app)
//   APPS_BACKEND_PORT  the local port core listens on for it (127.0.0.1 only); the web server forwards that address there
// The PORT A CONNECTION ARRIVES ON decides which address it belongs to (a Host or X-Forwarded-Host header never does).
// On this port only the paths a module flags  "identifiedRoutes": [{ "path": ..., "origin": "apps" }]  exist, each signed
// in by that module (moduleIdentify.js) with the usual module access check; everything else is 404. On the app's own
// port those paths are 404. Without the two settings there is no second listener, coreApi.appsOrigin is null, and a
// flagged path answers nowhere.
// There is no CORS here, and a request that changes something must come from the apps origin itself. One thing more is
// let in: the app showing the application, a "same-site" GET navigation of a window or frame. So such a GET must never
// change anything: any other page of the same site (a neighbour under the same domain) can cause it too.
// LIMIT: cookies do not separate ports. A page served here can read the host name's script-readable cookies and can set
// cookies for the whole host name.
// LIMIT: the pages served here are NOT kept apart from each other. Every module's flagged paths share this one origin, so
// a script on any of them can use another's session (its paths with its cookie, HttpOnly and path-scoped or not, its
// WebSockets, its framed pages, its storage). Only a page sent with CSP "sandbox" without allow-same-origin cannot.
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const { trustedOrigins, crossSiteRefusal } = require('./crossSite');

const HOST = '127.0.0.1';

class AppsOriginConfigError extends Error {}

// -> { origin, port, appOrigins } | null (both settings empty). Throws on anything else: a half-set or unsafe pair must
// stop the backend, never be guessed at.
function readAppsSettings({ appsOrigin, appsPort, backendPort, frontendUrl, corsOrigins } = {}) {
    const address = String(appsOrigin || '').trim();
    const portText = String(appsPort || '').trim();
    if (!address && !portText) return null;
    const fail = (why) => { throw new AppsOriginConfigError(`APPS_ORIGIN / APPS_BACKEND_PORT in App_backend/.env: ${why}`); };
    if (!address || !portText) fail('set both, or neither');

    let url;
    try { url = new URL(address); } catch (_) { fail('APPS_ORIGIN is not an address (expected https://host or https://host:port)'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('APPS_ORIGIN must start with http:// or https://');
    // A path, user name, query or fragment is refused rather than dropped: it would not mean what was typed.
    if (url.username || url.password || url.pathname !== '/' || /[?#]/.test(address)) fail('APPS_ORIGIN is scheme, host and port only (no path, user name, "?" or "#")');
    if (!/^[A-Za-z0-9.-]+$|^\[[0-9A-Fa-f:.]+\]$/.test(url.hostname)) fail('APPS_ORIGIN has a host name that cannot be used');

    const port = Number(portText);
    if (!/^\d+$/.test(portText) || port < 1 || port > 65535) fail('APPS_BACKEND_PORT must be a port number');
    if (backendPort !== undefined && port === Number(backendPort)) fail('APPS_BACKEND_PORT must differ from BACKEND_PORT');

    const appOrigins = [...trustedOrigins({ frontendUrl, corsOrigins })];
    if (!appOrigins.length) fail('FRONTEND_URL or CORS_ORIGINS must name the app\'s own address: only those pages may show the apps origin in a frame');
    // Host name and port alone are compared: a browser told to use https for a host name (HSTS) turns
    // http://host into https://host, which would put both on one origin.
    const clash = appOrigins.find((app) => new URL(app).host === url.host.toLowerCase());
    if (clash) fail(`APPS_ORIGIN must differ from the app's own address ${clash} in host name or port`);

    return { origin: url.origin.toLowerCase(), port, appOrigins };
}

// The cross-site rule of the apps port, for a request or a WebSocket handshake. Only the apps origin is "own": not
// FRONTEND_URL, not CORS_ORIGINS, and not whatever the Host header says. -> why it is refused, or null.
function appsCrossSiteRefusal(req, appsOrigin, options) {
    const headers = { ...req.headers };
    delete headers.host;
    const refusal = crossSiteRefusal({ method: req.method, headers }, new Set([appsOrigin]), options);
    if (!refusal) return null;
    // The app opening the application in a window or frame: a "same-site" GET navigation, and nothing else.
    if (req.method === 'GET' && req.headers['sec-fetch-site'] === 'same-site' && req.headers['sec-fetch-mode'] === 'navigate'
        && ['document', 'iframe'].includes(req.headers['sec-fetch-dest'])) return null;
    return refusal;
}

// Every answer of the apps port carries core's frame-ancestors policy, whatever the module or the application behind
// its proxy sets: a second Content-Security-Policy can only restrict further, so theirs is kept and this one added.
function keepFrameAncestors(res, policy) {
    const writeHead = res.writeHead;
    res.writeHead = function writeHeadWithFrameAncestors(status, reason, headers) {
        const message = typeof reason === 'string' ? reason : undefined;
        const given = message === undefined ? reason : headers;
        if (Array.isArray(given)) {
            // [name, value, name, value ...] or [[name, value] ...]; a repeated name keeps every value
            const pairs = Array.isArray(given[0]) ? given : given.reduce((all, v, i) => (i % 2 ? all : [...all, [v, given[i + 1]]]), []);
            for (const [name] of pairs) this.removeHeader(name);
            for (const [name, value] of pairs) this.appendHeader(name, value);
        } else if (given) {
            for (const [name, value] of Object.entries(given)) if (value !== undefined) this.setHeader(name, value);
        }
        const current = [].concat(this.getHeader('content-security-policy') || []);
        if (!current.includes(policy)) this.setHeader('Content-Security-Policy', [...current, policy]);
        return message === undefined ? writeHead.call(this, status) : writeHead.call(this, status, message);
    };
}

// The second Express app and its server. moduleLoader.js mounts each module that has "origin": "apps" routes here, behind
// a gate that knows only the module's own sign-in. Request bodies are left unread: what is behind these paths is a proxy.
function createAppsListener(settings, { before = [], onError = null } = {}) {
    const policy = `frame-ancestors ${[...settings.appOrigins, '\'self\''].join(' ')}`;
    const app = express();
    app.set('trust proxy', 1);
    app.use((req, res, next) => {
        keepFrameAncestors(res, policy);
        res.setHeader('Content-Security-Policy', policy);
        req.mffListener = 'apps';
        next();
    });
    // X-Frame-Options is left out (it cannot name another origin); frame-ancestors above says who may frame.
    app.use(helmet({ contentSecurityPolicy: false, frameguard: false }));
    for (const middleware of before) app.use(middleware);

    const mounts = express.Router();
    app.use(mounts);
    app.use((req, res) => res.status(404).json({ error: 'Not found' }));
    app.use((err, req, res, next) => {
        if (onError) onError(err);
        if (res.headersSent) return next(err);
        const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
        return res.status(status).json({ error: status === 500 ? 'An unexpected error occurred' : 'Bad request' });
    });

    // allows(req) = is this one of the module's apps paths? Anything else falls through to the 404 above, whatever the
    // module's router would have answered.
    function mount(prefix, allows, gate, router) {
        mounts.use(prefix, (req, res, next) => {
            if (!allows(req)) return next();
            return gate(req, res, (err) => (err ? next(err) : router(req, res, next)));
        });
    }

    // Resolves with the listening server; rejects when the port cannot be had (index.js then stops: appsOrigin must
    // never be announced without its listener).
    function listen(port = settings.port) {
        return new Promise((resolve, reject) => {
            const server = http.createServer(app);
            server.once('error', reject);
            server.listen(port, HOST, () => { server.removeListener('error', reject); resolve(server); });
        });
    }

    return { app, mount, listen, origin: settings.origin, port: settings.port, host: HOST, framePolicy: policy };
}

module.exports = { readAppsSettings, appsCrossSiteRefusal, keepFrameAncestors, createAppsListener, AppsOriginConfigError };
