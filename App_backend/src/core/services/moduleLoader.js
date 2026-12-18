// Auto-discovers and mounts installed modules. A folder under
// App_frontend/src/core/ is a module if and only if it contains
// module.manifest.json at its root.
//
// Modules live under App_frontend/src/core/, not App_backend's own tree, even
// though this file is on the backend side - that's the ONE physical location
// a module's code exists at all. CRA's build only transforms files physically
// inside App_frontend/src (confirmed by testing - a symlink into that
// location doesn't get babel-transformed even though module resolution
// allows it), so a module has to be a real, direct `git clone` there to
// build correctly. Rather than also keep a separate copy under
// App_backend/src/core/ for the backend half, this loader just requires the
// module's backend code straight from that same App_frontend location -
// one copy on disk, referenced from both sides, no duplication.
//
// Installing a module is therefore nothing more than
// `git clone <repo> App_frontend/src/core/<id>` (see
// App_backend/src/core/setup/routes/modulesManagementRoutes.js, which does
// exactly that) - nothing here, or in index.js, ever needs editing per
// module.
const fs = require('fs');
const path = require('path');
const { registerModule } = require('./moduleRegistry');
const { normalizeRequires, normalizeOptionalCalls } = require('./moduleManifestFetcher');
const { getModuleConfig } = require('./moduleConfigService');
const { parentOf, manifestParentLine } = require('./moduleParent');
const { moduleAccessGate, requirePage } = require('./moduleAccessService');
const { setPublicRoutes, setQueryTokenRoutes, setReadRoutes } = require('./moduleRegistry');
const { headOf } = require('./moduleHealth');
const { normalizeIdentifiedRoutes, normalizeAppsRoutes } = require('./moduleIdentify');
const { normalizeServiceRoutes } = require('./serviceTokens');
const { normalizeNucleoTasks, normalizeNucleoQuick } = require('./nucleoService');
const { normalizeNucleoTraining } = require('./nucleoTrainingRules');
const { normalizeNucleoScreens } = require('./screensService');
const restrictions = require('./moduleRestrictions');
const signOutEvents = require('./signOutEvents');
const shutdown = require('./shutdown').getShutdown();
const usernameChange = require('./usernameChange');
const linuxRegister = require('./linuxRegisterService');
const jobAccess = require('./jobAccessService');

// module.manifest.json's optional "pages": [{ key, label, openByDefault? }, ...]. "openByDefault": true
// means a page with no grants yet is usable by everyone with module access (default: false = locked to
// developer/administrator until an admin grants it) - see moduleAccessService.js. Malformed entries
// are dropped (logged), not fatal - a typo in one page shouldn't skip the whole
// module, the same "a broken module must never break core" rule as everywhere else
// in this file. Returns [] for a module that declares no pages at all (the common
// case for most modules, and the whole reason this is optional).
// module.manifest.json's optional "publicRoutes": [{ "method": "GET", "path": "/jobs/:id/report/:ticket/*" }].
// The ONLY way a module route is reachable without a login: core's module gate lets exactly these requests through
// untouched and the module must authenticate them itself (a signed link, a one-time ticket, ...). GET only (HEAD
// follows GET); the path is relative to the module's mountPath, made of literal segments, ":name" segments and an
// optional trailing "*" (or "*name") that matches one or more segments. Anything else is dropped with a warning.
// "queryTokenRoutes" (same shape): routes that still need a login and module access, where the access token may come
// in ?token= instead of the Authorization header, for URLs a browser loads by itself (<img src>, <a href>).
const ROUTE_PATH = /^\/(?:[A-Za-z0-9._~-]+|:[A-Za-z_][A-Za-z0-9_]*)(?:\/(?:[A-Za-z0-9._~-]+|:[A-Za-z_][A-Za-z0-9_]*))*(?:\/\*[A-Za-z_]*)?$|^\/\*[A-Za-z_]*$/;
function normalizeRouteList(list, moduleId, field, allowed = () => true, rule = 'GET only, simple path') {
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    console.warn(`Module '${moduleId}': manifest "${field}" is present but not an array - ignoring it`);
    return [];
  }
  const out = [];
  for (const r of list) {
    const ok = r && String(r.method || 'GET').toUpperCase() === 'GET' && typeof r.path === 'string' && ROUTE_PATH.test(r.path) && !r.path.split('/').includes('..') && allowed(r.path);
    if (!ok) { console.warn(`Module '${moduleId}': dropped an invalid "${field}" entry (${rule}) - ${JSON.stringify(r)}`); continue; }
    out.push({ method: 'GET', path: r.path });
  }
  return out;
}
const normalizePublicRoutes = (list, moduleId) => normalizeRouteList(list, moduleId, 'publicRoutes');
// A token in a URL is easier to leak than one in a header, so each entry must name a route: at least one fixed
// segment. "/*" or "/:id" would open the whole module to URL tokens and is dropped.
const namesARoute = (path) => path.split('/').slice(1).some((s) => s && !s.startsWith(':') && !s.startsWith('*'));
const normalizeQueryTokenRoutes = (list, moduleId) => normalizeRouteList(list, moduleId, 'queryTokenRoutes', namesARoute, 'GET only, simple path with at least one fixed segment');

// "readRoutes": [{ "method": "POST", "path": "/search" }] - routes that change nothing although they are not a GET.
function normalizeReadRoutes(list, moduleId) {
  if (list === undefined) return [];
  const ok = (r) => r && ['POST', 'PUT'].includes(String(r.method).toUpperCase()) && typeof r.path === 'string' && ROUTE_PATH.test(r.path)
    && !r.path.split('/').includes('..') && namesARoute(r.path);
  if (!Array.isArray(list) || !list.every(ok)) {
    console.warn(`Module '${moduleId}': dropped invalid "readRoutes" entries (POST or PUT, simple path with at least one fixed segment)`);
  }
  return (Array.isArray(list) ? list : []).filter(ok).map((r) => ({ method: String(r.method).toUpperCase(), path: r.path }));
}

function normalizePages(pages, moduleId) {
  if (pages === undefined) return [];
  if (!Array.isArray(pages)) {
    console.warn(`Module '${moduleId}': manifest "pages" is present but not an array - ignoring it`);
    return [];
  }
  const out = [];
  const seen = new Set();
  for (const p of pages) {
    if (!p || typeof p.key !== 'string' || !/^[a-z][a-z0-9_]*$/.test(p.key)) {
      console.warn(`Module '${moduleId}': dropped a "pages" entry with a missing/invalid "key" - ${JSON.stringify(p)}`);
      continue;
    }
    if (seen.has(p.key)) {
      console.warn(`Module '${moduleId}': dropped a duplicate "pages" key "${p.key}"`);
      continue;
    }
    seen.add(p.key);
    // "admin": true - a setup page: in a module with "accessLevels" nobody has it until it is granted.
    out.push({ key: p.key, label: typeof p.label === 'string' && p.label ? p.label : p.key, openByDefault: p.openByDefault === true, ...(p.admin === true ? { admin: true } : {}) });
  }
  return out;
}

// The one true location a module's code lives at - see file header comment.
function modulesDir() {
  return path.join(__dirname, '..', '..', '..', '..', 'App_frontend', 'src', 'core');
}

// What each module folder was when this process loaded it: { head: commit or null, error: why it was skipped or null }.
// moduleHealth.js compares it with the folder's current commit ("pulled but not running yet").
const loadState = new Map();
const getLoadState = (id) => loadState.get(id) || null;

// The module folders, in the order they are loaded. `dir` is for tests only: a folder of fixture modules in place of
// App_frontend/src/core.
function moduleFolders(dir) {
  const coreDir = dir || modulesDir();
  if (!fs.existsSync(coreDir)) return []; // App_frontend not present - nothing to load
  return fs.readdirSync(coreDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(coreDir, entry.name, 'module.manifest.json')))
    .map((entry) => ({ name: entry.name, moduleDir: path.join(coreDir, entry.name) }));
}

// loadedIds: moduleId -> folder name, to catch two folders colliding on one id
function loadModule(app, coreApi, entry, loadedIds) {
  const { moduleDir } = entry;
  const manifestPath = path.join(moduleDir, 'module.manifest.json');

  // Errors below are caught per-module, not left to bubble up: a single
  // misconfigured module (bad manifest, id collision, throwing register())
  // must never crash the whole backend - "core never breaks" applies to a
  // broken module the same as a missing one. It's skipped and logged
  // instead of silently mis-registering under the wrong id, which is what
  // used to happen when a module's manifest.json was copied from
  // MFF-Module-template and never customized (id/label/tablePrefix all
  // still said "example") - it loaded "successfully", as a duplicate of
  // the real example module, and never appeared under its own id anywhere.
  const started = Date.now();
  const loadedHead = headOf(moduleDir);
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    if (manifest.id === 'example' && entry.name !== 'example') {
      throw new Error(
        `module.manifest.json still says id "example" - this looks like it was copied from ` +
        `MFF-Module-template and never customized (id/label/tablePrefix/mountPath all need to ` +
        `change to the module's own values)`
      );
    }
    if (manifest.id !== entry.name) {
      throw new Error(
        `module.manifest.json id "${manifest.id}" does not match its folder name "${entry.name}" - ` +
        `a module's id must match the folder it's installed into`
      );
    }
    if (loadedIds.has(manifest.id)) {
      throw new Error(
        `id "${manifest.id}" is already registered by folder "${loadedIds.get(manifest.id)}" - ` +
        `two module folders cannot share the same id`
      );
    }

    // getModuleConfig bound to this exact module's own id, before register()
    // ever runs - a module can only ever see its own MODULE_<ID>_* namespace
    // in App_backend/.env, never another module's or core's own secrets. See
    // moduleConfigService.js for why this exists.
    const register = require(path.join(moduleDir, manifest.backendEntry));
    // `_background` is core's internal service (takes the caller as a parameter): never handed to a module, which
    // only gets the versions bound to its own id below.
    const { _background, _upgrade, _projects, _notify, _pages, _identify, _serviceTokens, _nucleo, _screens, _serverFolders, _apps, _help, _updateSteps, _dailyReport, _secrets, _embedded, ...publicApi } = coreApi;
    // Paths this module may sign in itself (moduleIdentify.js). Read before register(), which registers them.
    const identifiedRoutes = normalizeIdentifiedRoutes(manifest.identifiedRoutes, manifest.id);
    // Those of them flagged "origin": "apps" are served on the apps origin only (appsOrigin.js).
    let appsRoutes = normalizeAppsRoutes(manifest.identifiedRoutes, identifiedRoutes);
    // Without the service that knows them, they could not be kept off the app's own port: the module is not loaded.
    if (appsRoutes.length && !_identify) throw new Error('"origin": "apps" routes need module-signed routes, which are not available');
    if (_identify) _identify.declareApps(manifest.id, appsRoutes);
    // Paths another program calls with a service token (serviceTokens.js); nothing else is accepted on them.
    const serviceRoutes = normalizeServiceRoutes(manifest.serviceRoutes, manifest.id);
    const declaredPages = normalizePages(manifest.pages, manifest.id);
    // The Nucleo tasks this module may start and quick requests it may ask (nucleoService.js). Declared before
    // register(), which may ask about its jobs.
    if (_nucleo) {
      _nucleo.declare(manifest.id, normalizeNucleoTasks(manifest.nucleoTasks, manifest.id),
        normalizeNucleoQuick(manifest.nucleoQuick, manifest.id), normalizeNucleoTraining(manifest.nucleoTraining, manifest.id));
    }
    // The program screens this module shows (screensService.js), and the page of its own that grants them.
    if (_screens) _screens.declare(manifest.id, normalizeNucleoScreens(manifest.nucleoScreens, manifest.id));
    restrictions.setPrivate(manifest.id, manifest.private);   // before the module registers anything
    const { router, moduleId, label } = register({
      ...publicApi,
      getModuleConfig: () => getModuleConfig(manifest.id),
      // Nucleo, the facility's job service: submit / status / latest / list / cancel / quick / training, bound to this module's id.
      ...(_nucleo ? { nucleo: _nucleo.forModule(manifest.id) } : {}),
      // Secrets this module's pages set (a password, a key): set / get / has / delete / keys, encrypted, its own namespace.
      ...(_secrets ? { secrets: _secrets.forModule(manifest.id) } : {}),
      // The server's folders under /home, to pick one: list / check / route(pageKey) - only this module's own pages.
      ...(_serverFolders ? { serverFolders: _serverFolders.forModule(manifest.id, declaredPages.map((p) => p.key)) } : {}),
      // Projects (services/projectsService.js): the module that owns them registers the server provider (bound to its
      // own id; core serves it at /api/projects to every signed-in user), and any module asks "may this user read or
      // write this project?" with coreApi.projects.access(req.user or a user id, projectId).
      ...(_projects ? {
        projects: _projects.publicApiFor(manifest.id),
        registerProjectsProvider: (provider) => _projects.register(manifest.id, provider)
      } : {}),
      // User help (services/helpProvider.js): only the module `help` gives core its staff's articles and takes what
      // readers say about a help page.
      ...(_help && manifest.id === 'help' ? { registerHelpProvider: (provider) => _help.register(manifest.id, provider) } : {}),
      // Work of the module's own once its new code runs, after an Install / Update / Update all that touched it
      // (moduleUpdateSteps.js). The job waits for it and shows what failed.
      ...(_updateSteps ? { registerUpdateStep: (step) => _updateSteps.register(manifest.id, step) } : {}),
      // This module's part of the daily report (dailyReportParts.js).
      ...(_dailyReport ? {
        registerDailyReport: (build, options) => _dailyReport.register(manifest.id, build, options),
        registerJobStates: (read) => _dailyReport.registerJobStates(manifest.id, read)
      } : {}),
      // Tell people something happened (e-mail + core_notifications), recorded as coming from this module.
      // notifyCc: true says notify() takes `cc` (one e-mail for everyone); an older core would ignore it and send separate mails.
      // notifyExtraTo: true says it takes `extraTo` (plain e-mail addresses of people with no account, into To of that one e-mail).
      ...(_notify ? { notify: (userIdOrIds, message) => _notify.notify(manifest.id, userIdOrIds, message || {}), notifyCc: true, notifyExtraTo: true } : {}),
      // May this user use one of THIS module's declared pages? The non-middleware form of requirePage.
      ...(_pages ? {
        hasPage: (userOrId, pageKey, options) => _pages.hasPage(manifest.id, userOrId, pageKey, options),
        // 'none' | 'read' | 'write' on one of this module's pages
        pageLevel: (userOrId, pageKey) => _pages.pageLevel(manifest.id, userOrId, pageKey),
        listPageUsers: (pageKey, options) => _pages.listPageUsers(manifest.id, pageKey, options)
      } : {}),
      // Bound to this module's own id: core, not the module, says who is calling, so only a module that lists the
      // target in its manifest "requires" or "optionalCalls" can act on behalf of its user there (see moduleDelegation.js).
      callModule: (token, targetId, method, callPath, opts = {}) => coreApi.callModule(token, targetId, method, callPath, { ...opts, caller: manifest.id }),
      // Background identity (no live request): bound to this module's own id, so a module can only ever act as
      // itself. Refused unless its manifest says "actsAsUsers": true - see moduleBackground.js.
      callModuleAsUser: (userId, targetId, method, callPath, opts = {}) => _background.callModuleAsUser(manifest.id, userId, targetId, method, callPath, opts),
      getUserWorkspacePathForUserId: (userId) => _background.getUserWorkspacePathForUserId(manifest.id, userId),
      // Bound to this module's own id, same reasoning as getModuleConfig above -
      // a module calls coreApi.requirePage('run'), never requirePage(moduleId, 'run'),
      // so it structurally cannot gate a page in a module that isn't itself.
      // Looking needs read on the page, changing needs write ({ level } says otherwise for one route).
      requirePage: (pageKey, options) => requirePage(manifest.id, pageKey, options),
      pageLevels: true,
      // Narrow who may use this module, or one of its declared pages ({ page }), to the users its own rule accepts:
      // DEPRECATED (access is set on core's Access page only): developer/administrator are never asked (except by a private module), fails closed. Bound to this module's id (moduleRestrictions.js).
      registerAccessRestriction: (allows, options) => restrictions.register(manifest.id, declaredPages.map((p) => p.key), allows, options),
      // Be told when a user's sign-in ends ({ userId, reason }), to end what this module keeps for them
      // (signOutEvents.js). Core never waits for the handler.
      onUserSignOut: (handler) => signOutEvents.register(manifest.id, handler),
      // The backend is about to stop (restart after an update, systemctl). handler({ reason }) may return a promise;
      // 3 s in all, then every process the module started is ended (shutdown.js). Start nothing again after this.
      onShutdown: (handler) => shutdown.register(manifest.id, handler),
      isShuttingDown: () => shutdown.isShuttingDown(),
      // Only for a module that keeps a user NAME somewhere (user ids never change): follow a rename, or refuse it
      // (usernameChange.js). handler({ userId, from, to, dryRun }).
      onUsernameChange: (handler) => usernameChange.register(manifest.id, handler),
      registerLinuxAccountsProvider: (provider) => linuxRegister.registerProvider(manifest.id, provider),
      // The job system column of Users & Groups -> Resources, and its compute nodes (see jobAccessService).
      registerResourceProvider: (provider) => jobAccess.registerProvider(manifest.id, provider),
      computeNodeState: (name) => jobAccess.nodeState(name),
      drainComputeNode: (name, why) => jobAccess.drainNode(manifest.id, name, why),
      resumeComputeNode: (name) => jobAccess.resumeNode(manifest.id, name),
      // WebSocket upgrades on this module's own mount path (services/moduleUpgrade.js). Core authenticates and checks
      // module (and optional page) access before the handler gets the socket. Only for a module whose manifest says
      // "websocket": true; bound to this module's id so it can only register under its own mount path.
      registerUpgradeHandler: (handlerPath, handler, options) => {
        if (!_upgrade) throw new Error('WebSocket upgrades are not available');
        _upgrade.register(manifest.id, manifest.websocket === true, handlerPath, handler, options);
      },
      // The module's own sign-in for a path whose client cannot send core's access token (a proxied application's own
      // pages and API calls). Core refuses cross-site requests, loads the user identify() names and checks module
      // access on every request. Only for a path listed in the manifest's "identifiedRoutes"; bound to this module.
      registerIdentifiedRoute: (routePath, options) => {
        if (!_identify) throw new Error('Module-signed routes are not available');
        _identify.register(manifest.id, identifiedRoutes, routePath, options);
      },
      // A program of its own shown inside MFF through core's one proxy (services/embeddedApp.js): the one-use ticket, the
      // cookie, the proxy for HTTP and WebSocket, hooks to sign the person in to the program. Served on MFF's own address
      // under <API_BASE_PATH><mount path><options.path, default "/app">; the manifest needs no "identifiedRoutes" or
      // "websocket" entry for it (an "origin": "apps" flag on that path is ignored). Bound to this module.
      createEmbeddedApp: (options) => {
        if (!_embedded || !_identify) throw new Error('Embedded apps are not available');
        const embeddedPath = String((options && options.path) || '/app').replace(/\/+$/, '') || '/app';
        if (!identifiedRoutes.includes(embeddedPath)) identifiedRoutes.push(embeddedPath);
        _identify.useOwnOrigin(manifest.id, embeddedPath);
        return _embedded.create(manifest.id, {
          mountPath: manifest.mountPath,
          registerIdentifiedRoute: (routePath, o) => _identify.register(manifest.id, identifiedRoutes, routePath, o),
          registerUpgradeHandler: (handlerPath, handler, o) => {
            if (!_upgrade) throw new Error('WebSocket upgrades are not available');
            _upgrade.register(manifest.id, true, handlerPath, handler, o);
          },
          onUserSignOut: (handler) => signOutEvents.register(manifest.id, handler)
        }, options);
      },
      // Service tokens: the manifest's "serviceRoutes" is all a module needs to receive another program's calls
      // (req.service = { name, tokenId }, no req.user). findServiceUser names an account such a call mentions, only if
      // it may sign in and use this module ({ moduleAccess: false } drops the second). Bound to this module's id and to
      // a request core itself accepted.
      ...(_serviceTokens ? {
        serviceTokens: true,
        findServiceUser: (req, who, options) => _serviceTokens.findUser(manifest.id, req, who, options)
      } : {})
    });

    if (moduleId !== manifest.id) {
      throw new Error(
        `register() returned moduleId "${moduleId}", but module.manifest.json says "${manifest.id}"`
      );
    }

    const version = manifest.version || '0.0.0';
    // Throws the same way the checks above do (caught by the catch block
    // below) if "requires" is present but not an array - a single bad
    // module still can't take down the whole backend or the others.
    const requires = normalizeRequires(manifest.requires, { selfId: moduleId });
    const optionalCalls = normalizeOptionalCalls(manifest.optionalCalls, { selfId: moduleId, requires, pageKeys: declaredPages.map((p) => p.key) });
    const parent = parentOf(moduleId);   // core's own list decides; the manifest's "parent" line decides nothing
    if (manifestParentLine(manifest) !== null) {
      console.warn(`Module '${moduleId}': its manifest has a "parent" line; core ignores it (where a module sits is set in core: services/moduleParent.js).`);
    }
    // Admin-set MODULE_<ID>_DASHBOARD_POSITION (App_backend/.env, same
    // mechanism as any other module config value) overrides wherever the
    // module's own registerDashboardTab({position}) call defaults to - read
    // once here, at startup, same as everything else config-driven. Not a
    // module-declared key in module.manifest.json's `config` array (that's
    // for a module's own needs, not an admin's UI-layout preference) - core
    // defines and reads this one itself.
    const rawPosition = (getModuleConfig(moduleId).DASHBOARD_POSITION || '').trim();
    // Number('') is 0, not NaN - an unset/blank value must not silently become
    // "position 0" (highest priority), so blank is checked explicitly rather
    // than relying on Number.isNaN alone.
    const dashboardPosition = rawPosition !== '' && !Number.isNaN(Number(rawPosition))
      ? Number(rawPosition)
      : null;
    registerModule({ id: moduleId, label, version, requires, optionalCalls, mountPath: manifest.mountPath, dashboardPosition, declaredPages, actsAsUsers: manifest.actsAsUsers === true, parent, accessLevels: manifest.accessLevels === true });
    setPublicRoutes(moduleId, normalizePublicRoutes(manifest.publicRoutes, moduleId));
    setQueryTokenRoutes(moduleId, normalizeQueryTokenRoutes(manifest.queryTokenRoutes, moduleId));
    setReadRoutes(moduleId, normalizeReadRoutes(manifest.readRoutes, moduleId));
    // Per-user/group access (setup_module_access, managed on Setup -> Preferences -> Modules):
    // the gate requires a login and answers 404 to anyone not granted the module (a module with
    // no grants is developer/administrator only). A module needs no code for this.
    const userGate = moduleAccessGate(moduleId, coreApi.authenticateToken, coreApi.authenticateTokenFromHeaderOrQuery, coreApi._identify ? coreApi._identify.signInFor : null);
    // A service path comes first: it is answered by the service token alone, never by publicRoutes or a user.
    if (coreApi._serviceTokens) coreApi._serviceTokens.declare(moduleId, manifest.mountPath, serviceRoutes);
    const prefix = `${coreApi.apiBasePath}${manifest.mountPath}`;
    // First of all on the app's own port: an apps path does not exist here, whatever else lists it (a public route, a
    // service route, core's own token).
    const notHere = (req, res, next) => (coreApi._identify && coreApi._identify.isAppsOnly(moduleId, req.path)
      ? res.status(404).json({ error: 'Not found' })
      : next());
    app.use(
      prefix,
      notHere,
      coreApi._serviceTokens ? coreApi._serviceTokens.gate(moduleId, userGate) : userGate,
      router
    );
    appsRoutes = _identify ? _identify.appsPaths(moduleId) : [];     // what is still apps-only after register() (an embedded app is not)
    if (appsRoutes.length) {
      if (_apps) {
        _apps.mount(
          prefix,
          (req) => coreApi._identify.allowsOnApps(moduleId, req.path),
          moduleAccessGate(moduleId, coreApi.authenticateToken, null, coreApi._identify.signInFor, { ownSignInOnly: true }),
          router
        );
      } else {
        console.warn(`Module '${moduleId}': ${appsRoutes.join(', ')} listed with "origin": "apps", but APPS_ORIGIN / APPS_BACKEND_PORT are not set in App_backend/.env - these paths answer 404`);
      }
    }
    const unregistered = identifiedRoutes.filter((p) => !(coreApi._identify && coreApi._identify.registeredPaths(moduleId).includes(p)));
    if (unregistered.length) console.warn(`Module '${moduleId}': "identifiedRoutes" ${unregistered.join(', ')} listed but never registered with registerIdentifiedRoute() - they need core's own sign-in`);
    loadedIds.set(moduleId, entry.name);
    loadState.set(entry.name, { head: loadedHead, error: null });
    console.log(`Loaded module '${moduleId}' v${version} -> ${coreApi.apiBasePath}${manifest.mountPath} (${Date.now() - started} ms)`);
  } catch (err) {
    if (coreApi._upgrade && typeof coreApi._upgrade.unregisterModule === 'function') coreApi._upgrade.unregisterModule(entry.name);   // a skipped module keeps no socket handler
    if (coreApi._identify) coreApi._identify.unregisterModule(entry.name);   // ... and no sign-in of its own
    if (coreApi._serviceTokens) coreApi._serviceTokens.unregisterModule(entry.name);   // ... and no service routes
    if (coreApi._nucleo) coreApi._nucleo.unregisterModule(entry.name);   // ... and may start nothing on Nucleo
    if (coreApi._screens) coreApi._screens.unregisterModule(entry.name);   // ... and shows no program screens
    restrictions.unregisterModule(entry.name);   // (it is not listed or mounted at all)
    signOutEvents.unregisterModule(entry.name);
    shutdown.unregisterModule(entry.name);
    usernameChange.unregisterModule(entry.name);
    if (coreApi._projects) coreApi._projects.unregisterModule(entry.name);   // ... and no projects provider
    if (coreApi._help) coreApi._help.unregisterModule(entry.name);           // ... and no help provider
    if (coreApi._updateSteps) coreApi._updateSteps.unregisterModule(entry.name);   // ... and no update step
    if (coreApi._dailyReport) coreApi._dailyReport.unregisterModule(entry.name);   // ... and no part in the daily report
    loadState.set(entry.name, { head: loadedHead, error: String(err.message || err).split('\n')[0].slice(0, 300) });
    console.error(`Skipped module at App_frontend/src/core/${entry.name}: ${err.message}`);
  }
}

// All of them at once, holding the process until the last is loaded (tests, and anything that require()s the app).
function loadModules(app, coreApi, { dir } = {}) {
  const loadedIds = new Map();
  for (const entry of moduleFolders(dir)) loadModule(app, coreApi, entry, loadedIds);
}

// The same, one at a time with a breath between two, for a server that is already listening: requests are answered
// and database connections are made meanwhile. (Loading them all in one go kept a module's new database pool from
// connecting until its time ran out: "Error during pool initialization".)
async function loadModulesSteadily(app, coreApi, { dir, onProgress = () => {}, shouldStop = () => false, pauseMs = 10 } = {}) {
  const loadedIds = new Map();
  const folders = moduleFolders(dir);
  for (let i = 0; i < folders.length; i += 1) {
    if (shouldStop()) return false;
    onProgress({ done: i, total: folders.length, name: folders[i].name });
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    if (shouldStop()) return false;
    loadModule(app, coreApi, folders[i], loadedIds);
  }
  onProgress({ done: folders.length, total: folders.length, name: null });
  return true;
}

// Re-reads one module's module.manifest.json "pages" list straight from disk, instead of
// relying on the declaredPages snapshot registerModule() captured once at backend startup.
// loadModules() above only ever runs at boot, so a module's own page declaration (e.g.
// adding one to restrict a new tab) silently didn't take effect until the whole backend was
// restarted - a real, easy-to-miss gap, since nothing about a manifest-only change looks
// like it should need one. GET /api/modules (index.js) calls this per module per request
// instead of reading m.declaredPages directly, so a manifest.json edit is live on the very
// next request. Cheap (one small JSON file) and fails safe: any read/parse error (file
// mid-write, deleted, malformed) falls back to the startup snapshot rather than breaking
// the whole endpoint over one module's bad manifest - the same "a broken module can't break
// core" rule this file already applies everywhere else.
function getDeclaredPagesLive(moduleId, fallback) {
  try {
    const manifestPath = path.join(modulesDir(), moduleId, 'module.manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return normalizePages(manifest.pages, moduleId);
  } catch (_) {
    return Array.isArray(fallback) ? fallback : [];
  }
}

module.exports = { loadModules, loadModulesSteadily, moduleFolders, getLoadState, modulesDir, getDeclaredPagesLive, normalizePages, normalizeReadRoutes, normalizePublicRoutes, normalizeQueryTokenRoutes };
