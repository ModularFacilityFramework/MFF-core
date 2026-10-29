// Who may see/use an installed module. Rules live in setup_module_access:
//   - a module with no rows is open to everyone (so nothing locks anyone out on upgrade)
//   - once it has any row, only the listed users, users whose group (setup_users.group_id)
//     is listed, and developers/administrators can see it
// Enforced in two places that both come through here: moduleLoader.js mounts
// moduleAccessGate() in front of every module's router (the real boundary), and
// GET /api/modules filters the list per caller so the frontend never renders an entry
// for a module the user cannot use. See docs/MFF-Core_module-access.md.
const pool = require('../config/database');
const config = require('../config/app');

const ALWAYS_ALLOWED_ROLES = ['developer', 'administrator'];
const FAILURE_RETRY_MS = 60 * 1000;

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
    const superuserRole = () => (deps.superuserRole !== undefined ? deps.superuserRole : config.superuserRole);

    let cache = null;          // Map<moduleId, { users:Set<number>, groups:Set<number> }>
    let failedUntil = 0;
    let warned = false;

    function invalidate() {
        cache = null;
        failedUntil = 0;
    }

    async function loadRules() {
        if (cache) return cache;
        // Table not there yet (core schema not re-applied after upgrading): behave as
        // "no restrictions" and retry later instead of failing every module request.
        if (now() < failedUntil) return new Map();
        try {
            const rows = await run('SELECT module_id, subject_type, subject_id FROM setup_module_access');
            const map = new Map();
            for (const r of rows) {
                if (!map.has(r.module_id)) map.set(r.module_id, { users: new Set(), groups: new Set() });
                const entry = map.get(r.module_id);
                (r.subject_type === 'group' ? entry.groups : entry.users).add(Number(r.subject_id));
            }
            cache = map;
            return map;
        } catch (err) {
            failedUntil = now() + FAILURE_RETRY_MS;
            if (!warned) {
                warned = true;
                console.warn(`Module access rules unavailable (${err.message}) - all modules treated as unrestricted. Run Preferences -> Database -> Apply Schema.`);
            }
            return new Map();
        }
    }

    function isPrivileged(user) {
        const roles = (user && user.roles) || [];
        const su = superuserRole();
        return roles.some((r) => ALWAYS_ALLOWED_ROLES.includes(r) || (su && r === su));
    }

    function allowedBy(rules, user) {
        if (!rules || (rules.users.size === 0 && rules.groups.size === 0)) return true;
        if (!user) return false;
        if (isPrivileged(user)) return true;
        if (rules.users.has(Number(user.id))) return true;
        if (user.group_id !== null && user.group_id !== undefined && rules.groups.has(Number(user.group_id))) return true;
        return false;
    }

    async function isRestricted(moduleId) {
        const rules = (await loadRules()).get(moduleId);
        return !!rules && (rules.users.size > 0 || rules.groups.size > 0);
    }

    async function canAccess(user, moduleId) {
        return allowedBy((await loadRules()).get(moduleId), user);
    }

    async function filterModulesFor(user, modules) {
        const rules = await loadRules();
        return modules.filter((m) => allowedBy(rules.get(m.id), user));
    }

    // Express middleware mounted in front of a module's router. An unrestricted module
    // passes straight through (its own public routes keep working). A restricted one
    // requires a login and answers 404 - not 403 - to someone without access, so the
    // module simply does not exist for them.
    function moduleAccessGate(moduleId, authenticate) {
        return async (req, res, next) => {
            let restricted = false;
            try {
                restricted = await isRestricted(moduleId);
            } catch (_) {
                restricted = false;
            }
            if (!restricted) return next();
            return authenticate(req, res, async () => {
                try {
                    if (await canAccess(req.user, moduleId)) return next();
                } catch (_) { /* fall through to 404 */ }
                return res.status(404).json({ error: 'Not found' });
            });
        };
    }

    async function getGranted(moduleId) {
        const users = await run(
            `SELECT u.id, u.username, u.first_name, u.last_name
             FROM setup_module_access a JOIN setup_users u ON u.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'user' ORDER BY u.first_name, u.last_name`,
            [moduleId]
        );
        const groups = await run(
            `SELECT g.id, g.group_name
             FROM setup_module_access a JOIN setup_groups g ON g.id = a.subject_id
             WHERE a.module_id = ? AND a.subject_type = 'group' ORDER BY g.group_name`,
            [moduleId]
        );
        return {
            users: users.map((u) => ({ id: Number(u.id), name: `${u.first_name} ${u.last_name}`.trim() || u.username })),
            groups: groups.map((g) => ({ id: Number(g.id), name: g.group_name }))
        };
    }

    async function getSummary() {
        const rows = await run(
            'SELECT module_id, subject_type, COUNT(*) AS n FROM setup_module_access GROUP BY module_id, subject_type'
        );
        const summary = {};
        for (const r of rows) {
            if (!summary[r.module_id]) summary[r.module_id] = { users: 0, groups: 0 };
            summary[r.module_id][r.subject_type === 'group' ? 'groups' : 'users'] = Number(r.n);
        }
        return summary;
    }

    // Ids in the request that no longer exist (deleted between loading the editor and saving).
    async function findMissingSubjects({ userIds = [], groupIds = [] }) {
        const missing = { users: [], groups: [] };
        const check = async (table, ids, key) => {
            const unique = [...new Set(ids)];
            if (!unique.length) return;
            const found = await run(`SELECT id FROM ${table} WHERE id IN (${unique.map(() => '?').join(',')})`, unique);
            const have = new Set(found.map((r) => Number(r.id)));
            missing[key] = unique.filter((id) => !have.has(id));
        };
        await check('setup_users', userIds, 'users');
        await check('setup_groups', groupIds, 'groups');
        return missing;
    }

    // Replaces the module's whole rule set atomically.
    async function setRules(moduleId, { userIds = [], groupIds = [] }) {
        let conn;
        try {
            conn = await pool.getConnection();
            await conn.beginTransaction();
            await conn.query('DELETE FROM setup_module_access WHERE module_id = ?', [moduleId]);
            for (const id of new Set(userIds.map(Number))) {
                await conn.query('INSERT INTO setup_module_access (module_id, subject_type, subject_id) VALUES (?, ?, ?)', [moduleId, 'user', id]);
            }
            for (const id of new Set(groupIds.map(Number))) {
                await conn.query('INSERT INTO setup_module_access (module_id, subject_type, subject_id) VALUES (?, ?, ?)', [moduleId, 'group', id]);
            }
            await conn.commit();
        } catch (err) {
            if (conn) { try { await conn.rollback(); } catch (_) {} }
            throw err;
        } finally {
            if (conn) conn.release();
            invalidate();
        }
    }

    async function deleteRules(moduleId) {
        try {
            await run('DELETE FROM setup_module_access WHERE module_id = ?', [moduleId]);
        } catch (_) { /* table not applied yet - nothing to delete */ }
        invalidate();
    }

    return {
        canAccess, isRestricted, filterModulesFor, moduleAccessGate,
        getGranted, getSummary, findMissingSubjects, setRules, deleteRules, invalidate
    };
}

module.exports = { createModuleAccessService, ...createModuleAccessService() };
