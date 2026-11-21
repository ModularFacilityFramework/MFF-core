// Backend-side "give a module the full user list" - deliberately simpler
// than GET /users (setup/routes/userRoutes.js), which also handles
// pagination/search/sort for the admin-facing table UI. A module's own
// backend code asking coreApi.listUsers() almost never needs that - if a
// real need for paginated/filtered access from module backend code ever
// shows up, extend this then, rather than duplicating that whole query
// builder speculatively now.
const { isPiPosition } = require('./jobPositionsService');

async function getAllUsers(pool) {
    const conn = await pool.getConnection();
    try {
        // Sorted for drop-downs: first name, then last name, then username (case-insensitive collation).
        const rows = await conn.query(
            `SELECT u.id, u.username, u.email, u.first_name, u.last_name, u.status, u.account_type, u.registration_pending, u.group_id,
                    jp.name AS job_position
             FROM setup_users u LEFT JOIN setup_job_positions jp ON jp.id = u.job_position_id
             ORDER BY u.first_name, u.last_name, u.username, u.id`
        );
        // is_pi: the job position is "PI" (see jobPositionsService.isPiPosition)
        const users = rows.map((u) => ({ ...u, is_pi: isPiPosition(u.job_position) }));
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
