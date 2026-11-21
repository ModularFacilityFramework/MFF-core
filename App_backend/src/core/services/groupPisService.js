// Principal investigators of a group (setup_group_pis): a group has any number of PIs, each a real user, exactly one
// of them primary (same model as the original app's group_pis). This table is the single source of truth.
//
// setup_groups.pi_name / pi_email are kept ONLY as a derived copy of the primary PI (so raw-SQL readers and older
// code keep working). GET /groups never reads them for a group that has linked PIs - it derives the values live from
// the primary - and every write below (and the startup repair) refreshes the copy. A group with no linked PI keeps
// whatever free text it already had (nothing is lost on an existing deployment).

const fullName = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim();

async function ensureGroupPisSchema(pool) {
    const conn = await pool.getConnection();
    try {
        const existed = (await conn.query(
            "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'setup_group_pis'")).length > 0;
        if (!existed) {
            await conn.query(`CREATE TABLE IF NOT EXISTS setup_group_pis (
              group_id BIGINT NOT NULL,
              user_id BIGINT NOT NULL,
              is_primary TINYINT(1) NOT NULL DEFAULT 0,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              PRIMARY KEY (group_id, user_id),
              KEY idx_group_pis_user (user_id),
              CONSTRAINT fk_group_pis_group FOREIGN KEY (group_id) REFERENCES setup_groups(id) ON DELETE CASCADE,
              CONSTRAINT fk_group_pis_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        }
        // A group that predates this table: its free-text PI email that matches a user becomes that user's link (primary).
        const r = await conn.query(`INSERT INTO setup_group_pis (group_id, user_id, is_primary)
            SELECT g.id, MIN(u.id), 1 FROM setup_groups g JOIN setup_users u ON LOWER(u.email) = LOWER(TRIM(g.pi_email))
            WHERE g.pi_email IS NOT NULL AND g.pi_email <> ''
              AND NOT EXISTS (SELECT 1 FROM setup_group_pis p WHERE p.group_id = g.id)
            GROUP BY g.id`);
        const repaired = await normalizePrimaries(conn);
        return { created: !existed, backfilled: Number(r.affectedRows || 0), repaired };
    } finally {
        conn.release();
    }
}

// Every group with PIs has exactly one primary: promote the earliest-linked PI where none is left (e.g. the primary's
// user was deleted), then refresh the derived pi_name/pi_email copy. Returns how many groups were promoted.
async function normalizePrimaries(conn) {
    const r = await conn.query(`UPDATE setup_group_pis p JOIN (
            SELECT p2.group_id, MIN(p2.user_id) AS uid FROM setup_group_pis p2
            WHERE NOT EXISTS (SELECT 1 FROM setup_group_pis x WHERE x.group_id = p2.group_id AND x.is_primary = 1)
            GROUP BY p2.group_id) t ON t.group_id = p.group_id AND t.uid = p.user_id
        SET p.is_primary = 1`);
    await conn.query(`UPDATE setup_groups g JOIN setup_group_pis p ON p.group_id = g.id AND p.is_primary = 1
        JOIN setup_users u ON u.id = p.user_id
        SET g.pi_name = TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))), g.pi_email = u.email`);
    return Number(r.affectedRows || 0);
}

class PiError extends Error {
    constructor(message) { super(message); this.status = 400; }
}

// Replace a group's PIs. pis = [{ user_id, is_primary }]. Rules: every user must exist, no user twice, and a
// non-empty list has exactly one primary (none flagged -> the first is primary; several flagged -> rejected).
async function setGroupPis(pool, groupId, pis) {
    if (!Array.isArray(pis)) throw new PiError('pis must be a list');
    const ids = pis.map((p) => Number(p && p.user_id));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new PiError('Every PI needs a valid user_id');
    if (new Set(ids).size !== ids.length) throw new PiError('A user can be a PI of a group only once');
    const flagged = pis.filter((p) => p.is_primary === true || p.is_primary === 1 || p.is_primary === '1').length;
    if (pis.length > 0 && flagged > 1) throw new PiError('A group can have only one primary PI');

    const conn = await pool.getConnection();
    try {
        const group = await conn.query('SELECT id FROM setup_groups WHERE id = ?', [groupId]);
        if (group.length === 0) { const e = new PiError('Group not found'); e.status = 404; throw e; }
        if (ids.length > 0) {
            const found = await conn.query(`SELECT id FROM setup_users WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
            if (found.length !== ids.length) throw new PiError('A PI user does not exist');
        }
        await conn.beginTransaction();
        try {
            await conn.query('DELETE FROM setup_group_pis WHERE group_id = ?', [groupId]);
            for (let i = 0; i < pis.length; i++) {
                const primary = flagged === 1 ? (pis[i].is_primary === true || pis[i].is_primary === 1 || pis[i].is_primary === '1') : i === 0;
                await conn.query('INSERT INTO setup_group_pis (group_id, user_id, is_primary) VALUES (?, ?, ?)', [groupId, ids[i], primary ? 1 : 0]);
            }
            await normalizePrimaries(conn);
            await conn.commit();
        } catch (err) {
            await conn.rollback();
            throw err;
        }
        return getGroupPis(pool, groupId);
    } finally {
        conn.release();
    }
}

const PI_SELECT = `SELECT p.group_id, p.user_id, p.is_primary, u.username, u.first_name, u.last_name, u.email
    FROM setup_group_pis p JOIN setup_users u ON u.id = p.user_id`;
const shape = (r) => ({
    group_id: r.group_id, user_id: r.user_id, is_primary: !!r.is_primary,
    username: r.username, first_name: r.first_name, last_name: r.last_name, name: fullName(r), email: r.email
});

// A group's PIs, primary first. coreApi.getGroupPis(groupId).
async function getGroupPis(pool, groupId) {
    const rows = await pool.query(`${PI_SELECT} WHERE p.group_id = ? ORDER BY p.is_primary DESC, u.first_name, u.last_name, u.username`, [groupId]);
    return rows.map(shape);
}

// Every group's PIs as { [groupId]: [pi, ...] }, primary first. coreApi.listGroupPis().
async function listGroupPis(pool) {
    const rows = await pool.query(`${PI_SELECT} ORDER BY p.group_id, p.is_primary DESC, u.first_name, u.last_name, u.username`);
    const out = {};
    rows.forEach((r) => { (out[r.group_id] = out[r.group_id] || []).push(shape(r)); });
    return out;
}

module.exports = { ensureGroupPisSchema, normalizePrimaries, setGroupPis, getGroupPis, listGroupPis, PiError };
