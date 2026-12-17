// A module narrowing who may use ITSELF, or one of its declared pages, to the users its own rule accepts - e.g. a list
// of named accounts (coreApi.registerAccessRestriction). Core's grants (moduleAccessService.js) decide first and a
// restriction can only take access away from that answer, never add to it. developer, administrator and
// SUPERUSER_ROLE are never asked: they always have access (fixedRoles.js).
//
// ONE exception: a PRIVATE module (manifest "private": true, honoured for the modules in MAY_BE_PRIVATE only). Its own
// rule alone says who may use it: core's grants do not count (moduleAccessService.js), developer, administrator and
// SUPERUSER_ROLE are asked like anyone else, and with no rule it is closed to everyone.
//
// DEPRECATED: access is set on core's Access page only, and a module keeps no gate of its own. This stays until no
// module calls it, so that a module which still does is not suddenly open to everyone its grants name.
//
// It fails closed: only the value true lets a user through. false, anything else, a throw, no answer in time, no user,
// or a registration core could not make sense of all mean "no".
//
// It limits who may USE the module.
const { holdsFixedRole } = require('./fixedRoles');

const TIMEOUT_MS = 5000;
const WARN_EVERY_MS = 60 * 1000;
// A private module locks administrators out, so a manifest cannot give that to itself: core names who may.
const MAY_BE_PRIVATE = ['desk'];

const denyAll = () => false;

// The rule gets its own copy: it must not be able to change the identity the rest of the request relies on.
const copyOf = (user) => ({
    ...user,
    roles: [...(user.roles || [])],
    ...(user.viewAs ? { viewAs: { ...user.viewAs } } : {})
});

function createModuleRestrictionService({ loadUser, logger = console, timeoutMs = TIMEOUT_MS, now = () => Date.now(), superuserRole } = {}) {
    // The real identity behind a "view as" (same lookup as a normal sign-in). Required late: auth.js needs the
    // database pool and config, which a test of this file does not.
    const realUser = loadUser || ((id) => require('../middleware/auth').loadUserById(id));
    const superuser = () => (superuserRole !== undefined ? superuserRole : require('../config/app').superuserRole);
    const rules = new Map();      // moduleId -> [{ page: string|null, allows }]
    const warnedAt = new Map();
    const privateModules = new Set();

    // moduleLoader.js calls this with the manifest's "private" before the module registers anything.
    function setPrivate(moduleId, value) {
        if (value === undefined || value === false) return;
        if (!MAY_BE_PRIVATE.includes(moduleId)) {
            logger.warn(`Module '${moduleId}': "private" in its manifest is ignored - this module cannot be private`);
            return;
        }
        privateModules.add(moduleId);
    }
    const isPrivate = (moduleId) => privateModules.has(moduleId);

    function add(moduleId, page, allows) {
        if (!rules.has(moduleId)) rules.set(moduleId, []);
        rules.get(moduleId).push({ page, allows });
    }

    // Called through moduleLoader.js, bound to the calling module's id; `declaredPageKeys` are its manifest "pages".
    // Calling it more than once adds rules: all of them must say yes.
    function register(moduleId, declaredPageKeys, allows, options) {
        const refuse = (why) => {
            // A module that catches this error must not be left open: close the whole module before throwing.
            add(moduleId, null, denyAll);
            throw new Error(`Module '${moduleId}': registerAccessRestriction ${why} - the whole module is closed`);
        };
        if (typeof allows !== 'function') refuse('needs a function (user) => true or false');
        if (options !== undefined && (options === null || typeof options !== 'object' || Object.keys(options).some((k) => k !== 'page'))) {
            refuse('takes only { page } as options');
        }
        const page = options && options.page !== undefined ? options.page : null;
        if (page !== null && !(declaredPageKeys || []).includes(page)) {
            refuse(`names the page "${page}", which module.manifest.json "pages" does not declare`);
        }
        add(moduleId, page, allows);
    }

    function unregisterModule(moduleId) {
        rules.delete(moduleId);
        privateModules.delete(moduleId);
    }

    const rulesFor = (moduleId, pageKey) => (rules.get(moduleId) || []).filter((r) => r.page === pageKey);

    // Is there a restriction on the module as a whole (no page), or on this page?
    const restricts = (moduleId, pageKey = null) => (pageKey === null && isPrivate(moduleId)) || rulesFor(moduleId, pageKey).length > 0;
    const restrictedPages = (moduleId) => [...new Set((rules.get(moduleId) || []).map((r) => r.page).filter((p) => p !== null))];

    function warn(moduleId, reason) {
        const last = warnedAt.get(moduleId);
        if (last !== undefined && now() - last < WARN_EVERY_MS) return;
        warnedAt.set(moduleId, now());
        logger.warn(`Module '${moduleId}': its access restriction ${reason} - refused (repeats are not logged for a minute)`);
    }

    async function ask(allows, user) {
        let timer;
        try {
            return await Promise.race([
                Promise.resolve().then(() => allows(copyOf(user))),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`did not answer within ${timeoutMs} ms`)), timeoutMs); })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    // Do this module's own rules (for the module as a whole, or for one page) let this user through? True when it has
    // none, and for developer/administrator - except a private module, which asks everyone and is closed with no rule.
    // Never rejects. Under "view as" the viewed identity and the developer's real one must both pass (unless the module
    // is private, the developer's own always does), so the preview shows what the viewed person gets.
    async function passes(user, moduleId, pageKey = null) {
        const list = rulesFor(moduleId, pageKey);
        const closed = isPrivate(moduleId);
        if (list.length === 0) return !(closed && pageKey === null);
        if (!user) return false;
        try {
            const identities = [user];
            if (user.viewAs) {
                const real = await realUser(user.viewAs.realUserId);
                if (!real) return false;
                identities.push(real);
            }
            const asked = closed ? identities : identities.filter((identity) => !holdsFixedRole(identity, superuser()));
            for (const { allows } of list) {
                for (const identity of asked) {
                    if ((await ask(allows, identity)) !== true) return false;
                }
            }
            return true;
        } catch (err) {
            warn(moduleId, `failed (${String(err && err.message).slice(0, 200)})`);
            return false;
        }
    }

    return { register, unregisterModule, setPrivate, isPrivate, restricts, restrictedPages, passes };
}

module.exports = { createModuleRestrictionService, ...createModuleRestrictionService(), MAY_BE_PRIVATE };
