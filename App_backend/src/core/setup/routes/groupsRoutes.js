const express = require('express');
const router = express.Router();
const pool = require('../../config/database');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const cache = require('../../services/cache');
const { setGroupPis, listGroupPis, getGroupPis, PiError } = require('../../services/groupPisService');
const { isPiPosition } = require('../../services/jobPositionsService');

// GET /groups - Get all groups
router.get('/', authenticateToken, async (req, res) => {
    const cacheKey = 'groups:all';
    // E-mail addresses go only to the roles that look after users and groups.
    const staff = (req.user.roles || []).some((role) => ['developer', 'administrator', 'facility_manager', 'facility_staff'].includes(role));
    const shown = (list) => (staff ? list : list.map(({ pi_email: _e, pis, ...g }) => ({ ...g, pi_email: null, pis: (pis || []).map(({ email: _m, ...pi }) => pi) })));
    const cached = cache.get(cacheKey);
    if (cached) return res.json(shown(cached));

    try {
        const conn = await pool.getConnection();
        const groups = await conn.query(`
            SELECT g.id, g.group_name, g.pi_name, g.pi_email, g.created_at, g.archived_at,
                   (SELECT COUNT(*) FROM setup_users u WHERE u.group_id = g.id) AS member_count,
                   (SELECT MAX(u.last_login) FROM setup_users u WHERE u.group_id = g.id) AS last_login
            FROM setup_groups g
            ORDER BY g.group_name ASC
        `);
        conn.release();

        // PIs are users (setup_group_pis). pi_name/pi_email are derived live from the primary one; a group with no
        // linked PI keeps its free text.
        const pisByGroup = await listGroupPis(pool);
        groups.forEach((g) => {
            g.pis = pisByGroup[g.id] || [];
            const primary = g.pis.find((p) => p.is_primary);
            if (primary) { g.pi_name = primary.name; g.pi_email = primary.email; }
        });

        cache.set(cacheKey, groups, 60000);
        res.json(shown(groups));
    } catch (err) {
        console.error('Error fetching groups:', err);
        res.status(500).json({ error: 'Failed to fetch groups' });
    }
});

// GET /groups/pi-candidates - every user (login or not) that could be shown as a group's PI, sorted by first name then
// last name. `is_pi` marks the ones whose job position is "PI": only those are OFFERED for a new PI (the Groups page
// filters on it), while a user already linked as a PI stays visible by name even if their position is not PI.
router.get('/pi-candidates', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager', 'facility_staff']), async (req, res) => {
    try {
        const rows = await pool.query(
            `SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.account_type, u.status, jp.name AS job_position
             FROM setup_users u LEFT JOIN setup_job_positions jp ON jp.id = u.job_position_id
             ORDER BY u.first_name, u.last_name, u.username`);
        res.json(rows.map((u) => ({
            id: u.id, username: u.username, first_name: u.first_name, last_name: u.last_name, email: u.email,
            account_type: u.account_type, status: u.status, job_position: u.job_position || null,
            is_pi: isPiPosition(u.job_position),
            name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username
        })));
    } catch (err) {
        console.error('Error fetching PI candidates:', err);
        res.status(500).json({ error: 'Failed to fetch users' });
    }
});

// POST /groups - Create a new group
router.post('/', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager']), async (req, res) => {
    const { group_name, pi_name, pi_email, pis } = req.body;

    if (!group_name || !String(group_name).trim()) {
        return res.status(400).json({ error: 'Group name is required' });
    }
    if (pis !== undefined && !Array.isArray(pis)) {
        return res.status(400).json({ error: 'pis must be a list of { user_id, is_primary }' });
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const result = await conn.query(
            'INSERT INTO setup_groups (group_name, pi_name, pi_email) VALUES (?, ?, ?)',
            [String(group_name).trim(), pi_name || null, pi_email || null]
        );
        conn.release();
        conn = null;
        let storedPis = [];
        if (Array.isArray(pis) && pis.length > 0) {
            try {
                storedPis = await setGroupPis(pool, result.insertId, pis);
                if (storedPis.length !== pis.length) throw new Error(`Stored ${storedPis.length} of ${pis.length} PIs`);
            } catch (err) {
                await pool.query('DELETE FROM setup_groups WHERE id = ?', [result.insertId]);   // no half-created group
                throw err;
            }
        }

        cache.del('groups:all');
        res.status(201).json({ id: result.insertId, message: 'Group created successfully', pis: storedPis });
    } catch (err) {
        if (conn) conn.release();
        if (err instanceof PiError) return res.status(err.status).json({ error: err.message });
        console.error('Error creating group:', err);
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'Group name already exists' });
        }
        res.status(500).json({ error: 'Failed to create group' });
    }
});

// PUT /groups/:id - Update a group
router.put('/:id', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager']), async (req, res) => {
    const { id } = req.params;
    const { group_name, pi_name, pi_email, pis } = req.body;

    if (!group_name || !String(group_name).trim()) {
        return res.status(400).json({ error: 'Group name is required' });
    }
    if (pis !== undefined && !Array.isArray(pis)) {
        return res.status(400).json({ error: 'pis must be a list of { user_id, is_primary }' });
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const found = await conn.query('SELECT id FROM setup_groups WHERE id = ?', [id]);
        if (found.length === 0) { conn.release(); conn = null; return res.status(404).json({ error: 'Group not found' }); }
        await conn.query('UPDATE setup_groups SET group_name = ? WHERE id = ?', [String(group_name).trim(), id]);
        // Free-text PI is only for a group with no linked PI; once PIs are linked they are the source of truth.
        const linked = await conn.query('SELECT 1 FROM setup_group_pis WHERE group_id = ? LIMIT 1', [id]);
        if (linked.length === 0 && (pi_name !== undefined || pi_email !== undefined)) {
            await conn.query('UPDATE setup_groups SET pi_name = ?, pi_email = ? WHERE id = ?', [pi_name || null, pi_email || null, id]);
        }
        conn.release();
        conn = null;
        let storedPis;
        if (Array.isArray(pis)) {
            storedPis = await setGroupPis(pool, Number(id), pis);   // [] clears the linked PIs
            // Never a silent success: what we report as stored is what is in the table.
            if (storedPis.length !== pis.length) throw new Error(`Stored ${storedPis.length} of ${pis.length} PIs`);
        } else {
            storedPis = await getGroupPis(pool, Number(id));
        }

        cache.del('groups:all');
        res.json({ message: 'Group updated successfully', pis: storedPis });
    } catch (err) {
        if (conn) conn.release();
        if (err instanceof PiError) return res.status(err.status).json({ error: err.message });
        console.error('Error updating group:', err);
        if (err.code === 'ER_DUP_ENTRY') {
            return res.status(409).json({ error: 'Group name already exists' });
        }
        res.status(500).json({ error: 'Failed to update group' });
    }
});

// PATCH /groups/:id/archive - Archive a group
router.patch('/:id/archive', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager']), async (req, res) => {
    const { id } = req.params;

    try {
        const conn = await pool.getConnection();
        await conn.query('UPDATE setup_groups SET archived_at = NOW() WHERE id = ?', [id]);
        conn.release();

        cache.del('groups:all');
        res.json({ message: 'Group archived successfully' });
    } catch (err) {
        console.error('Error archiving group:', err);
        res.status(500).json({ error: 'Failed to archive group' });
    }
});

// PATCH /groups/:id/restore - Restore an archived group
router.patch('/:id/restore', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager']), async (req, res) => {
    const { id } = req.params;

    try {
        const conn = await pool.getConnection();
        await conn.query('UPDATE setup_groups SET archived_at = NULL WHERE id = ?', [id]);
        conn.release();

        cache.del('groups:all');
        res.json({ message: 'Group restored successfully' });
    } catch (err) {
        console.error('Error restoring group:', err);
        res.status(500).json({ error: 'Failed to restore group' });
    }
});

// DELETE /groups/:id - Delete a group
router.delete('/:id', authenticateToken, checkRole(['developer', 'facility_manager']), async (req, res) => {
    const { id } = req.params;

    try {
        const conn = await pool.getConnection();
        await conn.query('DELETE FROM setup_groups WHERE id = ?', [id]);
        conn.release();

        cache.del('groups:all');
        res.json({ message: 'Group deleted successfully' });
    } catch (err) {
        console.error('Error deleting group:', err);
        res.status(500).json({ error: 'Failed to delete group' });
    }
});

module.exports = router;
