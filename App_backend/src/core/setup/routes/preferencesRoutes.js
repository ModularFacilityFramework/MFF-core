const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const pool = require('../../config/database');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const { copyToPublicUploads, getPublicUploadsDir } = require('../../services/fileService');
const { getBranding, setBranding, BrandingError } = require('../../services/brandingService');
const { RECIPIENT_COLUMNS, mayManageRecipients, recipientIds, saveRecipients } = require('../../services/notificationRecipients');

// The notification lists are the facility's, not the person's: shown to those who may change them, nobody else.
async function withRecipients(conn, user, prefs) {
  const manager = mayManageRecipients(user);
  const out = { ...prefs };
  for (const column of RECIPIENT_COLUMNS) {
    const picked = manager ? await recipientIds(conn, column) : [];
    out[column] = picked.join(',') || null;
  }
  return out;
}

// faculty_logo_file_id/favicon_file_id/login_logo_file_id are facility-wide branding, not personal preferences:
// each is its own row in core_app_branding (services/brandingService.js) - see GET/PUT /app-branding below, the only
// place that reads/writes them. (The old setup_user_preferences columns are no longer used.)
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
      const defaults = {
        user_id: req.user.id,
        faculty_logo_file_id: null,
        user_image_file_id: null,
        favicon_file_id: null,
        login_logo_file_id: null,
        theme: 'light',
        language: 'en',
        notifications: true,
        auto_save: true,
        default_view: 'dashboard'
      };
      const shared = await withRecipients(conn, req.user, defaults);
      if (mayManageRecipients(req.user)) {
        shared.user_management_user_ids = [...new Set([...adminUserIds.split(','), ...String(shared.user_management_user_ids || '').split(',')])].filter(Boolean).join(',');
      }
      return res.json(shared);
    }

    const prefs = await withRecipients(conn, req.user, rows[0]);
    if (!mayManageRecipients(req.user)) return res.json(prefs);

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

    const existing = await conn.query('SELECT id FROM setup_user_preferences WHERE user_id = ?', [req.user.id]);

    if (existing.length > 0) {
      await conn.query(`
        UPDATE setup_user_preferences SET
          user_image_file_id = ?,
          theme = ?,
          language = ?,
          notifications = ?,
          auto_save = ?,
          default_view = ?
        WHERE user_id = ?
      `, [
        user_image_file_id || null,
        theme || 'light',
        language || 'en',
        (notifications !== undefined ? !!notifications : true) ? 1 : 0,
        (auto_save !== undefined ? !!auto_save : true) ? 1 : 0,
        default_view || 'dashboard',
        req.user.id
      ]);
    } else {
      await conn.query(`
        INSERT INTO setup_user_preferences (
          user_id, user_image_file_id,
          theme, language, notifications, auto_save, default_view
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [
        req.user.id,
        user_image_file_id || null,
        theme || 'light',
        language || 'en',
        (notifications !== undefined ? !!notifications : true) ? 1 : 0,
        (auto_save !== undefined ? !!auto_save : true) ? 1 : 0,
        default_view || 'dashboard'
      ]);
    }

    // The notification lists: only someone who may manage users changes them, and only the lists sent.
    if (mayManageRecipients(req.user)) {
      const sent = { ticket_notification_user_ids, project_info_user_ids, user_management_user_ids };
      for (const column of RECIPIENT_COLUMNS) {
        if (sent[column] === undefined) continue;
        const value = column === 'user_management_user_ids'
          ? [...adminUserIds, ...String(sent[column] || '').split(',')].filter(Boolean).join(',')
          : sent[column];
        await saveRecipients(conn, req.user.id, column, value);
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

    return res.json(await withRecipients(conn, req.user, out[0]));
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

// GET /login-logo - public endpoint to fetch login logo (no auth required). Read from the facility-wide branding
// slot (core_app_branding), independent of the favicon and the app logo.
router.get('/login-logo', async (req, res) => {
  let conn;
  res.set('Cache-Control', 'no-cache');   // always revalidate: a changed logo must show at once
  try {
    conn = await pool.getConnection();
    const slot = (await getBranding(conn)).login_logo;
    if (!slot) return res.json({ loginLogoUrl: null });

    await ensurePublishedToPublicUploads(slot.filename);

    return res.json({
      loginLogoUrl: slot.filename,
      loginLogoPath: slot.filename   // the file name only, never the absolute server path
    });
  } catch (err) {
    console.error('Error fetching login logo:', err);
    return res.status(500).json({ error: 'Failed to fetch login logo' });
  } finally {
    if (conn) conn.release();
  }
});

// What is live for every user, one entry per slot (each independent of the others). Also publishes each file into the
// public uploads directory if its copy is missing (self-heal). Ids are returned so the Appearance tab can show what
// is currently chosen in each slot.
async function brandingResponse(conn) {
  const b = await getBranding(conn);
  for (const slot of Object.values(b)) if (slot) await ensurePublishedToPublicUploads(slot.filename);
  // File names only (what /public-files/<name> serves) - never the server's absolute file system path, which this
  // public, unauthenticated endpoint must not reveal.
  const name = (slot) => (slot ? slot.filename : null);
  return {
    faviconPath: name(b.favicon),
    facultyLogoPath: name(b.faculty_logo),
    loginLogoPath: name(b.login_logo),
    favicon_file_id: b.favicon ? b.favicon.fileId : null,
    faculty_logo_file_id: b.faculty_logo ? b.faculty_logo.fileId : null,
    login_logo_file_id: b.login_logo ? b.login_logo.fileId : null
  };
}

// GET /app-branding - public, unauthenticated: the facility-wide favicon, app/header logo and login logo, each
// stored on its own (core_app_branding), not on any one admin's preferences row.
router.get('/app-branding', async (req, res) => {
  let conn;
  res.set('Cache-Control', 'no-cache');   // always revalidate: a changed logo/favicon must show at once
  try {
    conn = await pool.getConnection();
    return res.json(await brandingResponse(conn));
  } catch (err) {
    console.error('Error fetching app branding:', err);
    return res.status(500).json({ error: 'Failed to fetch app branding' });
  } finally {
    if (conn) conn.release();
  }
});

// PUT /app-branding - sets the facility-wide favicon / app logo / login logo. Restricted to admin-capable roles
// (BRANDING_ROLES above): every user reads these back through the public GET routes, so any other user writing
// them would overwrite the whole facility's branding.
// PARTIAL: only the keys present in the body are written (faculty_logo_file_id, favicon_file_id, login_logo_file_id);
// null clears that one slot; an absent key leaves its slot untouched. Choosing or removing one image never changes
// another.
router.put('/app-branding', authenticateToken, checkRole(BRANDING_ROLES), async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    let set;
    try {
      set = await setBranding(conn, req.body || {}, req.user.id);
    } catch (err) {
      if (err instanceof BrandingError) return res.status(err.status).json({ error: err.message });
      throw err;
    }

    // Copy newly-set branding assets into the public (unauthenticated) uploads directory. Reported in the response
    // so the admin hears about a file that could not be published instead of a silent success.
    const copyErrors = [];
    for (const { slot, fileId } of set) {
      try {
        const rows = await conn.query('SELECT file_name FROM core_file_uploads WHERE id = ?', [fileId]);
        if (rows.length) await copyToPublicUploads(rows[0].file_name);
      } catch (copyErr) {
        console.error(`Failed to copy ${slot} to public uploads:`, copyErr);
        copyErrors.push(slot);
      }
    }

    return res.json({ success: copyErrors.length === 0, copyErrors, ...(await brandingResponse(conn)) });
  } catch (err) {
    console.error('Error updating app branding:', err);
    return res.status(500).json({ error: 'Failed to update app branding' });
  } finally {
    if (conn) conn.release();
  }
});

module.exports = router;
