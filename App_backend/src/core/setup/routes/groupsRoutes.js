const express = require('express');
const router = express.Router();
const pool = require('../../config/database');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const cache = require('../../services/cache');

// GET /groups - Get all groups
router.get('/', authenticateToken, async (req, res) => {
    const cacheKey = 'groups:all';
    const cached = cache.get(cacheKey);
    if (cached) return res.json(cached);

    try {
        const conn = await pool.getConnection();
        const groups = await conn.query(`
            SELECT id, group_name, pi_name, pi_email, created_at, archived_at
            FROM setup_groups
            ORDER BY group_name ASC
        `);
        conn.release();

        cache.set(cacheKey, groups, 60000);
        res.json(groups);
    } catch (err) {
        console.error('Error fetching groups:', err);
        res.status(500).json({ error: 'Failed to fetch groups' });
    }
});

// POST /groups - Create a new group
router.post('/', authenticateToken, checkRole(['developer', 'administrator', 'facility_manager']), async (req, res) => {
    const { group_name, pi_name, pi_email } = req.body;

    if (!group_name || !pi_name || !pi_email) {
        return res.status(400).json({ error: 'Group name, PI name, and PI email are required' });
    }

    try {
        const conn = await pool.getConnection();
        const result = await conn.query(
            'INSERT INTO setup_groups (group_name, pi_name, pi_email) VALUES (?, ?, ?)',
            [group_name, pi_name, pi_email]
        );
        conn.release();

        cache.del('groups:all');
        res.status(201).json({ id: result.insertId, message: 'Group created successfully' });
    } catch (err) {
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
    const { group_name, pi_name, pi_email } = req.body;

    if (!group_name || !pi_name || !pi_email) {
        return res.status(400).json({ error: 'Group name, PI name, and PI email are required' });
    }

    try {
        const conn = await pool.getConnection();
        await conn.query(
            'UPDATE setup_groups SET group_name = ?, pi_name = ?, pi_email = ? WHERE id = ?',
            [group_name, pi_name, pi_email, id]
        );
        conn.release();

        cache.del('groups:all');
        res.json({ message: 'Group updated successfully' });
    } catch (err) {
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
