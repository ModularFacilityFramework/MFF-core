const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { body, query, validationResult } = require('express-validator');

// GET /comments?entity=users|files&entityId=123
router.get('/', authenticateToken,
  query('entity').isString().notEmpty(),
  query('entityId').isInt({ min: 1 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
    const { entity, entityId } = req.query;
    let conn; try {
      conn = await pool.getConnection();
      const rows = await conn.query(
        'SELECT c.*, u.username FROM core_comments c JOIN setup_users u ON c.user_id = u.id WHERE entity_type = ? AND entity_id = ? AND is_deleted = 0 ORDER BY created_at DESC',
        [String(entity), Number(entityId)]
      );
      res.json({ success: true, items: rows });
    } catch (err) {
      console.error('comments list error:', err);
      res.status(500).json({ success: false, message: 'Failed to load comments' });
    } finally { if (conn) conn.release(); }
  }
);

// POST /comments
router.post('/', authenticateToken,
  body('entity').isString().notEmpty(),
  body('entityId').isInt({ min: 1 }),
  body('body').isString().trim().isLength({ min: 1 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
    const { entity, entityId, body: content } = req.body;
    let conn; try {
      conn = await pool.getConnection();
      const result = await conn.query('INSERT INTO core_comments (entity_type, entity_id, user_id, body) VALUES (?, ?, ?, ?)', [String(entity), Number(entityId), req.user.id, content]);
      // Create notification for owner or admins could be implemented here later
      res.json({ success: true, id: result.insertId });
    } catch (err) {
      console.error('comment create error:', err);
      res.status(500).json({ success: false, message: 'Failed to create comment' });
    } finally { if (conn) conn.release(); }
  }
);

module.exports = router;
