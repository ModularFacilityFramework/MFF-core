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
const { execSync } = require('child_process');
const { registerModule } = require('./moduleRegistry');

// The one true location a module's code lives at - see file header comment.
function modulesDir() {
  return path.join(__dirname, '..', '..', '..', '..', 'App_frontend', 'src', 'core');
}

// Combines module.manifest.json's free-form "version" with that module's own
// commit count, the same shape as core's own v0.1.<commitCount> scheme
// (App_backend/src/core/index.js's gitCommitCount). manifest.version's first
// two dot-separated segments become the base (e.g. "0.1.0" -> "0.1"); falls
// back to the raw manifest version if the module folder isn't a git checkout
// (e.g. mid-development, before it's ever been cloned as its own repo).
function computeModuleVersion(manifestVersion, moduleDir) {
  const base = String(manifestVersion || '0.0').split('.').slice(0, 2).join('.');
  try {
    const commitCount = execSync('git rev-list --count HEAD', { cwd: moduleDir, encoding: 'utf8' }).trim();
    return `${base}.${commitCount}`;
  } catch (err) {
    return manifestVersion;
  }
}

function loadModules(app, coreApi) {
  const coreDir = modulesDir();
  if (!fs.existsSync(coreDir)) return; // App_frontend not present - nothing to load

  const entries = fs.readdirSync(coreDir, { withFileTypes: true });
  const loadedIds = new Map(); // moduleId -> folder name, to catch two folders colliding on one id

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const moduleDir = path.join(coreDir, entry.name);
    const manifestPath = path.join(moduleDir, 'module.manifest.json');
    if (!fs.existsSync(manifestPath)) continue; // not a module folder

    // Errors below are caught per-module, not left to bubble up: a single
    // misconfigured module (bad manifest, id collision, throwing register())
    // must never crash the whole backend - "core never breaks" applies to a
    // broken module the same as a missing one. It's skipped and logged
    // instead of silently mis-registering under the wrong id, which is what
    // used to happen when a module's manifest.json was copied from
    // MFF-Module-template and never customized (id/label/tablePrefix all
    // still said "example") - it loaded "successfully", as a duplicate of
    // the real example module, and never appeared under its own id anywhere.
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

      const register = require(path.join(moduleDir, manifest.backendEntry));
      const { router, moduleId, label } = register(coreApi);

      if (moduleId !== manifest.id) {
        throw new Error(
          `register() returned moduleId "${moduleId}", but module.manifest.json says "${manifest.id}"`
        );
      }

      const version = computeModuleVersion(manifest.version, moduleDir);
      registerModule({ id: moduleId, label, version });
      app.use(`${coreApi.apiBasePath}${manifest.mountPath}`, router);
      loadedIds.set(moduleId, entry.name);
      console.log(`Loaded module '${moduleId}' v${version} -> ${coreApi.apiBasePath}${manifest.mountPath}`);
    } catch (err) {
      console.error(`Skipped module at App_frontend/src/core/${entry.name}: ${err.message}`);
    }
  }
}

module.exports = { loadModules, modulesDir };
