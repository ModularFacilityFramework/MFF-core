const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { body, query, param, validationResult } = require('express-validator');

// GET /shares?entity=&entityId=
router.get('/', authenticateToken, async (req, res) => {
  const entity = String(req.query.entity || '');
  const entityId = parseInt(req.query.entityId, 10);
  if (!entity || !entityId) return res.status(400).json({ success: false, message: 'entity and entityId required' });
  let conn; try {
    conn = await pool.getConnection();
    // Owner or recipient can see entries; for simplicity, limit to owner for MVP
    const rows = await conn.query('SELECT * FROM core_shares WHERE entity_type = ? AND entity_id = ? AND owner_id = ?', [entity, entityId, req.user.id]);
    res.json({ success: true, items: rows });
  } catch (err) {
    console.error('shares list error:', err);
    res.status(500).json({ success: false, message: 'Failed to load shares' });
  } finally { if (conn) conn.release(); }
});

// POST /shares
router.post('/', authenticateToken,
  body('entity').isString().notEmpty(),
  body('entityId').isInt({ min: 1 }),
  body('targetUserId').optional().isInt({ min: 1 }),
  body('targetRole').optional().isString(),
  body('canEdit').optional().isBoolean(),
  body('expiresAt').optional().isISO8601(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
    const { entity, entityId, targetUserId, targetRole, canEdit = false, expiresAt } = req.body;
    let conn; try {
      conn = await pool.getConnection();
      const result = await conn.query(
        'INSERT INTO core_shares (entity_type, entity_id, owner_id, target_user_id, target_role, can_edit, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [String(entity), Number(entityId), req.user.id, targetUserId || null, targetRole || null, canEdit ? 1 : 0, expiresAt ? new Date(expiresAt) : null]
      );
      res.json({ success: true, id: result.insertId });
    } catch (err) {
      console.error('share create error:', err);
      res.status(500).json({ success: false, message: 'Failed to create share' });
    } finally { if (conn) conn.release(); }
  }
);

// DELETE /shares/:id (owner only)
router.delete('/:id', authenticateToken, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ success: false, message: 'id required' });
  let conn; try {
    conn = await pool.getConnection();
    const rows = await conn.query('SELECT owner_id FROM core_shares WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Not found' });
    if (rows[0].owner_id !== req.user.id) return res.status(403).json({ success: false, message: 'Forbidden' });
    await conn.query('DELETE FROM core_shares WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (err) {
    console.error('share delete error:', err);
    res.status(500).json({ success: false, message: 'Failed to delete share' });
  } finally { if (conn) conn.release(); }
});

module.exports = router;
