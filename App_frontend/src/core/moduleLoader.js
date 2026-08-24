// Auto-discovers and registers installed modules' frontend entry points.
// Mirrors App_backend/src/core/services/moduleLoader.js: a module is a folder
// under src/core/ containing module.manifest.json + a frontend/index.js that
// exports register(coreApi). Uses webpack's require.context (a standard
// react-scripts/CRA feature, no eject needed) purely to find which folders
// exist at build time — this does NOT add dynamic/runtime loading. CRA is a
// fully static build, so a module's components still have to be physically
// present under src/core/ when `npm run build` runs, same as before; this
// loader only removes the need to hand-edit App.js per module install.
const manifestContext = require.context('./', true, /^\.\/[^/]+\/module\.manifest\.json$/);
const entryContext = require.context('./', true, /^\.\/[^/]+\/frontend\/index\.js$/);

export function loadModules(coreApi) {
  const loadedIds = new Set(); // catches two folders colliding on one id

  manifestContext.keys().forEach((manifestKey) => {
    const moduleDir = manifestKey.replace('/module.manifest.json', '');
    const folderName = moduleDir.replace(/^\.\//, '');
    const entryKey = `${moduleDir}/frontend/index.js`;
    if (!entryContext.keys().includes(entryKey)) {
      // eslint-disable-next-line no-console
      console.error(`Skipped module frontend at src/core/${folderName}: no matching frontend/index.js`);
      return;
    }

    // Mirrors App_backend/src/core/services/moduleLoader.js's per-module try/
    // catch and id checks: a manifest copied from MFF-Module-template and
    // never customized (id still "example") used to get loaded here with no
    // check at all, registering a second, colliding "Example Module" tab
    // alongside the real one - the backend-side fix doesn't cover this file,
    // since it's a separate loader for the frontend half of each module.
    try {
      const manifest = manifestContext(manifestKey);

      if (manifest.id === 'example' && folderName !== 'example') {
        throw new Error(
          `module.manifest.json still says id "example" - this looks like it was copied from ` +
          `MFF-Module-template and never customized`
        );
      }
      if (manifest.id !== folderName) {
        throw new Error(`module.manifest.json id "${manifest.id}" does not match its folder name "${folderName}"`);
      }
      if (loadedIds.has(manifest.id)) {
        throw new Error(`id "${manifest.id}" is already registered by another module folder`);
      }

      entryContext(entryKey).register(coreApi);
      loadedIds.add(manifest.id);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(`Skipped module frontend at src/core/${folderName}: ${err.message}`);
    }
  });
}
