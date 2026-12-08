const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Provisions and returns a per-user, on-disk workspace path for in-process modules
// (e.g. SLURM/ABCFold) to read/write job data into, without core knowing anything
// about what's inside. Deliberately dumb: core hands back ONE absolute directory
// per user, keyed by their stable numeric id (never username, which can change) —
// what a module does inside it (its own subfolders, file formats, retention) is
// entirely the module's business, matching "core must stay generic."
//
// Unlike UPLOAD_DIR_NAME/PUBLIC_UPLOAD_DIR_NAME, this must be an absolute path, not
// a bare name resolved under App_backend/ — it realistically needs to be a shared/
// network mount reachable by external compute nodes, not something nested inside
// this app's own checkout. Core never creates this base directory itself, only the
// per-user subfolder underneath it.
const WORKSPACE_BASE_DIR = process.env.WORKSPACE_BASE_DIR || null;

/**
 * Never throws — "not configured" and "this user isn't allowed one" both come back
 * as { active: false, reason, path: null } instead of an exception, so a module's
 * own route handler can turn this straight into a clean response to ITS caller with
 * no try/catch of its own (same convention as coreApi.callModule).
 *
 * An administrator gives storage in Users & Groups -> Resources: to a person
 * (setup_users.workspace_storage_enabled), or to a group or role, which counts for every
 * member (setup_storage_grants).
 *
 * @param {import('mariadb').Pool} pool
 * @param {{ id: number }} user — typically req.user, as populated by
 *   authenticateToken. Core has no notion of "current request" outside a request
 *   handler, so the calling module must pass its own req.user explicitly.
 * @returns {Promise<{ active: boolean, path: string|null, reason: string|null }>}
 *   reason, when active is false, is one of:
 *     'not_configured' — WORKSPACE_BASE_DIR is unset in this deployment's .env
 *     'forbidden'       — this user has no storage (or the user doesn't exist,
 *                         or a filesystem error occurred)
 */
async function getUserWorkspacePath(pool, user) {
    if (!WORKSPACE_BASE_DIR) {
        return { active: false, path: null, reason: 'not_configured' };
    }
    if (!user || !user.id) {
        return { active: false, path: null, reason: 'forbidden' };
    }

    let conn;
    try {
        conn = await pool.getConnection();
        // their own tick, or their group's or one of their roles' (Users & Groups -> Resources)
        const rows = await conn.query(
            `SELECT (u.workspace_storage_enabled = 1
                OR EXISTS (SELECT 1 FROM setup_storage_grants s WHERE s.subject_type = 'group' AND s.subject_id = u.group_id)
                OR EXISTS (SELECT 1 FROM setup_storage_grants s JOIN setup_user_roles ur ON ur.role_id = s.subject_id
                           WHERE s.subject_type = 'role' AND ur.user_id = u.id)) AS storage
             FROM setup_users u WHERE u.id = ? LIMIT 1`,
            [user.id]
        );
        if (rows.length === 0 || !Number(rows[0].storage)) {
            return { active: false, path: null, reason: 'forbidden' };
        }

        const userDir = path.join(WORKSPACE_BASE_DIR, String(user.id));
        await fs.promises.mkdir(userDir, { recursive: true });
        return { active: true, path: userDir, reason: null };
    } catch (err) {
        console.error('Error resolving user workspace path:', err);
        return { active: false, path: null, reason: 'forbidden' };
    } finally {
        if (conn) conn.release();
    }
}

module.exports = { getUserWorkspacePath };
