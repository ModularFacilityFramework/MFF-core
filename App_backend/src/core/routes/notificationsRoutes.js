const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { param } = require('express-validator');

// GET /notifications (list latest, unread first)
router.get('/', authenticateToken, async (req, res) => {
  let conn; try {
    conn = await pool.getConnection();
    const rows = await conn.query(
      'SELECT id, type, payload_json, read_at, created_at FROM core_notifications WHERE user_id = ? ORDER BY (read_at IS NULL) DESC, created_at DESC LIMIT 100',
      [req.user.id]
    );
    res.json({ success: true, items: rows.map(r => ({ ...r, payload: JSON.parse(r.payload_json) })) });
  } catch (err) {
    console.error('notifications list error:', err);
    res.status(500).json({ success: false, message: 'Failed to load notifications' });
  } finally { if (conn) conn.release(); }
});

// POST /notifications/:id/read
router.post('/:id/read', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ success: false, message: 'id required' });
  let conn; try {
    conn = await pool.getConnection();
    await conn.query('UPDATE core_notifications SET read_at = NOW() WHERE id = ? AND user_id = ?', [id, req.user.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('notifications read error:', err);
    res.status(500).json({ success: false, message: 'Failed to mark as read' });
  } finally { if (conn) conn.release(); }
});

module.exports = router;
