// In-memory registry of active modules, exposed at GET /api/modules.
//
// A module registers itself once, when its own entry file is require()'d from
// core/index.js (the same place a module's routes get mounted) — core never
// imports a specific module by name. If nothing calls registerModule(), the
// registry stays empty and /api/modules returns [].
const modules = new Map();

function registerModule({ id, label, version, requires, optionalCalls, mountPath, dashboardPosition, declaredPages, actsAsUsers, parent, accessLevels }) {
  if (!id || typeof id !== 'string') {
    throw new Error('registerModule requires a string "id"');
  }
  modules.set(id, {
    id,
    label: label || id,
    version: version || '0.0.0',
    requires: requires || [],
    // manifest "optionalCalls": [{ module, page }] - may be called on a user's behalf, need not be installed
    optionalCalls: optionalCalls || [],
    // manifest "parent": the module this one is shown inside (moduleParent.js), or null
    parent: parent || null,
    mountPath: mountPath || null,
    // manifest "actsAsUsers": true - the module may use coreApi.callModuleAsUser (see moduleBackground.js).
    actsAsUsers: actsAsUsers === true,
    // manifest "accessLevels": true - the module tells reading from changing (moduleAccessService.js).
    accessLevels: accessLevels === true,
    // Admin override (MODULE_<ID>_DASHBOARD_POSITION in App_backend/.env, read
    // once at startup by moduleLoader.js) for where this module's Dashboard tab
    // sorts - null unless an admin actually set one. Dashboard.js uses this over
    // the module's own hardcoded registerDashboardTab({position}) default when
    // present - see docs/MFF-Core_module-core-api.md.
    dashboardPosition: typeof dashboardPosition === 'number' ? dashboardPosition : null,
    // This module's own declared module.manifest.json "pages" list, e.g.
    // [{ key: 'run', label: 'Run' }] - static, not user-specific. GET /api/modules
    // attaches the per-user ALLOWED subset of these keys separately, as "pages"
    // (see index.js and docs/MFF-Core_module-access.md) - this field is always
    // the module's full declared set, regardless of caller.
    declaredPages: Array.isArray(declaredPages) ? declaredPages : []
  });
}

// Routes a module declares in module.manifest.json "publicRoutes" (see moduleAccessService.js). Kept apart from the
// module entries so GET /api/modules (which spreads an entry) never lists them.
const publicRoutes = new Map();
function setPublicRoutes(id, routes) { publicRoutes.set(id, Array.isArray(routes) ? routes : []); }
function getPublicRoutes(id) { return publicRoutes.get(id) || []; }
// And "readRoutes": routes that only look although they are not a GET (a search sent as POST), for page levels.
const readRoutes = new Map();
function setReadRoutes(id, routes) { readRoutes.set(id, Array.isArray(routes) ? routes : []); }
function getReadRoutes(id) { return readRoutes.get(id) || []; }
// Likewise "queryTokenRoutes": the routes where the access token may come in ?token=.
const queryTokenRoutes = new Map();
function setQueryTokenRoutes(id, routes) { queryTokenRoutes.set(id, Array.isArray(routes) ? routes : []); }
function getQueryTokenRoutes(id) { return queryTokenRoutes.get(id) || []; }

function getModules() {
  return Array.from(modules.values());
}

module.exports = { registerModule, getModules, setPublicRoutes, getPublicRoutes, setReadRoutes, getReadRoutes, setQueryTokenRoutes, getQueryTokenRoutes };
