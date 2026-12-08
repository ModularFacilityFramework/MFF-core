// Who may see/use an installed module, AND who may see one page within it. Whole-module
// rules live in setup_module_access(_roles):
//   - a module with no rows is visible to developers/administrators (and SUPERUSER_ROLE) ONLY: an
//     installed module is closed until an admin grants it to roles, groups or users
//   - once it has any grant, only the listed users, users whose group (setup_users.group_id)
//     is listed, users holding a listed role, and developers/administrators can see it
//   Role grants live in their own table (setup_module_access_roles) so a deployment that
//   already applied setup_module_access picks them up with a plain Apply Schema.
// Page-level rules (setup_module_page_access(_roles)) are scoped to one (module_id, page_key) pair - page_key is a key
// from that module's own declared module.manifest.json "pages" list, core never defines what pages a module has. Each
// page grant has a level: none, read or write (pageLevels.js). What a person has on a page:
//   developer/administrator: write. Else no module access: none. Else their own grant. Else the highest of their group's
//   and roles' grants. Else what the page gives everyone else: the stored value (setup_module_page_default), else nothing
//   once the page has any grant, else its starting value: write for an "openByDefault" page; else none, except in a module
//   with "accessLevels", where it is read (none for an "admin" page).
// Both screens (Setup -> Access and Users & Groups -> Resources) change grants one at a time through applyGrants().
// Enforced in three places that all come through here: moduleLoader.js mounts
// moduleAccessGate() in front of every module's router (the real boundary for the whole
// module), coreApi.requirePage(pageKey) is the same idea for one page within it, and
// GET /api/modules filters the list per caller (plus attaches allowed pages) so the
// frontend never renders an entry, or a page, a user cannot use. See
// docs/MFF-Core_module-access.md.
// On top of all of it, a module may narrow itself or one of its pages to the users its own rule accepts
// (moduleRestrictions.js, deprecated): every answer below that says "yes" also asks that rule. developer and
// administrator are never asked: they always have access (fixedRoles.js).
// The one exception is a private module (moduleRestrictions.js): grants and fixed roles do not count there, only the
// module's own rule does.
const pool = require('../config/database');
const config = require('../config/app');
const { HEADER: DELEGATION_HEADER, verifyDelegation } = require('./moduleDelegation');
const { isUnsafePath } = require('./moduleIdentify');

const { fixedRoles, holdsFixedRole } = require('./fixedRoles');
const { highest, atLeast, levelNeeded } = require('./pageLevels');
const FAILURE_RETRY_MS = 60 * 1000;

// "/jobs/:id/report/:ticket/*" -> RegExp. ":name" = one segment, a trailing "*" / "*name" = one or more segments.
function compilePublicPath(p) {
    const parts = p.split('/').slice(1).map((seg, i, all) => {
        if (seg.startsWith('*') && i === all.length - 1) return '.+';
        if (seg.startsWith(':')) return '[^/]+';
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return new RegExp(`^/${parts.join('/')}$`);
}
const pathCache = new Map();
function pathMatches(pattern, reqPath) {
    let re = pathCache.get(pattern);
    if (!re) { re = compilePublicPath(pattern); pathCache.set(pattern, re); }
    return re.test(reqPath);
}
// Is this GET (or HEAD) request one of the routes in a manifest list ("publicRoutes", "queryTokenRoutes")?
function routeListed(routes, req) {
    if (!routes || routes.length === 0 || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    if (isUnsafePath(req.url)) return false;   // a "*" must not open a path that leads somewhere else
    return routes.some((r) => pathMatches(r.path, req.path));
}

// The same for the app as a whole, before any module router: is this a read of some mounted module's route in one of
// these lists? Here req.path is the whole path.
function isListedModuleRead(req, apiBasePath, modules, routesOf) {
    return modules.some((m) => {
        if (!m.mountPath) return false;
        const mount = `${apiBasePath}${m.mountPath}`;
        return req.path.startsWith(`${mount}/`)
            && routeListed(routesOf(m.id), { method: req.method, path: req.path.slice(mount.length), url: req.url });
    });
}
// A "publicRoutes" read (index.js asks this for CORS).
function isPublicModuleRead(req, apiBasePath, modules) {
    return isListedModuleRead(req, apiBasePath, modules, (id) => require('./moduleRegistry').getPublicRoutes(id));
}
// A read whose URL carries its own credential: a "publicRoutes" ticket or a "queryTokenRoutes" token.
function isSecretUrlModuleRead(req, apiBasePath, modules) {
    return isPublicModuleRead(req, apiBasePath, modules)
        || isListedModuleRead(req, apiBasePath, modules, (id) => require('./moduleRegistry').getQueryTokenRoutes(id));
}

function createModuleAccessService(deps = {}) {
    const now = deps.now || (() => Date.now());
    const run = deps.query || (async (sql, params) => {
        let conn;
        try {
            conn = await pool.getConnection();
            return await conn.query(sql, params);
        } finally {
            if (conn) conn.release();
        }
    });
    // Does this module's manifest declare the page "openByDefault"? (a page with no grants is then open to everyone
    // with module access instead of developer/administrator only). Read from the module registry, the same
    // startup snapshot of manifests the route gates use; tests inject their own.
    const isOpenPage = deps.isOpenPage || ((moduleId, pageKey) => {
        const mod = require('./moduleRegistry').getModules().find((m) => m.id === moduleId);
        return !!mod && (mod.declaredPages || []).some((p) => p.key === pageKey && p.openByDefault === true);
    });
    const declaredPage = (moduleId, pageKey) => {
        const mod = getModuleList().find((m) => m.id === moduleId);
        return ((mod && mod.declaredPages) || []).find((p) => p.key === pageKey) || null;
    };
    // manifest "accessLevels": true - the module tells read from write and marks its administration pages "admin".
    const usesLevels = deps.usesLevels || ((moduleId) => !!(getModuleList().find((m) => m.id === moduleId) || {}).accessLevels);
    const isAdminPage = deps.isAdminPage || ((moduleId, pageKey) => !!(declaredPage(moduleId, pageKey) || {}).admin);
    const pageKeysOf = deps.pageKeysOf || ((moduleId) => (((getModuleList().find((m) => m.id === moduleId) || {}).declaredPages) || []).map((p) => p.key));
    // The modules a module declares in its manifest "requires" (startup snapshot, tests inject their own).
    const getModuleList = deps.getModuleList || (() => require('./moduleRegistry').getModules());
    const getRequires = deps.getRequires || ((moduleId) => {
        const mod = getModuleList().find((m) => m.id === moduleId);
        return mod ? (mod.requires || []) : [];
    });
    const optionalCallsOf = (moduleId) => {
        const mod = getModuleList().find((m) => m.id === moduleId);
        return (mod && mod.optionalCalls) || [];
    };
    // Why `caller` may call `target` for a user: "requires" or "optionalCalls" (whose entry may name a page of the
    // caller the user must hold). -> { page: key | null } | null
    const callLink = (caller, target) => (getRequires(caller).includes(target)
        ? { page: null }
        : optionalCallsOf(caller).find((o) => o.module === target) || null);
    const linkOpen = async (user, caller, link) => !link.page || (await canAccessPage(user, caller, link.page)) === true;

    // May the module `caller` act on this user's behalf? Yes when the user may use it directly, or may use a module
    // that (transitively) declares it in "requires" - alphapulldown requires abcfold, abcfold requires slurm: a
    // user of alphapulldown alone is served by abcfold and, through abcfold, by slurm.
    // An "optionalCalls" link counts like a "requires" one, for users who hold the page it names (if it names one).
    async function canActFor(user, caller) {
        // A caller that refuses this user serves them in no way, not even through a module that requires it.
        if (!(await restrictions.passes(user, caller))) return false;
        if (await canAccess(user, caller)) return true;
        for (const m of getModuleList()) {
            if (m.id === caller || !(await canAccess(user, m.id))) continue;
            const seen = new Set([m.id]);
            const queue = [m.id];
            while (queue.length) {
                const from = queue.shift();
                for (const to of [...getRequires(from), ...optionalCallsOf(from).map((o) => o.module)]) {
                    if (seen.has(to) || !(await linkOpen(user, from, callLink(from, to)))) continue;
                    if (to === caller) return true;
                    seen.add(to);
                    queue.push(to);
                }
            }
        }
        return false;
    }
    // Routes the module declared public in its manifest ("publicRoutes"): [{ method:'GET', path:'/jobs/:id/report/:ticket/*' }]
    const getPublicRoutes = deps.getPublicRoutes || ((moduleId) => require('./moduleRegistry').getPublicRoutes(moduleId));
    // Routes the module opted in ("queryTokenRoutes", same shape) to take the login from ?token= as well as the header.
    const getQueryTokenRoutes = deps.getQueryTokenRoutes || ((moduleId) => require('./moduleRegistry').getQueryTokenRoutes(moduleId));
    const getReadRoutes = deps.getReadRoutes || ((moduleId) => require('./moduleRegistry').getReadRoutes(moduleId));
    // What a request needs: looking is a GET, or a route the module listed in "readRoutes".
    const neededBy = (moduleId, req) => (!isUnsafePath(req.url) && getReadRoutes(moduleId).some((r) => r.method === req.method && pathMatches(r.path, req.path))
        ? 'read' : levelNeeded(req.method));
    const superuserRole = () => (deps.superuserRole !== undefined ? deps.superuserRole : config.superuserRole);
    const restrictions = deps.restrictions || require('./moduleRestrictions');
    const isPrivate = (moduleId) => !!restrictions.isPrivate && restrictions.isPrivate(moduleId);
    // What core's own grants say. For a private module they say nothing: any signed-in user goes on to its rule.
    const grantedBy = (rules, user, moduleId) => (isPrivate(moduleId) ? !!user : allowedBy(rules, user));

    let cache = null;          // Map<moduleId, { users:Set<number>, groups:Set<number>, roles:Set<string> }>
    let failedUntil = 0;
    let warned = false;

    let pageCache = null;      // Map<"moduleId::pageKey", { users, groups, roles: Map<id|role, level>, everyone: level|null }>
    let pageFailedUntil = 0;
    let pageWarned = false;

    function invalidate() {
        cache = null;
        failedUntil = 0;
        pageCache = null;
        pageFailedUntil = 0;
    }

    const pageCacheKey = (moduleId, pageKey) => `${moduleId}::${pageKey}`;

    async function loadRules() {
        if (cache) return cache;
        // Table not there yet (core schema not re-applied after upgrading): behave as "no grants" (which now
        // means developer/administrator only - closed, never open) and retry later instead of failing every request.
        if (now() < failedUntil) return new Map();
        try {
            const rows = await run('SELECT module_id, subject_type, subject_id FROM setup_module_access');
            const map = new Map();
            const entryFor = (moduleId) => {
                if (!map.has(moduleId)) map.set(moduleId, { users: new Set(), groups: new Set(), roles: new Set() });
                return map.get(moduleId);
            };
            for (const r of rows) {
                (r.subject_type === 'group' ? entryFor(r.module_id).groups : entryFor(r.module_id).users).add(Number(r.subject_id));
            }
            // Role grants are separate: if only this table is missing, user/group rules still apply.
            try {
                const roleRows = await run(
                    `SELECT a.module_id, r.role FROM setup_module_access_roles a
                     JOIN setup_roles r ON r.id = a.role_id`
                );
                for (const r of roleRows) entryFor(r.module_id).roles.add(r.role);
            } catch (_) { /* setup_module_access_roles not applied yet - no role grants */ }
            cache = map;
            return map;
        } catch (err) {
            failedUntil = now() + FAILURE_RETRY_MS;
            if (!warned) {
                warned = true;
                console.warn(`Module access rules unavailable (${err.message}) - all modules treated as having no grants (developer/administrator only). Run Setup -> Preferences -> Database -> Apply Schema.`);
            }
            return new Map();
        }
    }

    const isPrivileged = (user) => holdsFixedRole(user, superuserRole());

    // The roles that always have access, regardless of any grant table - what isPrivileged()
    // checks, exposed so a UI can show them as locked/non-removable instead of silently
    // disagreeing with what the backend actually enforces (also reused by pageAccessRoutes.js,
    // whose own bypass used to only check 'developer').
    const getLockedRoles = () => fixedRoles(superuserRole());

    const hasGrants = (rules) => !!rules && (rules.users.size > 0 || rules.groups.size > 0 || rules.roles.size > 0);

    // No grants at all = developer/administrator/superuser only, for a whole module AND for a page: an
    // installed module (or declared page) starts locked down and an admin opens it to roles/groups/users
    // from there. The one exception is a page whose manifest says openByDefault: true (see isOpenPage), which
    // is open to everyone who already has access to its module.
    function allowedBy(rules, user, { openByDefault = false } = {}) {
        if (!hasGrants(rules)) return openByDefault ? true : (!!user && isPrivileged(user));
        if (!user) return false;
        if (isPrivileged(user)) return true;
        // "View as role" has no user behind it: a grant made to the developer personally must not count.
        if (!user.viewAsRoleOnly && rules.users.has(Number(user.id))) return true;
        if (((user.roles) || []).some((r) => rules.roles.has(r))) return true;
        if (user.group_id !== null && user.group_id !== undefined && rules.groups.has(Number(user.group_id))) return true;
        return false;
    }

    async function isRestricted(moduleId) {
        return hasGrants((await loadRules()).get(moduleId));
    }

    async function canAccess(user, moduleId) {
        return grantedBy((await loadRules()).get(moduleId), user, moduleId) && restrictions.passes(user, moduleId);
    }

    async function filterModulesFor(user, modules) {
        const rules = await loadRules();
        const keep = await Promise.all(modules.map(async (m) => grantedBy(rules.get(m.id), user, m.id) && restrictions.passes(user, m.id)));
        return modules.filter((_, i) => keep[i]);
    }

    // The module list for someone who is not signed in: nobody can be asked about them, so a module that restricts
    // itself is left out.
    const anonymousModules = (modules) => modules.filter((m) => !restrictions.restricts(m.id));

    // The declared pages to NAME to this caller: every one, minus a page whose restriction refuses them (or, for someone
    // not signed in, any restricted page). Grants do not hide a name here - "pages" says which may be opened.
    async function visiblePages(user, moduleId, declaredPages) {
        const keep = await Promise.all(declaredPages.map(async (p) => (
            !restrictions.restricts(moduleId, p.key) || restrictions.passes(user, moduleId, p.key)
        )));
        return declaredPages.filter((_, i) => keep[i]);
    }

    // ── Page-level access (one page within a module) ───────────────────────

    async function loadPageRules() {
        if (pageCache) return pageCache;
        if (now() < pageFailedUntil) return new Map();
        try {
            // SELECT *: a row from before the level column counts as "write", what it gave then.
            const rows = await run('SELECT * FROM setup_module_page_access');
            const map = new Map();
            const entryFor = (moduleId, pageKey) => {
                const k = pageCacheKey(moduleId, pageKey);
                if (!map.has(k)) map.set(k, { users: new Map(), groups: new Map(), roles: new Map(), everyone: null });
                return map.get(k);
            };
            for (const r of rows) {
                const entry = entryFor(r.module_id, r.page_key);
                (r.subject_type === 'group' ? entry.groups : entry.users).set(Number(r.subject_id), r.level || 'write');
            }
            try {
                const roleRows = await run(
                    `SELECT a.*, r.role FROM setup_module_page_access_roles a
                     JOIN setup_roles r ON r.id = a.role_id`
                );
                for (const r of roleRows) entryFor(r.module_id, r.page_key).roles.set(r.role, r.level || 'write');
            } catch (_) { /* setup_module_page_access_roles not applied yet - no role grants */ }
            try {
                for (const r of await run('SELECT module_id, page_key, level FROM setup_module_page_default')) {
                    entryFor(r.module_id, r.page_key).everyone = r.level;
                }
            } catch (_) { /* setup_module_page_default not there yet - the starting values */ }
            pageCache = map;
            return map;
        } catch (err) {
            pageFailedUntil = now() + FAILURE_RETRY_MS;
            if (!pageWarned) {
                pageWarned = true;
                console.warn(`Module page access rules unavailable (${err.message}) - all pages treated as having no grants (developer/administrator only unless openByDefault). Run Setup -> Preferences -> Database -> Apply Schema.`);
            }
            return new Map();
        }
    }

    // What a page with nothing set gives someone who has its module.
    const startingLevel = (moduleId, pageKey) => {
        if (usesLevels(moduleId) && isAdminPage(moduleId, pageKey)) return 'none';
        if (isOpenPage(moduleId, pageKey)) return 'write';
        return usesLevels(moduleId) ? 'read' : 'none';
    };
    const everyoneElse = (rules, moduleId, pageKey) => {
        if (rules && rules.everyone) return rules.everyone;
        return hasGrants(rules) ? 'none' : startingLevel(moduleId, pageKey);
    };

    // A page needs a signed-in user even when it is open (module-level access may be public, a page is not).
    function pageLevelBy(rules, user, moduleId, pageKey) {
        if (!user) return 'none';
        if (isPrivate(moduleId) || isPrivileged(user)) return 'write';
        if (rules) {
            // "View as role" has no user behind it: a grant made to the developer personally must not count.
            if (!user.viewAsRoleOnly && rules.users.has(Number(user.id))) return rules.users.get(Number(user.id));
            const held = (user.roles || []).filter((r) => rules.roles.has(r)).map((r) => rules.roles.get(r));
            if (user.group_id !== null && user.group_id !== undefined && rules.groups.has(Number(user.group_id))) held.push(rules.groups.get(Number(user.group_id)));
            if (held.length) return highest(held);
        }
        return everyoneElse(rules, moduleId, pageKey);
    }

    // 'none' | 'read' | 'write'. Says nothing about the module itself: moduleAccessGate has asked that already.
    async function pageLevel(user, moduleId, pageKey) {
        const level = pageLevelBy((await loadPageRules()).get(pageCacheKey(moduleId, pageKey)), user, moduleId, pageKey);
        if (level === 'none') return level;
        return (await restrictions.passes(user, moduleId)) && (await restrictions.passes(user, moduleId, pageKey)) ? level : 'none';
    }

    const canAccessPage = async (user, moduleId, pageKey) => (await pageLevel(user, moduleId, pageKey)) !== 'none';

    // What is set on one page, for the screens that show and edit it: the grants by user id, group id and role name,
    // the stored "everyone else" value (or null) and what everyone else gets now.
    async function describePage(moduleId, pageKey) {
        const rules = (await loadPageRules()).get(pageCacheKey(moduleId, pageKey));
        return {
            users: rules ? rules.users : new Map(), groups: rules ? rules.groups : new Map(), roles: rules ? rules.roles : new Map(),
            stored: (rules && rules.everyone) || null, everyoneElse: everyoneElse(rules, moduleId, pageKey)
        };
    }

    // { pageKey: 'read' | 'write' } of the declared pages this user can open. null for a module that declares none.
    async function pageLevelsFor(user, moduleId, declaredPageKeys) {
        if (!Array.isArray(declaredPageKeys) || declaredPageKeys.length === 0) return null;
        const levels = {};
        for (const pageKey of declaredPageKeys) {
            const level = await pageLevel(user, moduleId, pageKey);
            if (level !== 'none') levels[pageKey] = level;
        }
        return levels;
    }

    async function allowedPagesFor(user, moduleId, declaredPageKeys) {
        const levels = await pageLevelsFor(user, moduleId, declaredPageKeys);
        return levels === null ? null : declaredPageKeys.filter((key) => levels[key]);
    }

    // Someone who may only LOOK at a module cannot change anything in it (a module that uses levels): read on one of its
    // everyday pages and write on no page. Someone to whom no everyday page is open at all uses the module without a
    // page (its pages are setup pages): nothing changes for them.
    async function mayChange(user, moduleId) {
        if (!usesLevels(moduleId)) return true;
        let looksOnly = false;
        for (const key of pageKeysOf(moduleId)) {
            const level = await pageLevel(user, moduleId, key);
            if (level === 'write') return true;
            if (level === 'read' && !isAdminPage(moduleId, key)) looksOnly = true;
        }
        return !looksOnly;
    }

    // coreApi.requirePage(pageKey) (bound to the calling module's own id by
    // moduleLoader.js - see "What a module needs" in docs/MFF-Core_module-access.md).
    // Mirrors checkRole's shape in every way, including that it does NOT authenticate
    // on its own - mount authenticateToken before it, same as checkRole, on every route
    // you use this on. Relying on moduleAccessGate for that isn't enough: it only
    // authenticates when the whole MODULE is restricted, so an otherwise-open module
    // with one restricted page would reach requirePage with no req.user at all.
    // 403, not 404 - unlike moduleAccessGate, the caller already knows this route
    // exists (they're already past the module-level gate), so there's nothing to hide
    // here, just a permission to enforce. Fails open on an unexpected error, same as
    // every other check in this file - a broken access check must never brick a page.
    //
    // Looking (GET, HEAD, OPTIONS, or a route in the manifest's "readRoutes") needs read on the page, anything else
    // needs write; { level: 'write' } for a GET that changes something.
    // pageKeyOrKeys can be one key or an array - an array is "any of these", for a
    // route that legitimately serves more than one of your declared pages (e.g. a
    // shared /settings endpoint behind both "setup" and "run" - a user granted either
    // one page can use it, not just a user granted both).
    function requirePage(moduleId, pageKeyOrKeys, options = {}) {
        if (options.level !== undefined && options.level !== 'write') {
            throw new Error("requirePage: level can only be 'write' (list a route that only looks in the manifest's \"readRoutes\")");
        }
        const pageKeys = Array.isArray(pageKeyOrKeys) ? pageKeyOrKeys : [pageKeyOrKeys];
        return async (req, res, next) => {
            // A call another module made on this user's behalf (accepted by moduleAccessGate): the user's own page
            // grants decide what the user can open, not what the calling module may use.
            // A restriction never stands aside.
            if (req.delegatedFrom) {
                for (const pageKey of pageKeys) {
                    if (await restrictions.passes(req.user, moduleId, pageKey)) return next();
                }
                return res.status(403).json({ error: 'Forbidden' });
            }
            const needed = options.level || req.mffNeeds || levelNeeded(req.method);
            let readOnly = false;
            try {
                for (const pageKey of pageKeys) {
                    const level = await pageLevel(req.user, moduleId, pageKey);
                    if (atLeast(level, needed)) return next();
                    if (level === 'read') readOnly = true;
                }
            } catch (_) {
                // Failing open is only for grants: where the module restricts itself or one of these pages, refuse.
                if (!restrictions.restricts(moduleId) && !pageKeys.some((k) => restrictions.restricts(moduleId, k))) return next();
            }
            return res.status(403).json({ error: 'Forbidden', ...(readOnly ? { message: 'You may look at this page but not change it.' } : {}) });
        };
    }

    // A person, group or role granted a page. "level" is given when it is not write.
    const granted = (row, name) => ({ id: Number(row.id), name, ...(row.level && row.level !== 'write' ? { level: row.level } : {}) });

    async function getGrantedPage(moduleId, pageKey) {
        const users = await run(
            `SELECT u.id, u.username, u.first_name, u.last_name, a.level
             FROM setup_module_page_access a JOIN setup_users u ON u.id = a.subject_id
             WHERE a.module_id = ? AND a.page_key = ? AND a.subject_type = 'user' ORDER BY u.first_name, u.last_name, u.username`,
            [moduleId, pageKey]
        );
        const groups = await run(
            `SELECT g.id, g.group_name, a.level
             FROM setup_module_page_access a JOIN setup_groups g ON g.id = a.subject_id
             WHERE a.module_id = ? AND a.page_key = ? AND a.subject_type = 'group' ORDER BY g.group_name`,
            [moduleId, pageKey]
        );
        let roles = [];
        try {
            roles = await run(
                `SELECT r.id, r.role, a.level FROM setup_module_page_access_roles a JOIN setup_roles r ON r.id = a.role_id
                 WHERE a.module_id = ? AND a.page_key = ? ORDER BY r.role`,
                [moduleId, pageKey]
            );
        } catch (_) { /* setup_module_page_access_roles not applied yet */ }
        return {
            users: users.map((u) => granted(u, `${u.first_name} ${u.last_name}`.trim() || u.username)),
            groups: groups.map((g) => granted(g, g.group_name)),
            roles: roles.map((r) => granted(r, r.role))
        };
    }

    // Who is granted each of this module's pages - same {users,groups,roles} shape as
    // getGrantedPage(), just grouped by page_key across all of the module's pages in one
    // pass, for the Pages table's always-visible summary (no click needed to see who).
    async function getPageSummary(moduleId) {
        const summary = {};
        const entryFor = (pageKey) => {
            if (!summary[pageKey]) summary[pageKey] = { users: [], groups: [], roles: [] };
            return summary[pageKey];
        };
        const users = await run(
            `SELECT a.page_key, u.id, u.username, u.first_name, u.last_name, a.level
             FROM setup_module_page_access a JOIN setup_users u ON u.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'user' ORDER BY u.first_name, u.last_name, u.username`,
            [moduleId]
        );
        for (const u of users) {
            entryFor(u.page_key).users.push(granted(u, `${u.first_name} ${u.last_name}`.trim() || u.username));
        }
        const groups = await run(
            `SELECT a.page_key, g.id, g.group_name, a.level
             FROM setup_module_page_access a JOIN setup_groups g ON g.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'group' ORDER BY g.group_name`,
            [moduleId]
        );
        for (const g of groups) {
            entryFor(g.page_key).groups.push(granted(g, g.group_name));
        }
        try {
            const roleRows = await run(
                `SELECT a.page_key, r.id, r.role, a.level FROM setup_module_page_access_roles a JOIN setup_roles r ON r.id = a.role_id
                 WHERE a.module_id = ? ORDER BY r.role`,
                [moduleId]
            );
            for (const r of roleRows) {
                entryFor(r.page_key).roles.push(granted(r, r.role));
            }
        } catch (_) { /* setup_module_page_access_roles not applied yet */ }
        return summary;
    }

    async function deletePageRules(moduleId, pageKey) {
        try {
            await run('DELETE FROM setup_module_page_access WHERE module_id = ? AND page_key = ?', [moduleId, pageKey]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        for (const table of ['setup_module_page_access_roles', 'setup_module_page_default']) {
            try {
                await run(`DELETE FROM ${table} WHERE module_id = ? AND page_key = ?`, [moduleId, pageKey]);
            } catch (_) { /* table not applied yet - nothing to delete */ }
        }
        invalidate();
    }

    // Express middleware mounted in front of a module's router. EVERY module request needs a login: someone
    // without access gets 404 - not 403 - so the module simply does not exist for them. (A module with no
    // grants is developer/administrator only, so it is gated too.) The login is the Authorization header; only on a
    // route the module listed in "queryTokenRoutes" may it be the access token in ?token= instead (<img>/<a> URLs).
    // Who may use the module is checked the same way however the token arrived. `ownSignIn` (moduleIdentify.js) answers
    // for the paths a module signs in itself ("identifiedRoutes"): there its sign-in replaces core's token, and the
    // access check below is, again, the same. { ownSignInOnly: true } is the apps origin (appsOrigin.js): there the
    // module's own sign-in is the only way in - no public route, no token in a URL, no core token.
    function moduleAccessGate(moduleId, authenticate, authenticateHeaderOrQuery, ownSignIn, { ownSignInOnly = false } = {}) {
        const loginFor = (req) => (authenticateHeaderOrQuery && routeListed(getQueryTokenRoutes(moduleId), req) ? authenticateHeaderOrQuery : authenticate);
        return (req, res, next) => {
            if (!ownSignInOnly && routeListed(getPublicRoutes(moduleId), req)) return next();
            const own = ownSignIn ? ownSignIn(moduleId, req) : null;
            if (ownSignInOnly && !own) return res.status(404).json({ error: 'Not found' });
            return (own ? own.authenticate : loginFor(req))(req, res, async () => {
            try {
                // On behalf of a user by a module that DECLARES this one in "requires" or "optionalCalls" (signed by
                // core, see moduleDelegation.js): allowed when the user may use that calling module (and holds its page,
                // where the entry names one), whatever the user's own grant on this one. The user still cannot open this module directly.
                const delegation = own ? null : verifyDelegation((req.headers || {})[DELEGATION_HEADER], { target: moduleId, authorization: (req.headers || {}).authorization });
                const link = delegation && callLink(delegation.caller, moduleId);
                if (link && await restrictions.passes(req.user, moduleId) && await canActFor(req.user, delegation.caller)
                    && await linkOpen(req.user, delegation.caller, link)) {
                    req.delegatedFrom = delegation.caller;
                    return next();
                }
                if (await canAccess(req.user, moduleId)) {
                    if (own && own.page && !(await canAccessPage(req.user, moduleId, own.page))) return res.status(403).json({ error: 'Forbidden' });
                    req.mffNeeds = neededBy(moduleId, req);
                    if (req.mffNeeds === 'write' && !(await mayChange(req.user, moduleId))) {
                        return res.status(403).json({ error: 'Forbidden', message: 'You may look at this module but not change it.' });
                    }
                    return next();
                }
            } catch (_) { /* fall through to 404 */ }
            return res.status(404).json({ error: 'Not found' });
            });
        };
    }

    async function getGranted(moduleId) {
        const users = await run(
            `SELECT u.id, u.username, u.first_name, u.last_name
             FROM setup_module_access a JOIN setup_users u ON u.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'user' ORDER BY u.first_name, u.last_name, u.username`,
            [moduleId]
        );
        const groups = await run(
            `SELECT g.id, g.group_name
             FROM setup_module_access a JOIN setup_groups g ON g.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'group' ORDER BY g.group_name`,
            [moduleId]
        );
        let roles = [];
        try {
            roles = await run(
                `SELECT r.id, r.role FROM setup_module_access_roles a JOIN setup_roles r ON r.id = a.role_id
                 WHERE a.module_id = ? ORDER BY r.role`,
                [moduleId]
            );
        } catch (_) { /* setup_module_access_roles not applied yet */ }
        return {
            users: users.map((u) => ({ id: Number(u.id), name: `${u.first_name} ${u.last_name}`.trim() || u.username })),
            groups: groups.map((g) => ({ id: Number(g.id), name: g.group_name })),
            roles: roles.map((r) => ({ id: Number(r.id), name: r.role }))
        };
    }

    // Every role that exists, for the editor's "Available" list.
    async function listRoles() {
        const rows = await run('SELECT id, role FROM setup_roles ORDER BY role');
        return rows.map((r) => ({ id: Number(r.id), name: r.role }));
    }

    // The always-allowed roles among these role ids. Their access is fixed, so a save may not name them.
    async function lockedRolesAmong(roleIds) {
        if (!roleIds.length) return [];
        const locked = getLockedRoles();
        return (await listRoles()).filter((r) => roleIds.includes(r.id) && locked.includes(r.name)).map((r) => r.name);
    }

    // Who is granted each module - same {users,groups,roles} shape as getGranted(), just
    // grouped by module_id across every module in one pass, for the Modules/Access tabs'
    // always-visible summary (no click needed to see who).
    async function getSummary() {
        const summary = {};
        const entryFor = (moduleId) => {
            if (!summary[moduleId]) summary[moduleId] = { users: [], groups: [], roles: [] };
            return summary[moduleId];
        };
        const users = await run(
            `SELECT a.module_id, u.id, u.username, u.first_name, u.last_name
             FROM setup_module_access a JOIN setup_users u ON u.id = a.subject_id
             WHERE a.subject_type = 'user' ORDER BY u.first_name, u.last_name, u.username`
        );
        for (const u of users) {
            entryFor(u.module_id).users.push({ id: Number(u.id), name: `${u.first_name} ${u.last_name}`.trim() || u.username });
        }
        const groups = await run(
            `SELECT a.module_id, g.id, g.group_name
             FROM setup_module_access a JOIN setup_groups g ON g.id = a.subject_id
             WHERE a.subject_type = 'group' ORDER BY g.group_name`
        );
        for (const g of groups) {
            entryFor(g.module_id).groups.push({ id: Number(g.id), name: g.group_name });
        }
        try {
            const roleRows = await run(
                `SELECT a.module_id, r.id, r.role FROM setup_module_access_roles a JOIN setup_roles r ON r.id = a.role_id
                 ORDER BY r.role`
            );
            for (const r of roleRows) {
                entryFor(r.module_id).roles.push({ id: Number(r.id), name: r.role });
            }
        } catch (_) { /* setup_module_access_roles not applied yet */ }
        return summary;
    }

    // Ids in the request that no longer exist (deleted between loading the editor and saving).
    async function findMissingSubjects({ userIds = [], groupIds = [], roleIds = [] }) {
        const missing = { users: [], groups: [], roles: [] };
        const check = async (table, ids, key) => {
            const unique = [...new Set(ids)];
            if (!unique.length) return;
            const found = await run(`SELECT id FROM ${table} WHERE id IN (${unique.map(() => '?').join(',')})`, unique);
            const have = new Set(found.map((r) => Number(r.id)));
            missing[key] = unique.filter((id) => !have.has(id));
        };
        await check('setup_users', userIds, 'users');
        await check('setup_groups', groupIds, 'groups');
        await check('setup_roles', roleIds, 'roles');
        return missing;
    }

    // Where one grant is kept. pageKey null = the module itself.
    function grantRow({ moduleId, pageKey, subjectType, subjectId }) {
        const columns = ['module_id'];
        const values = [moduleId];
        if (pageKey) { columns.push('page_key'); values.push(pageKey); }
        if (subjectType === 'everyone') return { table: 'setup_module_page_default', columns, values };
        const base = pageKey ? 'setup_module_page_access' : 'setup_module_access';
        if (subjectType === 'role') return { table: `${base}_roles`, columns: [...columns, 'role_id'], values: [...values, subjectId] };
        return { table: base, columns: [...columns, 'subject_type', 'subject_id'], values: [...values, subjectType, subjectId] };
    }

    // One change: { moduleId, pageKey, subjectType: user | group | role | everyone, subjectId, level }. For a page,
    // level is none | read | write, or null to take the grant away (the person has what they inherit again). For the
    // module itself (no pageKey) 'write' grants it and null takes it away. -> true when something changed
    async function applyOne(conn, change, by) {
        const { moduleId, pageKey, subjectType, subjectId, level } = change;
        const { table, columns, values } = grantRow(change);
        const where = columns.map((c) => `${c} = ?`).join(' AND ');
        const rows = await conn.query(`SELECT ${pageKey ? 'level' : '1'} AS value FROM ${table} WHERE ${where} FOR UPDATE`, values);
        const before = rows.length ? (pageKey ? rows[0].value : 'write') : null;
        if (before === level) return false;
        if (level === null) {
            await conn.query(`DELETE FROM ${table} WHERE ${where}`, values);
        } else {
            const all = pageKey ? [...columns, 'level'] : columns;
            await conn.query(
                `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})${pageKey ? ' ON DUPLICATE KEY UPDATE level = VALUES(level)' : ''}`,
                pageKey ? [...values, level] : values);
        }
        await conn.query(
            `INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, page_key, subject_type, subject_id, old_value, new_value)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [(by && by.id) || null, (by && by.username) || null, moduleId, pageKey || null, subjectType, subjectType === 'everyone' ? null : subjectId, before, level]);
        return true;
    }

    // Before a page's first grant, write down what everyone else has now, so that the grant changes only the one it names.
    async function keepEveryoneElse(conn, change, by) {
        const { moduleId, pageKey } = change;
        const open = startingLevel(moduleId, pageKey);
        if (open === 'none') return;   // "nothing once the page has a grant" already says it
        const found = await conn.query(
            `SELECT 1 FROM setup_module_page_default WHERE module_id = ? AND page_key = ?
             UNION ALL SELECT 1 FROM setup_module_page_access WHERE module_id = ? AND page_key = ?
             UNION ALL SELECT 1 FROM setup_module_page_access_roles WHERE module_id = ? AND page_key = ? LIMIT 1`,
            [moduleId, pageKey, moduleId, pageKey, moduleId, pageKey]);
        if (found.length) return;
        await applyOne(conn, { moduleId, pageKey, subjectType: 'everyone', subjectId: null, level: open }, by);
    }

    // All or nothing. The caller has checked that modules, pages, subjects and levels exist (the route does).
    // keepOthers: a page grant must not change what anyone else has (a tick for one person in Resources); without it,
    // the first grant on an open page limits the page to what is granted (the Setup editor). -> how many changed
    async function applyGrants(changes, { by, keepOthers = false } = {}) {
        let conn;
        let changed = 0;
        try {
            conn = await pool.getConnection();
            await conn.beginTransaction();
            for (const change of changes) {
                if (keepOthers && change.pageKey && change.subjectType !== 'everyone' && change.level !== null) {
                    await keepEveryoneElse(conn, change, by);
                }
                if (await applyOne(conn, change, by)) changed += 1;
            }
            await conn.commit();
            return changed;
        } catch (err) {
            if (conn) { try { await conn.rollback(); } catch (_) {} }
            throw err;
        } finally {
            if (conn) conn.release();
            invalidate();
        }
    }

    // Also drops every page-level grant for this module (setup_module_page_access
    // has no FK to anything module-related - modules live outside this database -
    // so this is the one place that cleanup has to happen explicitly).
    async function deleteRules(moduleId) {
        try {
            await run('DELETE FROM setup_module_access WHERE module_id = ?', [moduleId]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        try {
            await run('DELETE FROM setup_module_access_roles WHERE module_id = ?', [moduleId]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        try {
            await run('DELETE FROM setup_module_page_access WHERE module_id = ?', [moduleId]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        try {
            await run('DELETE FROM setup_module_page_access_roles WHERE module_id = ?', [moduleId]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        for (const table of ['setup_module_page_default', 'setup_module_levels']) {
            try {
                await run(`DELETE FROM ${table} WHERE module_id = ?`, [moduleId]);
            } catch (_) { /* table not applied yet - nothing to delete */ }
        }
        invalidate();
    }

    return {
        canAccess, canActFor, isRestricted, filterModulesFor, anonymousModules, visiblePages, moduleAccessGate, getLockedRoles,
        getGranted, listRoles, lockedRolesAmong, getSummary, findMissingSubjects, applyGrants, deleteRules, invalidate,
        canAccessPage, describePage, pageLevel, pageLevelsFor, allowedPagesFor, mayChange, requirePage, getGrantedPage, getPageSummary, deletePageRules
    };
}

module.exports = { createModuleAccessService, isPublicModuleRead, isSecretUrlModuleRead, ...createModuleAccessService() };
