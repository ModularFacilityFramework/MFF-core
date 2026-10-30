const express = require('express');
const router = express.Router();
const pool = require('../../config/database');
const { authenticateToken } = require('../../middleware/auth');
const { copyToPublicUploads } = require('../../services/fileService');

// Preference fields whose files are copied into the public (unauthenticated) uploads
// directory, since they're rendered before login or via <link>/<img> tags that can't
// carry an auth token (login page logo, browser favicon, facility branding logo).
const PUBLIC_ASSET_FIELDS = ['faculty_logo_file_id', 'favicon_file_id', 'login_logo_file_id'];

// GET /user-preferences - fetch current user's preferences with joined file paths
router.get('/user-preferences', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();

    // Get admin users (developer, administrator, facility_manager)
    const adminUsers = await conn.query(`
      SELECT DISTINCT u.id
      FROM setup_users u
      JOIN setup_user_roles ur ON u.id = ur.user_id
      JOIN setup_roles r ON ur.role_id = r.id
      WHERE r.role IN ('developer', 'administrator', 'facility_manager')
    `);
    const adminUserIds = adminUsers.map(u => String(u.id)).join(',');

    const rows = await conn.query(`
      SELECT
        up.*,
        faculty_file.file_path AS faculty_logo_path,
        faculty_file.original_name AS faculty_logo_name,
        user_file.file_path AS user_image_path,
        user_file.original_name AS user_image_name,
        favicon_file.file_path AS favicon_path,
        favicon_file.original_name AS favicon_name,
        login_logo_file.file_path AS login_logo_path,
        login_logo_file.original_name AS login_logo_name
      FROM setup_user_preferences up
      LEFT JOIN core_file_uploads faculty_file ON up.faculty_logo_file_id = faculty_file.id
      LEFT JOIN core_file_uploads user_file ON up.user_image_file_id = user_file.id
      LEFT JOIN core_file_uploads favicon_file ON up.favicon_file_id = favicon_file.id
      LEFT JOIN core_file_uploads login_logo_file ON up.login_logo_file_id = login_logo_file.id
      WHERE up.user_id = ?
    `, [req.user.id]);

    if (rows.length === 0) {
      // If not present, create defaults in-memory (do not insert yet)
      return res.json({
        user_id: req.user.id,
        faculty_logo_file_id: null,
        user_image_file_id: null,
        favicon_file_id: null,
        login_logo_file_id: null,
        theme: 'light',
        language: 'en',
        notifications: true,
        auto_save: true,
        default_view: 'dashboard',
        user_management_user_ids: adminUserIds
      });
    }

    const prefs = rows[0];

    // Merge admin users with existing user_management_user_ids
    const existingIds = prefs.user_management_user_ids ? prefs.user_management_user_ids.split(',').filter(id => id) : [];
    const allAdminIds = adminUserIds.split(',').filter(id => id);
    const mergedIds = [...new Set([...allAdminIds, ...existingIds])];
    prefs.user_management_user_ids = mergedIds.join(',');

    return res.json(prefs);
  } catch (err) {
    console.error('Error fetching user preferences:', err);
    return res.status(500).json({ error: 'Failed to fetch user preferences' });
  } finally {
    if (conn) conn.release();
  }
});

// PUT /user-preferences - create or update
router.put('/user-preferences', authenticateToken, async (req, res) => {
  let conn;
  try {
    const {
      faculty_logo_file_id,
      user_image_file_id,
      favicon_file_id,
      login_logo_file_id,
      theme,
      language,
      notifications,
      auto_save,
      default_view,
      ticket_notification_user_ids,
      project_info_user_ids,
      user_management_user_ids
    } = req.body;

    conn = await pool.getConnection();

    // Get admin users (developer, administrator, facility_manager)
    const adminUsers = await conn.query(`
      SELECT DISTINCT u.id
      FROM setup_users u
      JOIN setup_user_roles ur ON u.id = ur.user_id
      JOIN setup_roles r ON ur.role_id = r.id
      WHERE r.role IN ('developer', 'administrator', 'facility_manager')
    `);
    const adminUserIds = adminUsers.map(u => String(u.id));

    // Merge admin users with provided user_management_user_ids
    const providedIds = user_management_user_ids ? user_management_user_ids.split(',').filter(id => id) : [];
    const mergedIds = [...new Set([...adminUserIds, ...providedIds])];
    const finalUserManagementIds = mergedIds.join(',');

    const existing = await conn.query('SELECT id FROM setup_user_preferences WHERE user_id = ?', [req.user.id]);

    if (existing.length > 0) {
      await conn.query(`
        UPDATE setup_user_preferences SET
          faculty_logo_file_id = ?,
          user_image_file_id = ?,
          favicon_file_id = ?,
          login_logo_file_id = ?,
          theme = ?,
          language = ?,
          notifications = ?,
          auto_save = ?,
          default_view = ?,
          ticket_notification_user_ids = ?,
          project_info_user_ids = ?,
          user_management_user_ids = ?
        WHERE user_id = ?
      `, [
        faculty_logo_file_id || null,
        user_image_file_id || null,
        favicon_file_id || null,
        login_logo_file_id || null,
        theme || 'light',
        language || 'en',
        (notifications !== undefined ? !!notifications : true) ? 1 : 0,
        (auto_save !== undefined ? !!auto_save : true) ? 1 : 0,
        default_view || 'dashboard',
        ticket_notification_user_ids || null,
        project_info_user_ids || null,
        finalUserManagementIds || null,
        req.user.id
      ]);
    } else {
      await conn.query(`
        INSERT INTO setup_user_preferences (
          user_id, faculty_logo_file_id, user_image_file_id, favicon_file_id, login_logo_file_id,
          theme, language, notifications, auto_save, default_view,
          ticket_notification_user_ids, project_info_user_ids, user_management_user_ids
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        req.user.id,
        faculty_logo_file_id || null,
        user_image_file_id || null,
        favicon_file_id || null,
        login_logo_file_id || null,
        theme || 'light',
        language || 'en',
        (notifications !== undefined ? !!notifications : true) ? 1 : 0,
        (auto_save !== undefined ? !!auto_save : true) ? 1 : 0,
        default_view || 'dashboard',
        ticket_notification_user_ids || null,
        project_info_user_ids || null,
        finalUserManagementIds || null
      ]);
    }

    // Copy any newly-set branding assets into the public (unauthenticated) uploads directory
    const publicAssetIds = { faculty_logo_file_id, favicon_file_id, login_logo_file_id };
    for (const field of PUBLIC_ASSET_FIELDS) {
      const id = publicAssetIds[field];
      if (!id) continue;
      try {
        const rows = await conn.query('SELECT file_name FROM core_file_uploads WHERE id = ?', [id]);
        if (rows.length) await copyToPublicUploads(rows[0].file_name);
      } catch (copyErr) {
        console.error(`Failed to copy ${field} to public uploads:`, copyErr);
      }
    }

    // Return updated row with joins
    const out = await conn.query(`
      SELECT
        up.*,
        faculty_file.file_path AS faculty_logo_path,
        faculty_file.original_name AS faculty_logo_name,
        user_file.file_path AS user_image_path,
        user_file.original_name AS user_image_name,
        favicon_file.file_path AS favicon_path,
        favicon_file.original_name AS favicon_name,
        login_logo_file.file_path AS login_logo_path,
        login_logo_file.original_name AS login_logo_name
      FROM setup_user_preferences up
      LEFT JOIN core_file_uploads faculty_file ON up.faculty_logo_file_id = faculty_file.id
      LEFT JOIN core_file_uploads user_file ON up.user_image_file_id = user_file.id
      LEFT JOIN core_file_uploads favicon_file ON up.favicon_file_id = favicon_file.id
      LEFT JOIN core_file_uploads login_logo_file ON up.login_logo_file_id = login_logo_file.id
      WHERE up.user_id = ?
    `, [req.user.id]);

    return res.json(out[0]);
  } catch (err) {
    console.error('Error updating user preferences:', err);
    return res.status(500).json({ error: 'Failed to update user preferences' });
  } finally {
    if (conn) conn.release();
  }
});

// GET /login-logo - public endpoint to fetch login logo (no auth required)
router.get('/login-logo', async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();

    // Login logo is a global setting stored on whichever user last saved one: the most
    // recently saved wins (without ORDER BY an older user's row could be returned forever)
    const rows = await conn.query(`
      SELECT
        login_logo_file.file_path AS login_logo_path,
        login_logo_file.file_name AS login_logo_filename
      FROM setup_user_preferences up
      LEFT JOIN core_file_uploads login_logo_file ON up.login_logo_file_id = login_logo_file.id
      WHERE up.login_logo_file_id IS NOT NULL
      ORDER BY up.updated_at DESC
      LIMIT 1
    `);

    if (rows.length === 0 || !rows[0].login_logo_path) {
      return res.json({ loginLogoUrl: null });
    }

    const filename = String(rows[0].login_logo_path).split('/').pop();
    return res.json({
      loginLogoUrl: filename,
      loginLogoPath: rows[0].login_logo_path
    });
  } catch (err) {
    console.error('Error fetching login logo:', err);
    return res.status(500).json({ error: 'Failed to fetch login logo' });
  } finally {
    if (conn) conn.release();
  }
});

module.exports = router;
