const express = require('express');
const router = express.Router();
const { authenticateToken, checkRole } = require('../middleware/auth');
const pool = require('../config/database');

// Get all announcements (public - for display)
router.get('/', async (req, res) => {
    let conn;
    try {
        conn = await pool.getConnection();
        const announcements = await conn.query(
            `SELECT a.*, f.file_name, f.file_path
             FROM core_announcements a
             LEFT JOIN core_file_uploads f ON a.image_file_id = f.id
             WHERE a.status = 'active'
             ORDER BY a.weight DESC, a.created_at DESC`
        );
        res.json(announcements);
    } catch (err) {
        console.error('Error fetching announcements:', err);
        res.status(500).json({ error: 'Failed to fetch announcements' });
    } finally {
        if (conn) conn.release();
    }
});

// Get all announcements including suspended (for management)
router.get('/all', authenticateToken, checkRole(['administrator']), async (req, res) => {
    let conn;
    try {
        conn = await pool.getConnection();
        const announcements = await conn.query(
            `SELECT a.*, f.file_name, f.file_path
             FROM core_announcements a
             LEFT JOIN core_file_uploads f ON a.image_file_id = f.id
             ORDER BY a.weight DESC, a.created_at DESC`
        );
        res.json(announcements);
    } catch (err) {
        console.error('Error fetching all announcements:', err);
        res.status(500).json({ error: 'Failed to fetch announcements' });
    } finally {
        if (conn) conn.release();
    }
});

// Create announcement
router.post('/', authenticateToken, checkRole(['administrator']), async (req, res) => {
    let conn;
    try {
        const { title, content, image_file_id, weight, status } = req.body;

        if (!title || !content) {
            return res.status(400).json({ error: 'Title and content are required' });
        }

        conn = await pool.getConnection();
        const result = await conn.query(
            `INSERT INTO core_announcements (title, content, image_file_id, weight, status)
             VALUES (?, ?, ?, ?, ?)`,
            [title, content, image_file_id || null, weight || 5, status || 'active']
        );

        res.json({ success: true, id: result.insertId });
    } catch (err) {
        console.error('Error creating announcement:', err);
        res.status(500).json({ error: 'Failed to create announcement' });
    } finally {
        if (conn) conn.release();
    }
});

// Update announcement
router.put('/:id', authenticateToken, checkRole(['administrator']), async (req, res) => {
    let conn;
    try {
        const { id } = req.params;
        const { title, content, image_file_id, weight, status } = req.body;

        conn = await pool.getConnection();
        await conn.query(
            `UPDATE core_announcements
             SET title = ?, content = ?, image_file_id = ?, weight = ?, status = ?
             WHERE id = ?`,
            [title, content, image_file_id || null, weight, status, id]
        );

        res.json({ success: true });
    } catch (err) {
        console.error('Error updating announcement:', err);
        res.status(500).json({ error: 'Failed to update announcement' });
    } finally {
        if (conn) conn.release();
    }
});

// Delete announcement
router.delete('/:id', authenticateToken, checkRole(['administrator']), async (req, res) => {
    let conn;
    try {
        const { id } = req.params;

        conn = await pool.getConnection();
        await conn.query('DELETE FROM core_announcements WHERE id = ?', [id]);

        res.json({ success: true });
    } catch (err) {
        console.error('Error deleting announcement:', err);
        res.status(500).json({ error: 'Failed to delete announcement' });
    } finally {
        if (conn) conn.release();
    }
});

module.exports = router;
