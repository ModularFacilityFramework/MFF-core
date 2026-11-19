// Backend-side "give a module the full user list" - deliberately simpler
// than GET /users (setup/routes/userRoutes.js), which also handles
// pagination/search/sort for the admin-facing table UI. A module's own
// backend code asking coreApi.listUsers() almost never needs that - if a
// real need for paginated/filtered access from module backend code ever
// shows up, extend this then, rather than duplicating that whole query
// builder speculatively now.
async function getAllUsers(pool) {
    const conn = await pool.getConnection();
    try {
        const users = await conn.query(
            'SELECT id, username, email, first_name, last_name, status, account_type, registration_pending, group_id FROM setup_users ORDER BY id'
        );
        if (users.length === 0) return users;

        // Same single-query, no-N+1 shape as userRoutes.js's GET /users.
        const ids = users.map((u) => u.id);
        const placeholders = ids.map(() => '?').join(',');
        const roleRows = await conn.query(
            `SELECT ur.user_id, r.role FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id WHERE ur.user_id IN (${placeholders})`,
            ids
        );
        const rolesByUser = roleRows.reduce((acc, r) => {
            if (!acc[r.user_id]) acc[r.user_id] = [];
            acc[r.user_id].push(r.role);
            return acc;
        }, {});

        return users.map((u) => ({ ...u, roles: rolesByUser[u.id] || [] }));
    } finally {
        conn.release();
    }
}

module.exports = { getAllUsers };
