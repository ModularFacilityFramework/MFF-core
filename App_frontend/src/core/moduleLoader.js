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
  manifestContext.keys().forEach((manifestKey) => {
    const moduleDir = manifestKey.replace('/module.manifest.json', '');
    const entryKey = `${moduleDir}/frontend/index.js`;
    if (!entryContext.keys().includes(entryKey)) return; // manifest with no matching frontend entry
    entryContext(entryKey).register(coreApi);
  });
}
