const express = require('express');
const { formatDateTime } = require('../utils/dates');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, checkRole } = require('../middleware/auth');
const { chartResponse } = require('../utils/chartData');

// Who may see the facility statistics pies (read-only aggregate counts, no personal data).
const STATS_ROLES = ['facility_staff', 'facility_manager', 'administrator', 'developer'];

// GET /reports/users-summary
router.get('/users-summary', authenticateToken, checkRole(['developer', 'administrator']), async (req, res) => {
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

// GET /reports/groups-distribution - members per group (the Groups pie). Shape: { success, data: [{key,name,value}] }
// (see utils/chartData.js). Every user counts, active or not; users with no group show up as "No group".
router.get('/groups-distribution', authenticateToken, checkRole(STATS_ROLES), async (req, res) => {
  let conn; try {
    conn = await pool.getConnection();
    const rows = await conn.query(`
      SELECT g.id AS group_id, COALESCE(g.group_name, 'No group') AS group_name, COUNT(*) AS members
      FROM setup_users u LEFT JOIN setup_groups g ON u.group_id = g.id
      GROUP BY g.id, g.group_name`);
    res.json(chartResponse(rows, { key: 'group_id', name: 'group_name', value: 'members', unknownName: 'No group' }));
  } catch (err) {
    console.error('groups-distribution error:', err);
    res.status(500).json({ success: false, message: 'Failed to load groups distribution' });
  } finally { if (conn) conn.release(); }
});

// GET /reports/job-roles-distribution[?groupId=] - active users per job position (the Job Roles pie), optionally
// for one group. groupId=0 means "users with no group". Users with no job position are counted as "Not set".
router.get('/job-roles-distribution', authenticateToken, checkRole(STATS_ROLES), async (req, res) => {
  let conn; try {
    const params = [];
    let where = "WHERE u.status = 'active'";
    if (req.query.groupId !== undefined && req.query.groupId !== '') {
      const groupId = Number(req.query.groupId);
      if (!Number.isInteger(groupId) || groupId < 0) return res.status(400).json({ success: false, message: 'groupId must be a non-negative integer' });
      if (groupId === 0) where += ' AND u.group_id IS NULL';
      else { where += ' AND u.group_id = ?'; params.push(groupId); }
    }
    conn = await pool.getConnection();
    const rows = await conn.query(`
      SELECT jp.id AS position_id, COALESCE(jp.name, 'Not set') AS position, COUNT(*) AS users
      FROM setup_users u LEFT JOIN setup_job_positions jp ON u.job_position_id = jp.id
      ${where}
      GROUP BY jp.id, jp.name`, params);
    res.json(chartResponse(rows, { key: 'position_id', name: 'position', value: 'users', unknownName: 'Not set' }));
  } catch (err) {
    console.error('job-roles-distribution error:', err);
    res.status(500).json({ success: false, message: 'Failed to load job roles distribution' });
  } finally { if (conn) conn.release(); }
});

// GET /reports/files-summary
router.get('/files-summary', authenticateToken, checkRole(['developer', 'administrator']), async (req, res) => {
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
router.get('/:name.csv', authenticateToken, checkRole(['developer', 'administrator']), async (req, res) => {
  const name = req.params.name;
  let rows = [];
  let headers = [];
  let conn;
  try {
    conn = await pool.getConnection();
    if (name === 'users') {
      headers = ['first_name','last_name','username','email','status','created_at','id'];
      rows = await conn.query('SELECT first_name, last_name, username, email, status, created_at, id FROM setup_users ORDER BY first_name, last_name, username');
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
        // a date goes into the file day month year, never as JavaScript prints a Date
        const s = String(v instanceof Date ? formatDateTime(v) : v).replace(/"/g, '""');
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
