const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const pool = require('../../config/database');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const { copyToPublicUploads, getPublicUploadsDir } = require('../../services/fileService');

// faculty_logo_file_id/favicon_file_id/login_logo_file_id are facility-wide branding,
// not personal preferences, even though (no-migrations constraint) they're still stored
// as columns on whichever admin's own setup_user_preferences row last set them - see
// GET/PUT /app-branding below, which is the only place that reads/writes them now.
// Restricted to admin-capable roles there: letting any logged-in user set them (as the
// old, now-removed handling in PUT /user-preferences did) would let any user overwrite
// the whole facility's branding for every other user, not just themselves.
const BRANDING_ROLES = ['developer', 'administrator'];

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
      user_image_file_id,
      theme,
      language,
      notifications,
      auto_save,
      default_view,
      ticket_notification_user_ids,
      project_info_user_ids,
      user_management_user_ids
    } = req.body;
    // faculty_logo_file_id/favicon_file_id/login_logo_file_id are no longer written here -
    // see PUT /app-branding below. A request body may still carry old values for them
    // (the frontend's preferences state object does), but this route silently ignores
    // those fields now rather than writing them onto the caller's own row.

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
          user_image_file_id = ?,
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
        user_image_file_id || null,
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
          user_id, user_image_file_id,
          theme, language, notifications, auto_save, default_view,
          ticket_notification_user_ids, project_info_user_ids, user_management_user_ids
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        req.user.id,
        user_image_file_id || null,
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

// Self-heals a gap where a branding file's id was saved onto a setup_user_preferences
// row (so GET /app-branding or /login-logo resolves to it) but the actual copy into
// public-uploads/ never completed - e.g. PUT /app-branding's own copy attempt failed
// (decrypt error on a legacy/orphaned file, disk issue, ...) and was only logged, never
// surfaced, or the file was selected back when PUT /user-preferences did this same copy
// under the old per-user design. Without this, a branding selection can look saved
// (the DB id is set, the GET route returns a path) while the asset 404s forever, with no
// way to notice short of re-selecting the exact same file. Cheap: only touches disk when
// the public copy is actually missing.
async function ensurePublishedToPublicUploads(filename) {
  if (!filename) return;
  const dest = path.join(getPublicUploadsDir(), filename);
  if (fs.existsSync(dest)) return;
  try {
    await copyToPublicUploads(filename);
    console.log(`Self-healed missing public copy of branding asset: ${filename}`);
  } catch (err) {
    console.error(`Failed to self-heal public copy of ${filename}:`, err);
  }
}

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

    await ensurePublishedToPublicUploads(rows[0].login_logo_filename);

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

// Shared by GET/PUT /app-branding below: for one branding column, the globally "active"
// file is whichever row has that column set and was updated most recently - same
// pattern GET /login-logo above already uses for login_logo_file_id, generalized to the
// other two branding columns too (each resolved independently, so one admin saving only
// the favicon never affects which row "wins" for the faculty logo).
async function getMostRecentBrandingFile(conn, fileIdColumn) {
  const rows = await conn.query(`
    SELECT f.file_path AS path, f.file_name AS filename
    FROM setup_user_preferences up
    LEFT JOIN core_file_uploads f ON up.${fileIdColumn} = f.id
    WHERE up.${fileIdColumn} IS NOT NULL
    ORDER BY up.updated_at DESC
    LIMIT 1
  `);
  if (!rows.length || !rows[0].path) return null;
  await ensurePublishedToPublicUploads(rows[0].filename);
  return rows[0].path;
}

// GET /app-branding - public, unauthenticated: the facility-wide favicon and app/header
// logo. These are facility settings an admin sets once for everyone, not personal
// preferences - read globally (see getMostRecentBrandingFile above) rather than from the
// current viewer's own setup_user_preferences row, which is what PUT /user-preferences
// used to (wrongly) write them through, making them visible only to whichever single
// admin had last set them on their own account.
router.get('/app-branding', async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    const [faviconPath, facultyLogoPath] = await Promise.all([
      getMostRecentBrandingFile(conn, 'favicon_file_id'),
      getMostRecentBrandingFile(conn, 'faculty_logo_file_id')
    ]);
    return res.json({ faviconPath, facultyLogoPath });
  } catch (err) {
    console.error('Error fetching app branding:', err);
    return res.status(500).json({ error: 'Failed to fetch app branding' });
  } finally {
    if (conn) conn.release();
  }
});

// PUT /app-branding - sets the facility-wide favicon/app logo/login logo. Restricted to
// admin-capable roles (BRANDING_ROLES above): every user reads these back through the
// public GET routes above, so letting any logged-in user write them - as the old,
// now-removed handling inside PUT /user-preferences did - would let any user silently
// overwrite the whole facility's branding for everyone, not just change their own.
router.put('/app-branding', authenticateToken, checkRole(BRANDING_ROLES), async (req, res) => {
  let conn;
  try {
    const { faculty_logo_file_id, favicon_file_id, login_logo_file_id } = req.body;
    conn = await pool.getConnection();

    const existing = await conn.query('SELECT id FROM setup_user_preferences WHERE user_id = ?', [req.user.id]);
    if (existing.length > 0) {
      await conn.query(`
        UPDATE setup_user_preferences SET
          faculty_logo_file_id = ?,
          favicon_file_id = ?,
          login_logo_file_id = ?
        WHERE user_id = ?
      `, [faculty_logo_file_id || null, favicon_file_id || null, login_logo_file_id || null, req.user.id]);
    } else {
      await conn.query(`
        INSERT INTO setup_user_preferences (user_id, faculty_logo_file_id, favicon_file_id, login_logo_file_id)
        VALUES (?, ?, ?, ?)
      `, [req.user.id, faculty_logo_file_id || null, favicon_file_id || null, login_logo_file_id || null]);
    }

    // Copy any newly-set branding assets into the public (unauthenticated) uploads
    // directory. A failure here is also caught (and retried) by getMostRecentBrandingFile
    // below via ensurePublishedToPublicUploads - tracked separately here too so the
    // response can tell the admin outright if a file could not be published, instead of
    // silently reporting success while the asset 404s.
    const ids = { faculty_logo_file_id, favicon_file_id, login_logo_file_id };
    const copyErrors = [];
    for (const field of Object.keys(ids)) {
      const id = ids[field];
      if (!id) continue;
      try {
        const rows = await conn.query('SELECT file_name FROM core_file_uploads WHERE id = ?', [id]);
        if (rows.length) await copyToPublicUploads(rows[0].file_name);
      } catch (copyErr) {
        console.error(`Failed to copy ${field} to public uploads:`, copyErr);
        copyErrors.push(field);
      }
    }

    const [faviconPath, facultyLogoPath, loginLogoPath] = await Promise.all([
      getMostRecentBrandingFile(conn, 'favicon_file_id'),
      getMostRecentBrandingFile(conn, 'faculty_logo_file_id'),
      getMostRecentBrandingFile(conn, 'login_logo_file_id')
    ]);
    return res.json({ success: copyErrors.length === 0, copyErrors, faviconPath, facultyLogoPath, loginLogoPath });
  } catch (err) {
    console.error('Error updating app branding:', err);
    return res.status(500).json({ error: 'Failed to update app branding' });
  } finally {
    if (conn) conn.release();
  }
});

module.exports = router;
