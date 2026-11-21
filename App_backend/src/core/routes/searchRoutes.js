const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

// Simple search API aggregating results from users and files
// Mounted at: `${config.apiBasePath}/search`
// Usage: GET /search?q=term
router.get('/', authenticateToken, async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) {
    return res.status(400).json({ success: false, message: 'Missing query parameter: q' });
  }

  const like = `%${q}%`;

  try {
    const conn = await pool.getConnection();

    const [users, files] = await Promise.all([
      conn.query(
        `SELECT id, username, first_name, last_name, email
         FROM setup_users
         WHERE username LIKE ? OR email LIKE ? OR first_name LIKE ? OR last_name LIKE ?
         ORDER BY first_name, last_name, username
         LIMIT 10`,
        [like, like, like, like]
      ),
      conn.query(
        `SELECT id, original_name AS name, file_name, file_type, file_size, uploaded_by, upload_timestamp
         FROM core_file_uploads
         WHERE original_name LIKE ? OR file_name LIKE ?
         ORDER BY upload_timestamp DESC
         LIMIT 10`,
        [like, like]
      ),
    ]);

    conn.release();

    res.json({ success: true, query: q, results: { users, files } });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('Search error:', err);
    res.status(500).json({ success: false, message: 'Search failed', error: err.message });
  }
});

// Lightweight health endpoint for diagnostics of the search router
router.get('/health', (req, res) => {
  res.json({ ok: true, service: 'search' });
});

module.exports = router;
