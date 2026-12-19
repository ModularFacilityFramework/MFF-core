// One shared "embedded app" for every module that shows a program of its own inside MFF (coreApi.createEmbeddedApp):
// the program runs on this server at a local address (http://127.0.0.1:PORT) and the person sees it in a frame, already
// signed in with their MFF sign-in. Moorhen, CCP4i2 and Doppio keep their own proxies; new modules use this one.
//
// What it does, for one module and one path (for example "/app"):
//   1. POST <path>-ticket (core's own sign-in, module access, no "view as"): the module's prepare() hook may sign the
//      person in to the program server-side; a one-use ticket (60 s) is made and the answer is { url, expiresIn }, the
//      address of the program on the APPS ORIGIN (services/appsOrigin.js) with ?ticket=;
//   2. <path>/... (the module's "identifiedRoutes" entry, "origin": "apps"): the ticket is exchanged ONCE for an HttpOnly
//      cookie (the browser is sent on to the same address without the ticket); every later request, HTTP and WebSocket,
//      is signed in by that cookie, and core checks the person and the module access on every one of them;
//   3. the request is passed on to the local program, and the answer back, with:
//        - the program's own cookies kept on the server (cookies: "hold", the default) and sent back on its requests,
//          so the browser never holds a second sign-in and never sends MFF's cookies to the program; "pass" hands them on
//          with the path moved under the proxy;
//        - the program's X-Frame-Options and CSP frame-ancestors left out (core adds its own on the apps origin);
//        - "Location" redirects moved under the proxy;
//        - a program that calls the HOST ROOT (/api, /websocket ...) made to call the proxy instead: in the HTML the
//          src/href/action values that start with one of `rootPaths` are moved under the proxy, and a small script
//          (served at <path>/__mff/shim.js, put in every HTML page) does the same for fetch, XMLHttpRequest, WebSocket,
//          EventSource, sendBeacon, history and the src/href/action of elements made later. LIMIT: addresses built
//          inside the program's own JavaScript files and CSS are not rewritten, and a program that reads
//          location.pathname sees the proxy path.
//   4. hooks of the module: prepare (once per ticket), upstream (every request: headers and cookies to add) and
//      injectScript (JavaScript for the page, per person, served at <path>/__mff/inject.js after the shim).
//   5. For the programs that offer it (options.launcher: true), a browser on the person's OWN computer can use the same
//      address through a local proxy (CCP4 10's ccp4cloud-remote): http://localhost:PORT/<x> is sent to <base>/<x>.
//      The ticket route then accepts { launcher: { origin: "http://localhost:PORT" } } (only http://localhost and
//      http://127.0.0.1, with a port), or the core route POST <apiBasePath>/open-app does it for MFF's "open-app"
//      page: a person with no session is sent to MFF's sign-in (MFA included) and back. That session's cookie is host
//      only with Path=/, no Secure, and nothing is moved under the base (the browser already is "inside" it).
//      Once only, options.open(ctx) may answer the few requests a local program makes with no browser sign-in.
// A session ends when its time is up, when the person signs out (coreApi.onUserSignOut) or when the account can no
// longer sign in (core's identified-route check, on every request).
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { isUnsafePath } = require('./moduleIdentify');

const TICKET_MS = 60 * 1000;
const DEFAULT_SESSION_MINUTES = 8 * 60;
const MAX_SESSION_MINUTES = 24 * 60;
const MAX_SESSIONS_PER_USER = 20;
const CONNECT_TIMEOUT_MS = 15 * 1000;
const MAX_HTML_BYTES = 10 * 1024 * 1024;
const SHIM = '/__mff/shim.js';
const INJECT = '/__mff/inject.js';
const OPEN = '/__mff/open';
const OPEN_PATH = /\/__mff\/open\/?$/;
const TRACK = '/__mff/track.js';

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

const randomId = () => crypto.randomBytes(32).toString('hex');
// The only addresses a launcher session may belong to: the person's own computer, with a port.
const LAUNCHER_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):(\d{1,5})$/;
function launcherOriginOf(value) {
    const text = typeof value === 'string' ? value : '';
    const m = LAUNCHER_ORIGIN.exec(text);
    if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) throw new EmbedError(400, 'That address is not allowed (only http://localhost or http://127.0.0.1 with a port)');
    return text;
}
const trimSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

class EmbedError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

// ---------------------------------------------------------------------------------------------- the pure helpers

// Does this root-absolute path belong to the program's own root paths (and so move under the proxy)?
function matchesRoot(path, roots, base) {
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return false;
    if (path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`)) return false;      // already moved
    if (roots === '*') return true;
    return roots.some((r) => path === r || path.startsWith(`${r}/`) || path.startsWith(`${r}?`) || path.startsWith(`${r}#`));
}

// A "Location" from the program: its own root paths and its own address move under the proxy; anything else is left.
function rewriteLocation(location, base, targetOrigin) {
    if (typeof location !== 'string') return location;
    if (location.startsWith('//')) return location;
    if (location.startsWith('/')) return `${base}${location}`;
    try {
        const url = new URL(location);
        if (url.origin === targetOrigin) return `${base}${url.pathname}${url.search}${url.hash}`;
    } catch (_) { /* relative or not an address: as is */ }
    return location;
}

// HTML: src/href/action/poster/formaction with a quoted root path -> under the proxy; then the scripts, as the first
// children of <head> (or of <html>, or at the very start).
function transformHtml(html, { base, roots, injectInline, shim = true, track = true }) {
    const moved = html.replace(/(\s(?:src|href|action|poster|formaction)\s*=\s*)(["'])(\/(?!\/)[^"']*)\2/gi,
        (all, head, quote, value) => (matchesRoot(value, roots, base) ? `${head}${quote}${base}${value}${quote}` : all));
    const tags = shim ? [`<script src="${base}${SHIM}"></script>`] : [];
    if (track) tags.push(`<script src="${base}${TRACK}"></script>`);
    if (injectInline) tags.push(`<script src="${base}${INJECT}"></script>`);
    const insert = tags.join('');
    for (const pattern of [/<head(\s[^>]*)?>/i, /<html(\s[^>]*)?>/i]) {
        const found = pattern.exec(moved);
        if (found) return moved.slice(0, found.index + found[0].length) + insert + moved.slice(found.index + found[0].length);
    }
    return insert + moved;
}

// The script every page of the program gets first. base: the proxy's public path; roots: '*' or ['/api', ...].
function shimSource({ base, roots }) {
    return `(function(){
var B=${JSON.stringify(base)},R=${JSON.stringify(roots)},O=location.origin;
function own(u){
  if(typeof u!=='string')return u;
  if(u.indexOf(O+'/')===0)u=u.slice(O.length);
  else if(/^wss?:\\/\\//i.test(u)){var m=/^wss?:\\/\\/([^\\/]+)(\\/.*)?$/i.exec(u);if(!m||m[1]!==location.host)return u;u=m[2]||'/';}
  return u;
}
function fix(u){
  var v=own(u);
  if(typeof v!=='string'||v.charAt(0)!=='/'||v.charAt(1)==='/')return u;
  if(v===B||v.indexOf(B+'/')===0||v.indexOf(B+'?')===0)return u;
  if(R!=='*'){var hit=false;for(var i=0;i<R.length;i++){var r=R[i];if(v===r||v.indexOf(r+'/')===0||v.indexOf(r+'?')===0||v.indexOf(r+'#')===0){hit=true;break;}}if(!hit)return u;}
  return B+v;
}
function wsUrl(u){
  var v=own(u);
  if(typeof v==='string'&&v.charAt(0)==='/'){var f=fix(v);return (location.protocol==='https:'?'wss://':'ws://')+location.host+f;}
  return u;
}
var of=window.fetch;
if(of)window.fetch=function(i,n){
  if(typeof i==='string')return of.call(this,fix(i),n);
  if(typeof Request!=='undefined'&&i instanceof Request){var f=fix(i.url);if(f!==i.url)return of.call(this,new Request(f,i),n);}
  if(i&&typeof i.href==='string')return of.call(this,fix(i.href),n);
  return of.call(this,i,n);
};
var ox=XMLHttpRequest.prototype.open;
XMLHttpRequest.prototype.open=function(m,u){var a=Array.prototype.slice.call(arguments);a[1]=fix(String(u));return ox.apply(this,a);};
var OW=window.WebSocket;
if(OW){var W=function(u,p){return p===undefined?new OW(wsUrl(String(u))):new OW(wsUrl(String(u)),p);};W.prototype=OW.prototype;['CONNECTING','OPEN','CLOSING','CLOSED'].forEach(function(k){W[k]=OW[k];});window.WebSocket=W;}
var OE=window.EventSource;
if(OE){var E=function(u,c){return new OE(fix(String(u)),c);};E.prototype=OE.prototype;window.EventSource=E;}
if(navigator.sendBeacon){var ob=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return ob(fix(String(u)),d);};}
['pushState','replaceState'].forEach(function(k){var o=history[k];history[k]=function(s,t,u){return o.call(this,s,t,u==null?u:fix(String(u)));};});
var sa=Element.prototype.setAttribute;
Element.prototype.setAttribute=function(n,v){var l=String(n).toLowerCase();if(l==='src'||l==='href'||l==='action'||l==='poster'||l==='formaction')v=fix(String(v));return sa.call(this,n,v);};
[['HTMLImageElement','src'],['HTMLScriptElement','src'],['HTMLIFrameElement','src'],['HTMLSourceElement','src'],['HTMLMediaElement','src'],['HTMLLinkElement','href'],['HTMLAnchorElement','href'],['HTMLFormElement','action']].forEach(function(p){
  var C=window[p[0]];if(!C)return;var d=Object.getOwnPropertyDescriptor(C.prototype,p[1]);if(!d||!d.set)return;
  Object.defineProperty(C.prototype,p[1],{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){d.set.call(this,fix(String(v)));}});
});
})();
`;
}

// Tells the page that shows the program (MFF) where in the program the person is, so that it can open it there again.
// Runs only in a frame; says nothing but the address inside the program (path, query, hash).
const TRACK_SOURCE = `(function(){
if(window.parent===window)return;
var last='';
function send(){var p=location.pathname+location.search+location.hash;if(p===last)return;last=p;try{window.parent.postMessage({mffEmbed:'location',path:p},'*');}catch(e){}}
['pushState','replaceState'].forEach(function(k){var o=history[k];history[k]=function(){var r=o.apply(this,arguments);send();return r;};});
window.addEventListener('popstate',send);window.addEventListener('hashchange',send);window.addEventListener('load',send);
send();
})();
`;

// "name=value; Path=...; Max-Age=0" -> { name, value, remove }
function parseSetCookie(line) {
    const parts = String(line).split(';');
    const first = parts.shift();
    const eq = first.indexOf('=');
    if (eq <= 0) return null;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    let remove = value === '';
    for (const part of parts) {
        const [k, v = ''] = part.split('=');
        const key = k.trim().toLowerCase();
        if (key === 'max-age' && Number(v) <= 0) remove = true;
        if (key === 'expires' && Date.parse(v) < Date.now()) remove = true;
    }
    return { name, value, remove };
}

// A cookie sent on to the browser (cookies: "pass"): the path moves under the proxy, the domain is dropped.
function movedCookie(line, base, secure) {
    const parts = String(line).split(';').map((p) => p.trim()).filter(Boolean);
    const kept = parts.filter((p, i) => i === 0 || !/^(domain|path|secure|samesite)\s*(=|$)/i.test(p));
    kept.push(`Path=${base}/`, 'SameSite=Lax');
    if (secure) kept.push('Secure');
    return kept.join('; ');
}

function cookieHeader(...jars) {
    const merged = new Map();
    for (const jar of jars) for (const [k, v] of Object.entries(jar || {})) merged.set(k, v);
    return [...merged].map(([k, v]) => `${k}=${v}`).join('; ');
}

function readCookie(header, name) {
    for (const part of String(header || '').split(';')) {
        const eq = part.indexOf('=');
        if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return null;
}

const without = (header, name) => String(header || '').split(';').map((p) => p.trim()).filter((p) => p && p.slice(0, p.indexOf('=')).trim() !== name).join('; ');

// A path INSIDE the program that the person may be sent to: "/", "/projects?x=1".
function safeInside(to) {
    if (to === undefined || to === null || to === '') return '/';
    if (typeof to !== 'string' || to.length > 2000 || !to.startsWith('/') || to.startsWith('//') || /[\\\s]/.test(to) || isUnsafePath(to)) {
        throw new EmbedError(400, 'That address inside the program is not allowed');
    }
    return to;
}

// ---------------------------------------------------------------------------------------------- the service

// getAppsOrigin: () => "https://host:port" | null. signOut: { register(moduleId, handler) } (signOutEvents).
function refuseSocket(socket, status, text) {
    try { if (socket.writable) socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); } catch (_) { /* gone */ }
    try { socket.destroy(); } catch (_) { /* gone */ }
}

// apps / upgrade: the apps listener and the upgrade service, only for a program that owns the root of the apps origin
// (options.root). loadActiveUser, canAccess, canAccessPage and the two cross-site rules do for it what core's gate does
// for a module path.
function createEmbeddedAppService({
    apiBasePath, getAppsOrigin = () => null, getSignInUrl = () => null, authenticateToken, logger = console, now = () => Date.now(),
    apps = null, upgrade = null, loadActiveUser = null, canAccess = null, canAccessPage = null, refuseCrossSite = null, refuseCrossSiteSocket = null
}) {
    const launchers = new Map();     // moduleId -> launch({ user, req, origin, to }) for the programs with options.launcher

    function create(moduleId, { mountPath, registerIdentifiedRoute, registerUpgradeHandler, onUserSignOut }, options = {}) {
        const {
            router, target, rootPaths = [], cookies = 'hold', root = false, page, ticketGuards = [], websocket = true,
            prepare, upstream, upstreamResponse, injectScript, intercept, open, launcher = false, transformHtml: changeHtml, responseHeaders = {}, sessionMinutes = DEFAULT_SESSION_MINUTES, rewriteOrigin = true, label = moduleId
        } = options;
        const path = trimSlash(options.path === undefined ? '/app' : String(options.path));
        if (!router || typeof router.use !== 'function') throw new Error('createEmbeddedApp: options.router (the module\'s Express router) is required');
        if (!/^(?:\/[A-Za-z0-9._~-]+)+$/.test(path) || path.split('/').some((s) => s === '.' || s === '..')) throw new Error('createEmbeddedApp: options.path must be a plain path like "/app"');
        if (!target) throw new Error('createEmbeddedApp: options.target (the program\'s local address, or a function that gives it) is required');
        if (cookies !== 'hold' && cookies !== 'pass') throw new Error('createEmbeddedApp: options.cookies is "hold" or "pass"');
        if (rootPaths !== '*' && !(Array.isArray(rootPaths) && rootPaths.every((r) => typeof r === 'string' && /^\/[A-Za-z0-9._~/-]+$/.test(r) && !r.endsWith('/')))) {
            throw new Error('createEmbeddedApp: options.rootPaths is "*" or a list like ["/api", "/websocket"]');
        }
        for (const [name, fn] of [['prepare', prepare], ['upstream', upstream], ['upstreamResponse', upstreamResponse], ['injectScript', injectScript], ['intercept', intercept], ['open', open], ['transformHtml', changeHtml]]) {
            if (fn !== undefined && typeof fn !== 'function') throw new Error(`createEmbeddedApp: options.${name} must be a function`);
        }
        if (!responseHeaders || typeof responseHeaders !== 'object' || Array.isArray(responseHeaders)) throw new Error('createEmbeddedApp: options.responseHeaders is an object { name: value }');
        const minutes = Math.min(Math.max(Number(sessionMinutes) || DEFAULT_SESSION_MINUTES, 1), MAX_SESSION_MINUTES);
        const ticketPath = `${path}-ticket`;
        // root: the program owns the HOST ROOT of the apps origin, for one built for it (absolute /assets, a router at "/").
        // Then nothing is moved under a path: its own addresses are left as they are.
        const base = root ? '' : `${apiBasePath}${mountPath}${path}`;
        const cookieName = `mffembed_${moduleId.replace(/[^A-Za-z0-9]/g, '_')}`;

        const sessions = new Map();     // sid -> { userId, expires, jar, data }
        const tickets = new Map();      // ticket -> { sid, to, expires }

        const sweep = () => {
            const t = now();
            for (const [k, s] of sessions) if (s.expires <= t) sessions.delete(k);
            for (const [k, v] of tickets) if (v.expires <= t || !sessions.has(v.sid)) tickets.delete(k);
        };
        const timer = setInterval(sweep, 60 * 1000);
        if (timer.unref) timer.unref();

        if (typeof onUserSignOut === 'function') {
            onUserSignOut(({ userId }) => { for (const [k, s] of sessions) if (s.userId === Number(userId)) sessions.delete(k); });
        }

        const sessionOf = (req) => {
            const sid = readCookie(req.headers.cookie, cookieName);
            const s = sid && sessions.get(sid);
            if (!s) return null;
            if (s.expires <= now()) { sessions.delete(sid); return null; }
            return { sid, session: s };
        };

        // ---- 2. core calls this on every request under <path>: cookie, or a ticket once
        const identify = async (req) => {
            const found = sessionOf(req);
            if (found) { req.mffEmbedSession = found.session; return found.session.userId; }
            if (req.method !== 'GET') return null;
            const ticket = req.query && typeof req.query.ticket === 'string' ? req.query.ticket : null;
            const issued = ticket && tickets.get(ticket);
            if (!issued) return null;
            // a launcher ticket works at one address only, and is not used up by a request to any other
            if (issued.launcher && !OPEN_PATH.test(req.path)) return null;
            tickets.delete(ticket);                                       // one use, also when refused below
            const s = sessions.get(issued.sid);
            if (!s || issued.expires <= now()) return null;
            req.mffEmbedFirst = { sid: issued.sid, session: s, to: issued.to };
            req.mffEmbedSession = s;
            return s.userId;
        };
        const identifyUpgrade = async (req) => {
            const found = sessionOf(req);
            if (!found) return null;
            req.mffEmbedSession = found.session;
            return found.session.userId;
        };

        if (!root) {
            const hooks = {};
            if (open) hooks.open = (ctx) => open(ctx);
            if (launcher) {
                // the person's own address counts as "own" for requests that carry their launcher session
                hooks.trustOrigin = (req) => { const f = sessionOf(req); return (f && f.session.launcher) || null; };
                // the one navigation that comes from MFF's own page to the person's localhost: a read, with a secret in it
                hooks.exemptCrossSite = (req, inner) => {
                    if (req.method !== 'GET' || !OPEN_PATH.test(inner)) return false;
                    const t = req.query && typeof req.query.ticket === 'string' ? tickets.get(req.query.ticket) : null;
                    return !!(t && t.launcher && t.expires > now());
                };
                hooks.unauthenticated = (req, res) => signInPage(req, res);
            }
            registerIdentifiedRoute(path, { identify, ...(page ? { page } : {}), ...hooks });
            if (websocket) registerUpgradeHandler(path, (req, socket, head) => proxyUpgrade(req, socket, head), { identify: identifyUpgrade, ...(page ? { page } : {}) });
        }

        // ---- 1. the ticket
        // A session for this person and a one-use ticket for it. launcherOrigin: the person's own localhost address (launcher).
        async function issue({ user, req, to, launcherOrigin = null }) {
            const userId = Number(user.id);
            // the person's own sessions: the oldest go first
            const mine = [...sessions].filter(([, s]) => s.userId === userId).sort((a, b) => a[1].expires - b[1].expires);
            while (mine.length >= MAX_SESSIONS_PER_USER) sessions.delete(mine.shift()[0]);
            const session = { userId, expires: now() + minutes * 60 * 1000, jar: {}, data: undefined, launcher: launcherOrigin };
            if (prepare) {
                const made = await prepare({ user, req });
                if (made && typeof made === 'object') {
                    session.data = made.data;
                    for (const [k, v] of Object.entries(made.cookies || {})) session.jar[k] = String(v);
                }
            }
            const sid = randomId();
            sessions.set(sid, session);
            const ticket = randomId();
            tickets.set(ticket, { sid, to, expires: now() + TICKET_MS, launcher: launcherOrigin });
            return ticket;
        }

        const fail500 = (err, what) => {
            const status = err && err.status >= 400 && err.status < 600 ? err.status : 500;
            if (status === 500) logger.error && logger.error({ module: moduleId, err: err && err.message }, `embedded app: ${what}`);
            return { status, error: status === 500 ? 'The program could not be opened' : String(err.message).slice(0, 300) };
        };

        router.post(ticketPath, authenticateToken, ...ticketGuards, async (req, res) => {
            try {
                if (req.user && req.user.viewAs) throw new EmbedError(403, 'This is not available while viewing as another person');
                const to = safeInside(req.body && req.body.to);
                res.set('Cache-Control', 'no-store');
                if (req.body && req.body.launcher !== undefined) {
                    // for a browser on the person's own computer, through their local proxy (see the header)
                    if (!launcher) throw new EmbedError(404, 'Not found');
                    const origin = launcherOriginOf(req.body.launcher && req.body.launcher.origin);
                    const ticket = await issue({ user: req.user, req, to, launcherOrigin: origin });
                    return res.json({ url: `${origin}${OPEN}?ticket=${ticket}`, base, expiresIn: TICKET_MS / 1000 });
                }
                const origin = getAppsOrigin();
                if (typeof origin !== 'string' || !origin) throw new EmbedError(409, `${label} is shown on a second address of this site, and that address is not set up (APPS_ORIGIN and APPS_BACKEND_PORT in the backend .env). Ask an administrator.`);
                const ticket = await issue({ user: req.user, req, to });
                const url = root
                    ? `${origin}${OPEN}?ticket=${ticket}&to=${encodeURIComponent(to)}`
                    : `${origin}${base}${to}${to.includes('?') ? '&' : '?'}ticket=${ticket}`;
                return res.json({ url, base, expiresIn: TICKET_MS / 1000 });
            } catch (err) {
                const f = fail500(err, 'the ticket could not be made');
                return res.status(f.status).json({ error: f.error });
            }
        });

        // The MFF page "open-app" (core route POST /open-app): the same, for a person who is signed in to MFF.
        if (launcher) {
            launchers.set(moduleId, async ({ user, req, origin, to }) => {
                const where = launcherOriginOf(origin);
                // the same module access (and page) check as for the ticket route; a person with no access learns nothing
                if (!canAccess || !(await canAccess(user, moduleId))) throw new EmbedError(404, 'Not found');
                if (page && canAccessPage && !(await canAccessPage(user, moduleId, page))) throw new EmbedError(404, 'Not found');
                if (user.viewAs) throw new EmbedError(403, 'This is not available while viewing as another person');
                const ticket = await issue({ user, req, to: safeInside(to), launcherOrigin: where });
                return `${where}${OPEN}?ticket=${ticket}`;
            });
        }

        // The answer for a browser with no session that asks for a PAGE (a person starting the launcher while signed out):
        // a page that sends it to MFF's sign-in, and back, from its own address. Never for a frame of MFF.
        function signInPage(req, res) {
            if (req.method !== 'GET') return false;
            const dest = req.headers['sec-fetch-dest'];
            const wantsPage = dest === 'document' || (dest === undefined && String(req.headers.accept || '').includes('text/html'));
            const signIn = getSignInUrl();
            if (!wantsPage || typeof signIn !== 'string' || !signIn) return false;
            const js = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
            res.status(401).set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).send(
                `<!doctype html><meta charset="utf-8"><title>${String(label).replace(/[<>&"]/g, '')} - sign in to MFF</title>` +
                '<p id="m">Opening MFF so that you can sign in...</p>' +
                `<noscript>Open MFF in your browser, sign in, and start ${String(label).replace(/[<>&"]/g, '')} again from the program on your computer.</noscript>` +
                `<script>(function(){var o=location.origin;if(!/^http:\\/\\/(localhost|127\\.0\\.0\\.1):\\d{1,5}$/.test(o)){document.getElementById('m').textContent='Sign in to MFF first, then open this program from MFF.';return;}` +
                `location.replace(${js(signIn)}+'?module='+encodeURIComponent(${js(moduleId)})+'&return='+encodeURIComponent(o));})();</script>`
            );
            return true;
        }

        // ---- the target
        async function targetFor(ctx) {
            const raw = typeof target === 'function' ? await target(ctx) : target;
            const url = new URL(String(raw));
            if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new EmbedError(502, 'The program address is not http or https');
            return { url, client: url.protocol === 'https:' ? https : http, origin: url.origin, prefix: url.pathname.replace(/\/+$/, '') };
        }

        async function upstreamExtras(req, rest) {
            if (!upstream) return { headers: {}, cookies: {} };
            const given = await upstream({ user: req.user, req, session: { data: req.mffEmbedSession.data }, path: rest });
            return { headers: (given && given.headers) || {}, cookies: (given && given.cookies) || {} };
        }

        // headers for the program, from the browser's
        function upstreamHeaders(req, t, rest, extras, { forUpgrade = false } = {}) {
            const out = {};
            for (const [k, v] of Object.entries(req.headers)) {
                const key = k.toLowerCase();
                if (key === 'host' || key === 'cookie' || key === 'content-length' && forUpgrade) continue;
                if (HOP.has(key) && !(forUpgrade && (key === 'connection' || key === 'upgrade'))) continue;
                if (key === 'accept-encoding' || key === 'x-forwarded-host' || key === 'x-forwarded-proto' || key === 'x-forwarded-for') continue;
                out[key] = v;
            }
            out.host = t.url.host;
            if (!forUpgrade) out['accept-encoding'] = 'identity';
            if (rewriteOrigin) {
                if (out.origin) out.origin = t.origin;
                if (out.referer) {
                    try {
                        const r = new URL(out.referer);
                        const mine = req.mffEmbedSession.launcher ? '' : base;       // a launcher browser sees the program's own paths
                        const inner = r.pathname.startsWith(mine) ? r.pathname.slice(mine.length) || '/' : r.pathname;
                        out.referer = `${t.origin}${inner}${r.search}`;
                    } catch (_) { delete out.referer; }
                }
            }
            const browser = cookies === 'pass' ? without(req.headers.cookie, cookieName) : '';
            const cookie = [browser, cookieHeader(req.mffEmbedSession.jar, extras.cookies)].filter(Boolean).join('; ');
            if (cookie) out.cookie = cookie;
            for (const [k, v] of Object.entries(extras.headers)) out[String(k).toLowerCase()] = v;
            return out;
        }

        const restOf = (url) => {
            const q = url.indexOf('?');
            const p = q === -1 ? url : url.slice(0, q);
            return { path: p === '' ? '/' : p, search: q === -1 ? '' : url.slice(q) };
        };

        // ---- 3. one HTTP request through
        async function handle(req, res) {
            try {
                if (!req.mffEmbedSession) throw new EmbedError(401, 'Authentication required');
                // the ticket, once: the cookie goes to the browser and it is sent on to the same address without it
                if (req.mffEmbedFirst) {
                    const sid = req.mffEmbedFirst.sid;
                    res.setHeader('Cache-Control', 'no-store');
                    if (req.mffEmbedFirst.session.launcher) {
                        // the person's own computer: the address they see starts at the program's root, there is no Secure
                        // (it is plain http on localhost) and no Domain (the cookie belongs to that one host name)
                        res.setHeader('Set-Cookie', `${cookieName}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${minutes * 60}`);
                        // NOT a redirect: the person came from MFF's page, so every request of a redirect chain is "cross-site" to
                        // the browser and the program's own address would be refused. A page that goes on by itself starts a
                        // new navigation from the person's own address (same-origin).
                        const to = req.mffEmbedFirst.to || '/';
                        const where = JSON.stringify(to).replace(/</g, '\\u003c');
                        const link = to.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
                        return res.status(200).type('text/html; charset=utf-8').send(
                            `<!doctype html><meta charset="utf-8"><title>${String(label).replace(/[<>&"]/g, '')}</title>` +
                            `<p>Opening ${String(label).replace(/[<>&"]/g, '')}... <a href="${link}">Continue</a></p>` +
                            `<script>location.replace(${where});</script>`
                        );
                    }
                    const secure = String(getAppsOrigin() || '').startsWith('https:');
                    res.setHeader('Set-Cookie', `${cookieName}=${sid}; Path=${base}; HttpOnly; SameSite=Lax; Max-Age=${minutes * 60}${secure ? '; Secure' : ''}`);
                    const { path: p, search } = restOf(req.url);
                    const rest = new URLSearchParams(search);
                    rest.delete('ticket');
                    const qs = rest.toString();
                    return res.redirect(303, `${base}${p}${qs ? `?${qs}` : ''}`);
                }
                const { path: rest, search } = restOf(req.url);
                if (isUnsafePath(req.url) || rest.startsWith('//')) throw new EmbedError(400, 'Bad request path');
                if (rest === SHIM) {
                    res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
                    return res.send(shimSource({ base: req.mffEmbedSession.launcher ? '' : base, roots: rootPaths }));
                }
                if (rest === TRACK) {
                    res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
                    return res.send(TRACK_SOURCE);
                }
                if (rest === INJECT) {
                    const code = injectScript ? await injectScript({ user: req.user, req, session: { data: req.mffEmbedSession.data } }) : '';
                    res.set({ 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
                    return res.send(typeof code === 'string' ? code : '');
                }
                if (rest.startsWith('/__mff/')) throw new EmbedError(404, 'Not found');
                // the module's own answer to a path of its own under the program's address (the body is not read by core)
                if (intercept && await intercept({ user: req.user, req, res, session: { data: req.mffEmbedSession.data }, path: rest })) {
                    if (!res.headersSent && !res.writableEnded) res.end();
                    return;
                }

                const t = await targetFor({ user: req.user, req, session: { data: req.mffEmbedSession.data } });
                const replayable = req.method === 'GET' || req.method === 'HEAD';
                const send = async (retried) => {
                    const extras = await upstreamExtras(req, rest);
                    const headers = upstreamHeaders(req, t, rest, extras);
                    let body = null;
                    if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && Object.keys(req.body).length) {
                        body = Buffer.from(JSON.stringify(req.body));          // core's own parser has read it (the app's own port)
                        headers['content-length'] = String(body.length);
                        delete headers['transfer-encoding'];
                    }
                    const up = t.client.request({ host: t.url.hostname, port: t.url.port || (t.url.protocol === 'https:' ? 443 : 80), method: req.method, path: `${t.prefix}${rest}${search}`, headers }, async (upRes) => {
                        clearTimeout(connectTimer);
                        try {
                            // the module may answer a refused or redirected request with a fresh sign-in of its own
                            if (upstreamResponse && (upRes.statusCode === 401 || upRes.statusCode === 403 || (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location))) {
                                const said = await upstreamResponse({
                                    user: req.user, req, session: { data: req.mffEmbedSession.data }, path: rest,
                                    status: upRes.statusCode, location: upRes.headers.location || null, headers: { ...upRes.headers }
                                });
                                const fresh = said && said.retryWith && said.retryWith.cookies;
                                if (fresh && typeof fresh === 'object') {
                                    for (const [k, v] of Object.entries(fresh)) req.mffEmbedSession.jar[k] = String(v);
                                    // a request with no body is asked again once; any other waits for the next one
                                    if (!retried && replayable) { upRes.resume(); await send(true); return; }
                                }
                            }
                            await answer(req, res, upRes, t, rest);
                        } catch (err) {
                            fail(res, err);
                        }
                    });
                    const connectTimer = setTimeout(() => up.destroy(new EmbedError(504, 'The program did not answer')), CONNECT_TIMEOUT_MS);
                    up.on('error', (err) => { clearTimeout(connectTimer); fail(res, err); });
                    res.on('close', () => { if (!res.writableEnded) up.destroy(); });
                    if (body) up.end(body); else if (replayable) up.end(); else req.pipe(up);
                };
                await send(false);
            } catch (err) {
                fail(res, err);
            }
        }

        function fail(res, err) {
            if (res.headersSent) { try { res.destroy(); } catch (_) { /* gone */ } return; }
            const status = err && err.status >= 400 && err.status < 600 ? err.status : 502;
            if (status === 502 && logger.warn) logger.warn({ module: moduleId, error: String(err && err.message).slice(0, 200) }, 'embedded app: the program did not answer');
            res.status(status).json({ error: status === 502 ? `${label} did not answer` : String(err.message).slice(0, 300) });
        }

        // ---- the answer back
        async function answer(req, res, upRes, t, rest) {
            const session = req.mffEmbedSession;
            const mine = session.launcher ? '' : base;                      // what the BROWSER sees: a launcher browser has no base
            const secure = !session.launcher && String(getAppsOrigin() || '').startsWith('https:');
            const out = {};
            const cookiesToBrowser = [];
            for (const [k, v] of Object.entries(upRes.headers)) {
                const key = k.toLowerCase();
                if (HOP.has(key)) continue;
                if (key === 'set-cookie') {
                    for (const line of [].concat(v)) {
                        if (cookies === 'pass') { cookiesToBrowser.push(movedCookie(line, mine, secure)); continue; }
                        const c = parseSetCookie(line);
                        if (c) { if (c.remove) delete session.jar[c.name]; else session.jar[c.name] = c.value; }
                    }
                    continue;
                }
                if (key === 'x-frame-options' || key === 'referrer-policy') continue;
                if (key === 'content-security-policy' || key === 'content-security-policy-report-only') {
                    const kept = String(v).split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors\b/i.test(d)).join('; ');
                    if (kept) out[key] = kept;
                    continue;
                }
                if (key === 'location') { out[key] = rewriteLocation(v, mine, t.origin); continue; }
                out[key] = v;
            }
            if (cookiesToBrowser.length) out['set-cookie'] = cookiesToBrowser;
            // the module's own headers on every answer (for example Document-Isolation-Policy), over the program's
            for (const [k, v] of Object.entries(responseHeaders)) out[String(k).toLowerCase()] = v;
            const type = String(upRes.headers['content-type'] || '').toLowerCase();
            const isHtml = type.includes('text/html') && req.method !== 'HEAD' && upRes.statusCode !== 204 && upRes.statusCode !== 304;
            if (!isHtml) {
                res.writeHead(upRes.statusCode, out);
                upRes.pipe(res);
                return;
            }
            // HTML: read it whole (it is changed), then send it
            const chunks = [];
            let size = 0;
            for await (const chunk of upRes) {
                size += chunk.length;
                if (size > MAX_HTML_BYTES) throw new EmbedError(502, `A page of ${label} is too large to show`);
                chunks.push(chunk);
            }
            let buffer = Buffer.concat(chunks);
            const encoding = String(upRes.headers['content-encoding'] || '').toLowerCase();
            if (encoding && encoding !== 'identity') {
                const undo = { gzip: zlib.gunzipSync, 'x-gzip': zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[encoding];
                if (!undo) throw new EmbedError(502, `${label} sent a page this site cannot read`);
                buffer = undo(buffer);
                delete out['content-encoding'];
            }
            let text = buffer.toString('utf8');
            if (changeHtml) {
                const changed = await changeHtml({ user: req.user, req, session: { data: session.data }, path: rest, html: text });
                if (typeof changed === 'string') text = changed;
            }
            const plain = root || !!session.launcher;      // nothing is moved under a path
            const html = transformHtml(text, { base: mine, roots: plain ? [] : rootPaths, injectInline: !!injectScript, shim: !plain, track: !session.launcher });
            const data = Buffer.from(html, 'utf8');
            out['content-length'] = String(data.length);
            delete out.etag;
            out['cache-control'] = out['cache-control'] || 'no-cache';
            res.writeHead(upRes.statusCode, out);
            res.end(data);
        }

        // ---- WebSocket
        async function proxyUpgrade(req, socket, head) {
            const bye = (status, text) => refuseSocket(socket, status, text);
            try {
                if (!req.mffEmbedSession) return bye(401, 'Unauthorized');
                const full = req.url;
                if (!full.startsWith(base)) return bye(404, 'Not Found');
                const after = full.slice(base.length);
                if (after !== '' && !after.startsWith('/') && !after.startsWith('?')) return bye(404, 'Not Found');
                const { path: rest, search } = restOf(after.startsWith('/') ? after : `/${after}`);
                if (rest.startsWith('//') || rest.startsWith('/__mff/')) return bye(404, 'Not Found');
                const t = await targetFor({ user: req.user, req, session: { data: req.mffEmbedSession.data } });
                const extras = await upstreamExtras(req, rest);
                const headers = upstreamHeaders(req, t, rest, extras, { forUpgrade: true });
                const up = t.client.request({ host: t.url.hostname, port: t.url.port || (t.url.protocol === 'https:' ? 443 : 80), method: 'GET', path: `${t.prefix}${rest}${search}`, headers });
                const connectTimer = setTimeout(() => up.destroy(), CONNECT_TIMEOUT_MS);
                socket.on('error', () => up.destroy());
                up.on('upgrade', (upRes, upSocket, upHead) => {
                    clearTimeout(connectTimer);
                    const lines = [`HTTP/1.1 ${upRes.statusCode} ${upRes.statusMessage || 'Switching Protocols'}`];
                    for (let i = 0; i < upRes.rawHeaders.length; i += 2) {
                        if (upRes.rawHeaders[i].toLowerCase() === 'set-cookie') continue;
                        lines.push(`${upRes.rawHeaders[i]}: ${upRes.rawHeaders[i + 1]}`);
                    }
                    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
                    if (upHead && upHead.length) socket.write(upHead);
                    if (head && head.length) upSocket.write(head);
                    upSocket.on('error', () => socket.destroy());
                    upSocket.pipe(socket);
                    socket.pipe(upSocket);
                    socket.on('close', () => upSocket.destroy());
                    upSocket.on('close', () => socket.destroy());
                });
                up.on('response', (upRes) => { clearTimeout(connectTimer); upRes.resume(); bye(upRes.statusCode === 401 || upRes.statusCode === 403 ? upRes.statusCode : 502, 'Refused'); });
                up.on('error', () => { clearTimeout(connectTimer); bye(502, 'Bad Gateway'); });
                up.end();
            } catch (err) {
                bye(err && err.status === 502 ? 502 : 500, 'Error');
            }
        }

        // everything under <path>, after core's sign-in
        if (!root) router.use(path, (req, res) => handle(req, res));

        // ---- root: core's gate, done here for the paths no module owns
        async function signedInRoot(req, { socket = null } = {}) {
            const found = sessionOf(req);
            if (!found) throw new EmbedError(401, 'Authentication required');
            const user = await loadActiveUser(found.session.userId);
            if (!user) throw new EmbedError(401, 'Authentication required');
            if (!(await canAccess(user, moduleId))) throw new EmbedError(404, 'Not found');
            if (page && !(await canAccessPage(user, moduleId, page))) throw new EmbedError(404, 'Not found');
            req.user = { ...user, identifiedBy: moduleId };
            req.mffEmbedSession = found.session;
            return socket;
        }
        if (root) {
            if (!apps || !upgrade || !loadActiveUser || !canAccess || !refuseCrossSite) {
                logger.warn && logger.warn({ module: moduleId }, 'embedded app: root mode needs the apps origin (APPS_ORIGIN and APPS_BACKEND_PORT); it answers nowhere');
            } else {
                apps.setFallback(async (req, res) => {
                    try {
                        if (isUnsafePath(req.url)) throw new EmbedError(400, 'Bad request path');
                        if (refuseCrossSite(req)) throw new EmbedError(403, 'Cross-site request refused');
                        const { path: p } = restOf(req.url);
                        if (p === OPEN && req.method === 'GET') {
                            const ticket = typeof req.query.ticket === 'string' ? req.query.ticket : null;
                            const issued = ticket && tickets.get(ticket);
                            if (ticket) tickets.delete(ticket);
                            if (!issued || issued.expires <= now() || !sessions.has(issued.sid)) throw new EmbedError(401, 'Authentication required');
                            const secure = String(getAppsOrigin() || '').startsWith('https:');
                            res.setHeader('Set-Cookie', `${cookieName}=${issued.sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${minutes * 60}${secure ? '; Secure' : ''}`);
                            res.setHeader('Cache-Control', 'no-store');
                            return res.redirect(303, safeInside(typeof req.query.to === 'string' ? req.query.to : '/'));
                        }
                        await signedInRoot(req);
                        res.setHeader('Referrer-Policy', 'same-origin');
                        return await handle(req, res);
                    } catch (err) {
                        return fail(res, err);
                    }
                });
                if (websocket) {
                    upgrade.setRootHandler(async (req, socket, head) => {
                        try {
                            if (isUnsafePath(req.url)) return refuseSocket(socket, 400, 'Bad Request');
                            if ((refuseCrossSiteSocket || refuseCrossSite)(req)) return refuseSocket(socket, 403, 'Forbidden');
                            await signedInRoot(req);
                            if (req.user.viewAs) return refuseSocket(socket, 403, 'Forbidden');
                            return proxyUpgrade(req, socket, head);
                        } catch (err) {
                            return refuseSocket(socket, err && err.status === 404 ? 404 : 401, 'Unauthorized');
                        }
                    });
                }
            }
        }

        return {
            path, ticketPath, base,
            // ends the sessions of one person (for example when the module changes their password in the program)
            end: (userId) => { for (const [k, s] of sessions) if (s.userId === Number(userId)) sessions.delete(k); },
            // replaces (or, with null, removes) cookies the program holds for one person, in all their open sessions
            setCookies: (userId, set) => {
                for (const s of sessions.values()) {
                    if (s.userId !== Number(userId)) continue;
                    for (const [k, v] of Object.entries(set || {})) { if (v === null) delete s.jar[k]; else s.jar[k] = String(v); }
                }
            },
            _sessions: sessions, _tickets: tickets
        };
    }

    return { create, launcherFor: (moduleId) => launchers.get(moduleId) || null };
}

module.exports = { createEmbeddedAppService, launcherOriginOf, transformHtml, shimSource, rewriteLocation, matchesRoot, parseSetCookie, movedCookie, safeInside, readCookie };
