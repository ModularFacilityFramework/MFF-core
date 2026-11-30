// Single source of truth for "what roles exist in this installation" - the
// setup_roles table itself. Used by GET /files/available-roles and by
// coreApi.listRoles(), so core's own frontend and a module both read the
// exact same list through the exact same query, never two copies that
// could silently diverge.
async function getAllRoles(pool) {
    const conn = await pool.getConnection();
    try {
        const rows = await conn.query('SELECT role FROM setup_roles ORDER BY role');
        return rows.map((r) => r.role);
    } finally {
        conn.release();
    }
}

// The role names (exactly as in setup_roles, i.e. the same strings getAllRoles returns)
// held by the user of the current request. Takes the request's req.user: if
// authenticateToken already put roles on it they are returned as-is (no query); if
// all it has is an id, the roles are read from the database. Always an array - [] for
// a user with none or no user at all, never undefined.
async function getRolesForUser(user, pool) {
    if (!user) return [];
    if (Array.isArray(user.roles)) return [...user.roles];
    if (user.id === undefined || user.id === null) return [];
    const conn = await pool.getConnection();
    try {
        const rows = await conn.query(
            `SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id
             WHERE ur.user_id = ? ORDER BY r.role`,
            [user.id]
        );
        return rows.map((r) => r.role);
    } finally {
        conn.release();
    }
}

// The role every registered/approved user holds unless an admin chooses another one. It is a REAL row in
// setup_user_roles (never a default drawn by a form or inferred from "no role"): the access system only
// sees stored rows, so a user shown as "Facility user" must actually have that row.
const DEFAULT_ROLE = 'facility_user';

// Gives the user the default role when - and only when - they hold no role at all. Takes a connection
// (so it can join a caller's own work). Returns true if a row was added.
async function ensureDefaultRole(conn, userId) {
    const has = await conn.query('SELECT 1 FROM setup_user_roles WHERE user_id = ? LIMIT 1', [userId]);
    if (has.length) return false;
    const res = await conn.query(
        'INSERT INTO setup_user_roles (user_id, role_id, assigned_at) SELECT ?, id, NOW() FROM setup_roles WHERE role = ?',
        [userId, DEFAULT_ROLE]
    );
    return Number(res && res.affectedRows) > 0;
}

// The stored role of exactly this name, or null. The database compares names without case, accents or trailing spaces,
// while core's own checks compare them exactly: "Developer" must never be found as "developer".
async function findRole(conn, name) {
    const rows = await conn.query('SELECT id, role FROM setup_roles WHERE role = ?', [name]);
    return rows.find((r) => r.role === name) || null;
}

// Makes `role` the user's one role (what the Users edit form shows and saves). Does nothing when that is
// already exactly their stored role set. Throws an Error with code 'UNKNOWN_ROLE' for a role that does
// not exist in setup_roles. Returns true when something was changed.
async function setUserRole(conn, userId, role) {
    const found = await findRole(conn, role);
    if (!found) {
        const err = new Error(`Role '${role}' does not exist`);
        err.code = 'UNKNOWN_ROLE';
        throw err;
    }
    const current = await conn.query(
        'SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ?',
        [userId]
    );
    if (current.length === 1 && current[0].role === role) return false;
    await conn.beginTransaction();
    try {
        await conn.query('DELETE FROM setup_user_roles WHERE user_id = ?', [userId]);
        await conn.query('INSERT INTO setup_user_roles (user_id, role_id, assigned_at) VALUES (?, ?, NOW())', [userId, found.id]);
        await conn.commit();
    } catch (err) {
        try { await conn.rollback(); } catch (_) { /* keep the original error */ }
        throw err;
    }
    return true;
}

// One-time repair, run at every startup (idempotent): every ACTIVE user with no role row gets the default
// role - the user list/edit form used to show "Facility user" for such users although nothing was stored,
// so that is what they were meant to have. Returns how many users were changed.
async function backfillDefaultRoles(pool) {
    const conn = await pool.getConnection();
    try {
        const res = await conn.query(
            `INSERT INTO setup_user_roles (user_id, role_id, assigned_at)
             SELECT u.id, r.id, NOW() FROM setup_users u JOIN setup_roles r ON r.role = ?
             WHERE u.status = 'active' AND NOT EXISTS (SELECT 1 FROM setup_user_roles ur WHERE ur.user_id = u.id)`,
            [DEFAULT_ROLE]
        );
        return Number(res && res.affectedRows) || 0;
    } finally {
        conn.release();
    }
}

module.exports = { getAllRoles, getRolesForUser, DEFAULT_ROLE, ensureDefaultRole, findRole, setUserRole, backfillDefaultRoles };
