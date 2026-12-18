// A module's OWN sign-in for routes whose client cannot send core's access token (coreApi.registerIdentifiedRoute):
// an application shown in a window or iframe through a module's proxy, which loads its own files and calls its own API.
// Opt-in twice: the module lists the path in module.manifest.json "identifiedRoutes" AND registers identify() for it.
// On such a path (and everything under it, every method) this sign-in is the ONLY one - an Authorization header belongs
// to the application behind the proxy and core ignores it. For every request core:
//   1. refuses a request that this app's own pages did not make (crossSite.js - the sign-in is usually a cookie);
//   2. asks identify(req, { params }) which user it is;
//   3. loads that user and refuses an account that can no longer sign in;
// and then the module gate (moduleAccessService.js) runs the same module access check as for any other request.
// A path listed as { "path": ..., "origin": "apps" } exists on the apps origin ONLY (services/appsOrigin.js, which also
// gives that port its own cross-site rule): on the app's own port it is 404, whether or not an apps origin is set up.
const { crossSiteRefusal } = require('./crossSite');
const { appsCrossSiteRefusal } = require('./appsOrigin');

// "/proxy", "/sessions/:id/proxy": fixed segments and ":name" segments. Everything under the path is covered, so no "*".
const ROUTE = /^(?:\/(?:[A-Za-z0-9._~-]+|:[A-Za-z_][A-Za-z0-9_]*))+$/;
const IDENTIFY_TIMEOUT_MS = 10 * 1000;

const trimSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
const isPlainRoute = (p) => typeof p === 'string' && ROUTE.test(p)
    && !p.split('/').some((s) => s === '.' || s === '..')
    && p.split('/').slice(1).some((s) => !s.startsWith(':'));          // never "the whole module"

// module.manifest.json "identifiedRoutes": [{ "path": "/proxy" }] -> ["/proxy"]. Anything else is dropped (logged).
function normalizeIdentifiedRoutes(list, moduleId) {
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
        console.warn(`Module '${moduleId}': manifest "identifiedRoutes" is present but not an array - ignoring it`);
        return [];
    }
    const out = [];
    for (const entry of list) {
        const path = entry && typeof entry.path === 'string' ? trimSlash(entry.path) : null;
        // An unknown "origin" drops the whole entry: a misspelt "apps" must never leave the path on the app's own origin.
        if (!path || entry.method !== undefined || (entry.origin !== undefined && entry.origin !== 'apps') || !isPlainRoute(path)) {
            console.warn(`Module '${moduleId}': dropped an invalid "identifiedRoutes" entry ({ "path" } and optionally "origin": "apps", all methods and sub-paths, at least one fixed segment, no "*") - ${JSON.stringify(entry)}`);
            continue;
        }
        if (!out.includes(path)) out.push(path);
    }
    return out;
}

// The accepted paths (`declared`) that any manifest entry flags "origin": "apps". Listed twice, the flag wins.
function normalizeAppsRoutes(list, declared) {
    if (!Array.isArray(list)) return [];
    const flagged = new Set(list.filter((e) => e && e.origin === 'apps' && typeof e.path === 'string').map((e) => trimSlash(e.path)));
    return declared.filter((p) => flagged.has(p));
}

function compile(path) {
    const names = [];
    const source = path.split('/').slice(1).map((segment) => {
        if (segment.startsWith(':')) { names.push(segment.slice(1)); return '([^/]+)'; }
        return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('/');
    return { names, pattern: new RegExp(`^/${source}(?=/|$)`) };       // case-sensitive: any other spelling needs core's token
}

// Each segment decoded where it can be, for the question "could this be read as an apps path?".
const decodedPath = (path) => String(path).split('/').map((s) => { try { return decodeURIComponent(s); } catch (_) { return s; } }).join('/');

// A browser never sends "." or ".." segments (it resolves them first). Refused here, encoded or not, so that a request
// let in for one listed path can never be turned into another path further in (a router, or the proxied server).
// Some servers (Tomcat) drop ";parameters" before reading a segment, so "..;x" is ".." to them; a NUL can cut it short.
function hasDotSegment(path) {
    return String(path).split('/').some((segment) => {
        let decoded;
        try { decoded = decodeURIComponent(segment); } catch (_) { return true; }
        return decoded.includes('\0') || decoded.split(/[\\/]/).some((part) => {
            const name = part.split(';')[0];
            return name === '.' || name === '..';
        });
    });
}

// The same question about a request, asked of req.url: that is what a proxy forwards. A raw "#" is never part of a
// real request, and req.path stops at it while req.url still carries whatever follows.
function isUnsafePath(url) {
    const path = String(url).split('?')[0];
    return path.includes('#') || hasDotSegment(path);
}

function createModuleIdentifyService({ loadActiveUser, trusted = new Set(), appsOrigin = null, logger = console, timeoutMs = IDENTIFY_TIMEOUT_MS }) {
    const routes = new Map();     // moduleId -> [{ path, names, pattern, identify, page }], most specific first
    const apps = new Map();       // moduleId -> [{ path, broad }], the manifest's "origin": "apps" paths

    // Called by moduleLoader.js before the module's register(): the manifest alone decides, registered or not.
    function declareApps(moduleId, paths) {
        apps.set(moduleId, (paths || []).map((path) => ({ path, broad: new RegExp(compile(path).pattern.source, 'i') })));
    }

    // Must the app's own port answer 404 for this path (relative to the module's mount)? Read more widely than the
    // sign-in itself matches - any letter case, encoded or not - because a module's router or proxy may read it so.
    function isAppsOnly(moduleId, path) {
        const list = apps.get(moduleId) || [];
        if (!list.length) return false;
        const decoded = decodedPath(path);
        return list.some((a) => a.broad.test(path) || a.broad.test(decoded));
    }

    const entryFor = (moduleId, path) => {
        for (const entry of routes.get(moduleId) || []) {
            const match = entry.pattern.exec(path);
            if (match) return { entry, match, apps: (apps.get(moduleId) || []).some((a) => a.path === entry.path) };
        }
        return null;
    };

    // May the apps port serve this path? Only when the most specific registered sign-in for it, matched exactly, is
    // one the manifest flags "origin": "apps".
    const allowsOnApps = (moduleId, path) => !!(entryFor(moduleId, path) || {}).apps;

    // Called through moduleLoader.js, bound to the calling module's id; `declared` is that module's manifest list.
    function register(moduleId, declared, path, options = {}) {
        const normalized = typeof path === 'string' ? trimSlash(path) : '';
        if (!(declared || []).includes(normalized)) {
            throw new Error(`Module '${moduleId}' called registerIdentifiedRoute("${path}") but its module.manifest.json does not list that path in "identifiedRoutes"`);
        }
        if (!options || typeof options.identify !== 'function') throw new Error('registerIdentifiedRoute: options.identify must be a function (req, { params }) => userId or null');
        const list = routes.get(moduleId) || [];
        if (list.some((r) => r.path === normalized)) throw new Error(`Module '${moduleId}' already registered an identified route for "${normalized}"`);
        const page = typeof options.page === 'string' && options.page ? options.page : null;
        list.push({ path: normalized, ...compile(normalized), identify: options.identify, page });
        list.sort((a, b) => b.path.split('/').length - a.path.split('/').length);
        routes.set(moduleId, list);
    }

    // An embedded program (embeddedApp.js) is served on MFF's own address, whatever the manifest says about "origin":
    // its path stops being an apps-only path. Called before the module's routes are mounted.
    function useOwnOrigin(moduleId, path) {
        const list = apps.get(moduleId);
        if (list) apps.set(moduleId, list.filter((a) => a.path !== path));
    }
    const appsPaths = (moduleId) => (apps.get(moduleId) || []).map((a) => a.path);

    function unregisterModule(moduleId) { routes.delete(moduleId); apps.delete(moduleId); }
    const registeredPaths = (moduleId) => (routes.get(moduleId) || []).map((r) => r.path);

    async function askModule(entry, req, params) {
        let timer;
        try {
            return await Promise.race([
                Promise.resolve().then(() => entry.identify(req, { params })),
                new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('identify() did not answer'), { timedOut: true })), timeoutMs); })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    function middleware(moduleId, entry, match) {
        return async (req, res, next) => {
            const refuse = (status, error) => res.status(status).json({ error });
            if (isUnsafePath(req.url)) return refuse(400, 'Bad request path');
            // Before identify(): a refused request must not use up a one-time ticket or do anything else.
            const onApps = req.mffListener === 'apps';     // set by the apps port's own app, never from a header
            const crossSite = onApps
                ? (appsOrigin ? appsCrossSiteRefusal(req, appsOrigin) : 'there is no apps origin')
                : crossSiteRefusal(req, trusted);
            if (crossSite) {
                logger.warn({ module: moduleId, route: entry.path, method: req.method, reason: crossSite, origin: req.headers.origin }, onApps
                    ? 'cross-site request refused on the apps origin (only its own pages, and the app opening it in a window or frame)'
                    : 'cross-site request to a module-signed route refused (this app\'s own address belongs in FRONTEND_URL or CORS_ORIGINS)');
                return refuse(403, 'Cross-site request refused');
            }
            let who;
            try {
                const params = Object.fromEntries(entry.names.map((name, i) => [name, decodeURIComponent(match[i + 1])]));
                who = await askModule(entry, req, params);
            } catch (err) {
                logger.warn({ module: moduleId, route: entry.path, error: String(err && err.message).slice(0, 200) }, 'identify() failed');
                return err && err.timedOut ? refuse(503, 'Your sign-in could not be checked. Try again shortly.') : refuse(401, 'Authentication required');
            }
            if (who && typeof who === 'object') who = who.userId;
            if (who === null || who === undefined || who === '' || who === false) return refuse(401, 'Authentication required');
            let user;
            try {
                user = await loadActiveUser(who);
            } catch (err) {
                logger.warn({ module: moduleId, error: err && err.message }, 'could not load the user named by identify()');
                return refuse(503, 'Your sign-in could not be checked. Try again shortly.');
            }
            if (!user) return refuse(401, 'Authentication required');
            req.user = { ...user, identifiedBy: moduleId };
            // helmet's "no-referrer" would make the browser send "Origin: null" on the application's own form posts and
            // same-origin requests, which the check above must refuse where Sec-Fetch-Site is not sent (plain HTTP).
            res.setHeader('Referrer-Policy', 'same-origin');
            return next();
        };
    }

    // For the module gate: this request's own sign-in, or null when the path is not one the module signs in itself.
    function signInFor(moduleId, req) {
        const found = entryFor(moduleId, req.path);
        return found ? { page: found.entry.page, authenticate: middleware(moduleId, found.entry, found.match) } : null;
    }

    return { register, unregisterModule, registeredPaths, signInFor, declareApps, useOwnOrigin, appsPaths, isAppsOnly, allowsOnApps };
}

module.exports = { createModuleIdentifyService, normalizeIdentifiedRoutes, normalizeAppsRoutes, hasDotSegment, isUnsafePath };
