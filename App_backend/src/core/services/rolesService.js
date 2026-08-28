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

module.exports = { getAllRoles };
