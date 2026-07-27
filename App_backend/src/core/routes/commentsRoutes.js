const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, checkRole } = require('../middleware/auth');
const { body, query, param, validationResult } = require('express-validator');
const config = require('../config/app');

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

// PUT /comments/:id
router.put('/:id', authenticateToken,
  param('id').isInt({ min: 1 }),
  body('body').isString().trim().isLength({ min: 1 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
    const id = Number(req.params.id);
    const content = req.body.body;
    let conn; try {
      conn = await pool.getConnection();
      const rows = await conn.query('SELECT user_id FROM core_comments WHERE id = ?', [id]);
      if (!rows.length) return res.status(404).json({ success: false, message: 'Not found' });
      const ownerId = rows[0].user_id;
      // Allow edit if owner or admin
      const roles = req.user.roles || [];
      const isAdmin = roles.some(role => role === 'administrator' || (config.superuserRole && role === config.superuserRole));
      if (req.user.id !== ownerId && !isAdmin) return res.status(403).json({ success: false, message: 'Forbidden' });
      await conn.query('UPDATE core_comments SET body = ?, is_edited = 1 WHERE id = ?', [content, id]);
      res.json({ success: true });
    } catch (err) {
      console.error('comment update error:', err);
      res.status(500).json({ success: false, message: 'Failed to update comment' });
    } finally { if (conn) conn.release(); }
  }
);

// DELETE /comments/:id (soft delete)
router.delete('/:id', authenticateToken,
  param('id').isInt({ min: 1 }),
  async (req, res) => {
    const id = Number(req.params.id);
    let conn; try {
      conn = await pool.getConnection();
      const rows = await conn.query('SELECT user_id FROM core_comments WHERE id = ?', [id]);
      if (!rows.length) return res.status(404).json({ success: false, message: 'Not found' });
      const ownerId = rows[0].user_id;
      const roles = req.user.roles || [];
      const isAdmin = roles.some(role => role === 'administrator' || (config.superuserRole && role === config.superuserRole));
      if (req.user.id !== ownerId && !isAdmin) return res.status(403).json({ success: false, message: 'Forbidden' });
      await conn.query('UPDATE core_comments SET is_deleted = 1 WHERE id = ?', [id]);
      res.json({ success: true });
    } catch (err) {
      console.error('comment delete error:', err);
      res.status(500).json({ success: false, message: 'Failed to delete comment' });
    } finally { if (conn) conn.release(); }
  }
);

module.exports = router;
