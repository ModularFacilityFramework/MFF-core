// Backs coreApi.getModuleConfig() - see CLAUDE.md's "MFF architecture rules":
// there is exactly one .env in the entire system, App_backend/.env, owned by
// core. No module holds its own .env, including for non-database config
// (an external URL, a local path, a token - anything a module needs that
// isn't a secret core itself defines). A module's own values live in that
// same one file, namespaced MODULE_<ID>_<KEY> (e.g. MODULE_PANDDA2INSPECT_APP_URL),
// added by an admin the same way every other App_backend/.env value is -
// there is no second file to put them in by mistake, and no separate
// systemd unit to restart for them to take effect: restarting core's own
// backend (the one this module is loaded into) is what already happens
// after any module Install/Update, same as picking up any other new .env
// value core itself defines.
//
const crypto = require('crypto');
const coreEnv = require('./coreEnvService');

// getModuleConfig() never hands back raw process.env - moduleLoader.js binds
// this to each module's own manifest.id before calling register(), so a
// module can only ever see its own MODULE_<ITS_OWN_ID>_* namespace, never
// another module's values or core's own secrets (JWT keys, DB_PASSWORD,
// etc.) - the same "deliberately curated subset" principle every other
// coreApi entry already follows (see index.js's coreApi comment).
function getModuleConfig(moduleId) {
    const prefix = `MODULE_${moduleId.toUpperCase()}_`;
    const values = {};
    for (const key of Object.keys(process.env)) {
        if (key.startsWith(prefix)) {
            values[key.slice(prefix.length)] = process.env[key];
        }
    }
    return values;
}

// Provisioning half of the same mechanism, called by Install/Update
// (modulesManagementRoutes.js) right after ensureModuleDatabase() - reads a
// module's own declared `config` array from its module.manifest.json (see
// docs/MFF-Core_module-manifest.md) and acts on each entry:
//
//   - { key, generate: "secret" } - a value core can invent itself (a random
//     token, no external meaning). If MODULE_<ID>_<KEY> isn't already set,
//     generates one (crypto.randomBytes, same as DB passwords) and writes it
//     via coreEnvService - never overwrites an existing value, so re-running
//     Update is always safe.
//   - { key, required: true, description } - a fact only a human knows (a
//     hostname, an external token). Core cannot invent this. If it isn't
//     already set, the key+description are returned so the caller can
//     surface exactly what's still needed, instead of the module silently
//     not working.
//
// Any entry that's neither generate:"secret" nor required is ignored here -
// purely optional/documentary, nothing for Install/Update to act on.
function ensureModuleConfig(moduleId, manifest) {
    const configSpec = Array.isArray(manifest.config) ? manifest.config : [];
    const prefix = `MODULE_${moduleId.toUpperCase()}_`;
    const generated = [];
    const missingRequired = [];
    const toWrite = {};

    for (const entry of configSpec) {
        if (!entry || typeof entry.key !== 'string' || !entry.key) continue;
        const envKey = `${prefix}${entry.key}`;
        const alreadySet = !!process.env[envKey];
        if (alreadySet) continue;

        if (entry.generate === 'secret') {
            toWrite[envKey] = crypto.randomBytes(24).toString('hex');
            generated.push(entry.key);
        } else if (entry.required) {
            missingRequired.push({ key: entry.key, description: entry.description || null });
        }
    }

    if (Object.keys(toWrite).length > 0) {
        coreEnv.appendToCoreEnv(toWrite);
    }

    return { generated, missingRequired };
}

module.exports = { getModuleConfig, ensureModuleConfig };
