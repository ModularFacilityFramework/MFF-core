// WebSocket upgrades for modules (coreApi.registerUpgradeHandler).
//
// Express routers never see an HTTP "Upgrade" request, so a module cannot proxy or serve a WebSocket by itself, and
// could not authenticate one either. Core owns the single `server.on('upgrade')` listener and does, for every
// upgrade, exactly what the module gate does for a normal request, BEFORE the socket reaches the module:
//   1. the URL must be under a module's mount path and that module must have registered a handler for that sub-path
//      (and declared "websocket": true in module.manifest.json) - anything else is refused with 404 and the socket closed
//      (400 for a path with a "." or ".." segment in any form, see moduleIdentify.js);
//   2. the caller must be logged in. A browser cannot set an Authorization header on a WebSocket, so the access token
//      is read from `Authorization: Bearer ...` or from the `?token=` query parameter (same as file downloads). The
//      token is removed from req.url / req.query before the module sees it, so it is never forwarded or logged;
//   3. the user must have access to the module (same rule as moduleAccessGate: grants, developer/administrator),
//      and, when the handler was registered with { page }, to that page (same rule as coreApi.requirePage);
//   4. a "view as" identity is refused (a WebSocket can change things; viewing is read-only).
// Only then is handler(req, socket, head) called with req.user, req.query and req.upgradePath set.
// Option { identify: async (req) => userId | null } replaces step 2 for a handler whose client cannot send the app
// token: the module proves who it is with its own credential, core loads that user and still runs 3 and 4. Because that
// credential is usually a cookie, an upgrade from another site's page is refused before identify() is asked
// (crossSite.js), and the account must still be one that can sign in.
// The apps origin (appsOrigin.js) has its own port, attached with attachApps(): there only a handler with { identify }
// on an "origin": "apps" path exists, under that port's cross-site rule. On the app's own port those paths are 404.
const { parse } = require('url');
const { isUnsafePath } = require('./moduleIdentify');

const MODULE_ID = /^[a-z][a-z0-9_-]*$/;

function normalizeHandlerPath(p) {
  const raw = p === undefined || p === null || p === '' ? '/' : String(p);
  if (!raw.startsWith('/') || raw.includes('?') || raw.includes('#') || raw.split('/').includes('..')) {
    throw new Error(`registerUpgradeHandler: path must start with "/" and be a plain path (got "${raw}")`);
  }
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
}

function refuse(socket, status, text) {
  try {
    if (socket.writable) socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch (_) { /* socket already gone */ }
  try { socket.destroy(); } catch (_) { /* ignore */ }
}

// Removes `token` from a request URL; returns { url, query, token }.
function splitToken(rawUrl) {
  const parsed = parse(rawUrl || '/', true);
  const { token, ...query } = parsed.query || {};
  const search = Object.keys(query).length
    ? '?' + Object.entries(query).flatMap(([k, v]) => [].concat(v).map((x) => `${encodeURIComponent(k)}=${encodeURIComponent(x)}`)).join('&')
    : '';
  return { pathname: parsed.pathname || '/', url: (parsed.pathname || '/') + search, query, token: Array.isArray(token) ? token[0] : token };
}

function createModuleUpgradeService({ apiBasePath, getModules, loadUser, loadUserById, canAccess, canAccessPage, refuseCrossSite = null, isAppsOnly = () => false, apps = null, logger = console }) {
  const handlers = new Map(); // moduleId -> [{ path, handler, page }]
  let rootHandler = null;     // the program that owns the root of the apps origin (embeddedApp.js): it checks everything itself

  // Called through moduleLoader.js, bound to the calling module's id. `allowed` is the manifest flag.
  function register(moduleId, allowed, path, handler, options = {}) {
    if (!MODULE_ID.test(String(moduleId))) throw new Error('registerUpgradeHandler: unknown module');
    if (!allowed) {
      throw new Error(`Module '${moduleId}' called registerUpgradeHandler but its module.manifest.json does not declare "websocket": true`);
    }
    if (typeof handler !== 'function') throw new Error('registerUpgradeHandler: handler must be a function (req, socket, head)');
    const normalized = normalizeHandlerPath(path);
    const list = handlers.get(moduleId) || [];
    if (list.some((h) => h.path === normalized)) throw new Error(`Module '${moduleId}' already registered an upgrade handler for "${normalized}"`);
    const page = options && typeof options.page === 'string' && options.page ? options.page : null;
    if (options && options.identify !== undefined && typeof options.identify !== 'function') throw new Error('registerUpgradeHandler: options.identify must be a function (req) => userId');
    const identify = options && typeof options.identify === 'function' ? options.identify : null;
    list.push({ path: normalized, handler, page, identify });
    handlers.set(moduleId, list);
  }

  function unregisterModule(moduleId) { handlers.delete(moduleId); }

  // The module whose mount path is the longest prefix of the pathname, and the handler for what follows it.
  function resolve(pathname) {
    let best = null;
    for (const m of getModules()) {
      if (!m.mountPath) continue;
      const prefix = `${apiBasePath}${m.mountPath}`;
      if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
        if (!best || prefix.length > best.prefix.length) best = { module: m, prefix };
      }
    }
    if (!best) return null;
    const rest = pathname.slice(best.prefix.length) || '/';
    const list = handlers.get(best.module.id) || [];
    // Longest registered path that equals the rest or is a parent segment of it.
    const match = list
      .filter((h) => h.path === '/' || rest === h.path || rest.startsWith(`${h.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0];
    return match ? { moduleId: best.module.id, rest, entry: match } : null;
  }

  async function handleUpgrade(req, socket, head, { onApps = false } = {}) {
    socket.on('error', () => { /* a client that vanishes mid-handshake must never crash the process */ });
    try {
      if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return refuse(socket, 400, 'Bad Request');
      const { pathname, url, query, token } = splitToken(req.url);
      const target = resolve(pathname);
      if (!target && onApps && rootHandler) return rootHandler(req, socket, head);
      if (!target) return refuse(socket, 404, 'Not Found');   // no module / no handler registered: nothing to talk to
      const here = onApps
        ? !!apps && !!target.entry.identify && apps.allows(target.moduleId, target.rest)
        : !isAppsOnly(target.moduleId, target.rest);
      if (!here) return refuse(socket, 404, 'Not Found');
      if (isUnsafePath(req.url)) return refuse(socket, 400, 'Bad Request');   // as received: before parse() rewrites it

      let user;
      if (target.entry.identify) {
        // The module vouches for WHO this is with its own credential (a one-time ticket, a signed cookie, ...), for
        // callers that cannot send the app access token - e.g. a third-party client that owns the `token` parameter.
        // The URL is left exactly as received. Core still loads the real identity itself and runs the module/page
        // access checks below, so a revoked user is refused at every (re)connect whatever the module's credential says.
        const rule = onApps ? apps.refuseCrossSite : refuseCrossSite;
        const crossSite = rule ? rule(req) : null;
        if (crossSite) {
          if (logger.warn) logger.warn({ module: target.moduleId, reason: crossSite, origin: req.headers.origin }, onApps
            ? 'cross-site WebSocket refused on the apps origin (only its own pages)'
            : 'cross-site WebSocket refused (this app\'s own address belongs in FRONTEND_URL or CORS_ORIGINS)');
          return refuse(socket, 403, 'Forbidden');
        }
        let who = null;
        try { who = await target.entry.identify(req); } catch (_) { who = null; }
        if (who && typeof who === 'object') who = who.userId;
        if (who === null || who === undefined || who === '' || !loadUserById) return refuse(socket, 401, 'Unauthorized');
        try { user = await loadUserById(who); } catch (_) { user = null; }
        if (!user) return refuse(socket, 401, 'Unauthorized');
        req.originalUrl = req.url;
        req.query = parse(req.url, true).query;
      } else {
        const authHeader = req.headers.authorization;
        const bearer = authHeader && authHeader.split(' ')[1];
        const accessToken = bearer || token;
        if (!accessToken) return refuse(socket, 401, 'Unauthorized');
        // loadUser checks a background token against req.originalUrl / req.url
        req.originalUrl = req.url;
        try { user = await loadUser(accessToken, req); } catch (_) { return refuse(socket, 401, 'Unauthorized'); }
        req.url = url;                 // without the token
        req.query = query;
      }
      if (socket.destroyed) return;
      if (user.viewAs) return refuse(socket, 403, 'Forbidden');

      if (!(await canAccess(user, target.moduleId))) return refuse(socket, 404, 'Not Found');   // same as the HTTP gate
      if (target.entry.page && !(await canAccessPage(user, target.moduleId, target.entry.page))) return refuse(socket, 404, 'Not Found');
      if (socket.destroyed) return;

      req.user = user;
      req.moduleId = target.moduleId;
      req.upgradePath = target.rest;
      target.entry.handler(req, socket, head);
    } catch (err) {
      logger.error({ err: err && err.message }, 'WebSocket upgrade failed');
      refuse(socket, 500, 'Internal Server Error');
    }
  }

  // Attach to the http.Server returned by app.listen(), and to the apps port's server.
  function attach(server) { server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head)); }
  function attachApps(server) { server.on('upgrade', (req, socket, head) => handleUpgrade(req, socket, head, { onApps: true })); }

  function setRootHandler(handler) {
    if (rootHandler) throw new Error('Another program already owns the root of the apps origin');
    rootHandler = handler;
  }

  return { register, unregisterModule, handleUpgrade, attach, attachApps, resolve, setRootHandler };
}

module.exports = { createModuleUpgradeService, normalizeHandlerPath, splitToken };
