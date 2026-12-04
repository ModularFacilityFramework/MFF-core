const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken, rolesAllow, USER_LIST_ROLES } = require('../middleware/auth');
const { visibleFilesSql } = require('../services/fileVisibility');

// Search across people and files, each limited to what the person asking may see anyway.
// Mounted at: `${config.apiBasePath}/search`
// Usage: GET /search?q=term
router.get('/', authenticateToken, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) {
    return res.status(400).json({ success: false, message: 'Missing query parameter: q' });
  }

  const like = `%${q}%`;
  let conn;
  try {
    conn = await pool.getConnection();

    // Those who may read the account list search it; everyone else searches names, as in GET /directory.
    const users = rolesAllow(req.user.roles, USER_LIST_ROLES)
      ? await conn.query(
        `SELECT id, username, first_name, last_name, email
         FROM setup_users
         WHERE username LIKE ? OR email LIKE ? OR first_name LIKE ? OR last_name LIKE ?
         ORDER BY first_name, last_name, username
         LIMIT 10`,
        [like, like, like, like]
      )
      : await conn.query(
        `SELECT id, username, first_name, last_name
         FROM setup_users
         WHERE status = 'active' AND account_type = 'standard' AND (username LIKE ? OR first_name LIKE ? OR last_name LIKE ?)
         ORDER BY first_name, last_name, username
         LIMIT 10`,
        [like, like, like]
      );

    const visible = visibleFilesSql(req.user, 'f');
    const files = await conn.query(
      `SELECT f.id, f.original_name AS name, f.file_name, f.file_type, f.file_size, f.uploaded_by, f.upload_timestamp
       FROM core_file_uploads f
       WHERE (f.original_name LIKE ? OR f.file_name LIKE ?) AND ${visible.sql}
       ORDER BY f.upload_timestamp DESC
       LIMIT 10`,
      [like, like, ...visible.params]
    );

    res.json({ success: true, query: q, results: { users, files } });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Search error:', err);
    res.status(500).json({ success: false, message: 'Search failed' });
  } finally {
    if (conn) conn.release();
  }
});

// Lightweight health endpoint for diagnostics of the search router
router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'search' });
});

module.exports = router;
