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

module.exports = { getAllRoles, getRolesForUser };
