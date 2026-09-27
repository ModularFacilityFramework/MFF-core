// Low-level read/write access to core's own single App_backend/.env - the ONE
// file every module's config lives in (CLAUDE.md's "MFF architecture rules",
// docs/MFF-Core_env-policy.md), namespaced MODULE_<ID>_<KEY>. Nothing here is
// module- or key-specific - moduleDatabaseProvisioner.js (DB credentials) and
// moduleConfigService.js's ensureModuleConfig() (general module config) both
// build on these same primitives instead of duplicating file-editing logic.
const fs = require('fs');
const path = require('path');

function coreEnvPath() {
    return path.join(__dirname, '..', '..', '..', '.env');
}

// Appends the given { KEY: value } entries to App_backend/.env as KEY=value
// lines - never touches any existing line. Also sets each on process.env
// immediately, so a call to getModuleConfig() later in this same running
// process sees the new values without waiting for a restart - the module
// itself still isn't require()'d until the next restart regardless
// (moduleLoader.js only scans installed modules at startup).
function appendToCoreEnv(entries) {
    const keys = Object.keys(entries);
    if (keys.length === 0) return;
    const lines = keys.map((key) => `${key}=${entries[key]}`);
    const envPath = coreEnvPath();
    const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(envPath, `${separator}${lines.join('\n')}\n`);
    for (const key of keys) {
        process.env[key] = entries[key];
    }
}

// Strips every line whose key starts with `prefix` back out of
// App_backend/.env (and out of process.env) - rewrites the whole file,
// filtering by exact key prefix, never touching any other line's content.
function removeFromCoreEnvByPrefix(prefix) {
    const envPath = coreEnvPath();
    if (fs.existsSync(envPath)) {
        const lines = fs.readFileSync(envPath, 'utf8').split('\n');
        const kept = lines.filter((line) => !line.startsWith(prefix));
        fs.writeFileSync(envPath, kept.join('\n'));
    }
    for (const key of Object.keys(process.env)) {
        if (key.startsWith(prefix)) delete process.env[key];
    }
}

module.exports = { coreEnvPath, appendToCoreEnv, removeFromCoreEnvByPrefix };
