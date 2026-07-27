const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, checkRole } = require('../middleware/auth');

// GET /reports/users-summary
router.get('/users-summary', authenticateToken, checkRole(['administrator']), async (req, res) => {
  let conn; try {
    conn = await pool.getConnection();
    const byStatus = await conn.query(`SELECT status, COUNT(*) as count FROM setup_users GROUP BY status`);
    const byRole = await conn.query(`SELECT r.role, COUNT(*) as count FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id GROUP BY r.role`);
    res.json({ success: true, usersByStatus: byStatus, usersByRole: byRole });
  } catch (err) {
    console.error('users-summary error:', err);
    res.status(500).json({ success: false, message: 'Failed to load users summary' });
  } finally { if (conn) conn.release(); }
});

// GET /reports/files-summary
router.get('/files-summary', authenticateToken, checkRole(['administrator']), async (req, res) => {
  let conn; try {
    conn = await pool.getConnection();
    const byType = await conn.query(`SELECT file_type as mimetype, COUNT(*) as count, SUM(file_size) as total_size FROM core_file_uploads GROUP BY file_type ORDER BY count DESC`);
    const byDay = await conn.query(`SELECT DATE(upload_timestamp) as day, COUNT(*) as count FROM core_file_uploads GROUP BY DATE(upload_timestamp) ORDER BY day DESC LIMIT 30`);
    res.json({ success: true, filesByType: byType, filesByDay: byDay });
  } catch (err) {
    console.error('files-summary error:', err);
    res.status(500).json({ success: false, message: 'Failed to load files summary' });
  } finally { if (conn) conn.release(); }
});

// GET /reports/:name.csv (simple CSV export for known names)
router.get('/:name.csv', authenticateToken, checkRole(['administrator']), async (req, res) => {
  const name = req.params.name;
  let rows = [];
  let headers = [];
  let conn;
  try {
    conn = await pool.getConnection();
    if (name === 'users') {
      headers = ['id','username','email','status','created_at'];
      rows = await conn.query('SELECT id, username, email, status, created_at FROM setup_users ORDER BY id');
    } else if (name === 'files') {
      headers = ['id','original_name','file_type','file_size','uploaded_by','upload_timestamp'];
      rows = await conn.query('SELECT id, original_name, file_type, file_size, uploaded_by, upload_timestamp FROM core_file_uploads ORDER BY id');
    } else {
      return res.status(404).json({ success: false, message: 'Unknown report' });
    }
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
    res.write(headers.join(',') + '\n');
    for (const r of rows) {
      const line = headers.map(h => {
        const v = r[h];
        if (v == null) return '';
        const s = String(v).replace(/"/g, '""');
        return /[",\n]/.test(s) ? `"${s}"` : s;
      }).join(',');
      res.write(line + '\n');
    }
    res.end();
  } catch (err) {
    console.error('csv export error:', err);
    res.status(500).json({ success: false, message: 'Failed to export CSV' });
  } finally { if (conn) conn.release(); }
});

module.exports = router;
