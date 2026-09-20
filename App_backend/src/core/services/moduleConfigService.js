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

module.exports = { getModuleConfig };
