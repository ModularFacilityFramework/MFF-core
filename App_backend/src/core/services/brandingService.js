// Facility-wide branding: the app (header) logo, the favicon and the login page logo. One row per slot in
// core_app_branding, so each slot is stored and changed on its own - setting, replacing or removing one never
// touches another. (It used to live in three columns of whichever admin's setup_user_preferences row saved last,
// written together: choosing one image saved the other two as empty and cleared them.)
// schema.sql is the source of truth for new installs; ensureBrandingSchema() gives an existing deployment the table
// at startup and copies what is live today into it, once.

// slot -> the key used in the API / frontend and the old setup_user_preferences column it replaces
const SLOTS = {
    faculty_logo: { apiKey: 'faculty_logo_file_id', legacyColumn: 'faculty_logo_file_id' },
    favicon: { apiKey: 'favicon_file_id', legacyColumn: 'favicon_file_id' },
    login_logo: { apiKey: 'login_logo_file_id', legacyColumn: 'login_logo_file_id' }
};
const API_KEYS = Object.values(SLOTS).map((s) => s.apiKey);
const slotOfApiKey = (key) => Object.keys(SLOTS).find((slot) => SLOTS[slot].apiKey === key);

async function ensureBrandingSchema(pool) {
    const conn = await pool.getConnection();
    try {
        const existed = (await conn.query(
            "SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'core_app_branding'")).length > 0;
        if (!existed) {
            await conn.query(`CREATE TABLE IF NOT EXISTS core_app_branding (
              slot VARCHAR(32) NOT NULL PRIMARY KEY,
              file_id BIGINT NULL,
              updated_by BIGINT NULL,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        }
        let seeded = 0;
        if (!existed) {
            // What is live today = per slot the most recently saved row that has one (the old read rule).
            for (const slot of Object.keys(SLOTS)) {
                const col = SLOTS[slot].legacyColumn;
                let rows = [];
                try {
                    rows = await conn.query(
                        `SELECT up.${col} AS file_id, up.user_id FROM setup_user_preferences up
                         WHERE up.${col} IS NOT NULL ORDER BY up.updated_at DESC LIMIT 1`);
                } catch (_) { rows = []; }   // an install without the legacy column has nothing to carry over
                if (rows.length) {
                    await conn.query('INSERT IGNORE INTO core_app_branding (slot, file_id, updated_by) VALUES (?, ?, ?)',
                        [slot, rows[0].file_id, rows[0].user_id]);
                    seeded += 1;
                }
            }
        }
        return { created: !existed, seeded };
    } finally {
        conn.release();
    }
}

// { faculty_logo: { fileId, path, filename } | null, favicon: ..., login_logo: ... } - each slot on its own.
async function getBranding(conn) {
    const rows = await conn.query(
        `SELECT b.slot, b.file_id, f.file_path AS path, f.file_name AS filename
         FROM core_app_branding b LEFT JOIN core_file_uploads f ON f.id = b.file_id
         WHERE b.file_id IS NOT NULL`);
    const out = { faculty_logo: null, favicon: null, login_logo: null };
    for (const r of rows) {
        if (out[r.slot] === undefined || !r.path) continue;   // unknown slot, or the file is gone
        out[r.slot] = { fileId: Number(r.file_id), path: r.path, filename: r.filename };
    }
    return out;
}

class BrandingError extends Error {
    constructor(message) { super(message); this.status = 400; }
}

// changes = { faculty_logo_file_id?, favicon_file_id?, login_logo_file_id? } - ONLY the keys present are written;
// null / '' / 0 clears that one slot; a key that is absent leaves its slot exactly as it is.
// Returns the slots that were set to a file (so the caller can publish them).
async function setBranding(conn, changes, userId) {
    const body = changes || {};
    const toSet = [];
    for (const key of API_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
        const raw = body[key];
        const slot = slotOfApiKey(key);
        if (raw === null || raw === undefined || raw === '' || raw === 0 || raw === '0') { toSet.push({ slot, fileId: null }); continue; }
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0) throw new BrandingError(`${key} must be a file id`);
        const found = await conn.query('SELECT id FROM core_file_uploads WHERE id = ?', [id]);
        if (found.length === 0) throw new BrandingError(`${key}: that file does not exist`);
        toSet.push({ slot, fileId: id });
    }
    for (const { slot, fileId } of toSet) {
        await conn.query(
            `INSERT INTO core_app_branding (slot, file_id, updated_by) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE file_id = VALUES(file_id), updated_by = VALUES(updated_by)`,
            [slot, fileId, userId || null]);
    }
    return toSet.filter((c) => c.fileId !== null);
}

module.exports = { SLOTS, ensureBrandingSchema, getBranding, setBranding, BrandingError };
