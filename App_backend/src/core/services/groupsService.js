// Read-only group list for modules: coreApi.listGroups(). A module must not run raw SQL on setup_groups.
// Every group, archived ones included and marked (archived_at is a Date, or null for an active group),
// ordered by name. id is a plain number (the pool is configured with bigIntAsNumber).
async function listGroups(pool) {
    const rows = await pool.query('SELECT id, group_name, archived_at FROM setup_groups ORDER BY group_name, id');
    return rows.map((r) => ({ id: Number(r.id), group_name: r.group_name, archived_at: r.archived_at || null }));
}

module.exports = { listGroups };
