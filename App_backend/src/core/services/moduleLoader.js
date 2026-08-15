// Auto-discovers and mounts installed modules. A folder under src/core/ is a
// module if and only if it contains module.manifest.json at its root - core's
// own subfolders (config, middleware, routes, services, setup, etc.) never
// will, so this is unambiguous and doesn't need a name blocklist that would
// break the moment core gains a new shared subfolder.
//
// This is the ONLY place a module gets wired into the running app. Installing
// a module (scripts/install-into-core.js in the module's own repo, see
// MFF-Module-template) is therefore a pure file-copy/symlink operation -
// nothing here, or in index.js, ever needs editing again per module.
const fs = require('fs');
const path = require('path');
const { registerModule } = require('./moduleRegistry');

function loadModules(app, coreApi) {
  const coreDir = path.join(__dirname, '..');
  const entries = fs.readdirSync(coreDir, { withFileTypes: true });

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(coreDir, entry.name, 'module.manifest.json');
    if (!fs.existsSync(manifestPath)) continue; // not a module folder

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const register = require(path.join(coreDir, entry.name, manifest.backendEntry));
    const { router, moduleId, label, version } = register(coreApi);

    if (moduleId !== manifest.id) {
      throw new Error(
        `Module at src/core/${entry.name}: register() returned moduleId "${moduleId}", but module.manifest.json says "${manifest.id}"`
      );
    }

    registerModule({ id: moduleId, label, version });
    app.use(`${coreApi.apiBasePath}${manifest.mountPath}`, router);
    console.log(`Loaded module '${moduleId}' v${version} -> ${coreApi.apiBasePath}${manifest.mountPath}`);
  }
}

module.exports = { loadModules };
