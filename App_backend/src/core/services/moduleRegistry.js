// In-memory registry of active modules, exposed at GET /api/modules.
//
// A module registers itself once, when its own entry file is require()'d from
// core/index.js (the same place a module's routes get mounted) — core never
// imports a specific module by name. If nothing calls registerModule(), the
// registry stays empty and /api/modules returns [].
const modules = new Map();

function registerModule({ id, label, version, requires, mountPath }) {
  if (!id || typeof id !== 'string') {
    throw new Error('registerModule requires a string "id"');
  }
  modules.set(id, { id, label: label || id, version: version || '0.0.0', requires: requires || [], mountPath: mountPath || null });
}

function getModules() {
  return Array.from(modules.values());
}

module.exports = { registerModule, getModules };
