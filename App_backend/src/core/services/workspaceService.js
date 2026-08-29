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
 * Never throws — "not configured", "disabled by admin", "role not permitted", and
 * a real mkdir failure are all reported back as { active: false, reason, path: null }
 * instead of an exception, so a module's own route handler can turn this straight
 * into a clean response to ITS caller with no try/catch of its own (same convention
 * as coreApi.callModule).
 *
 * @param {import('mariadb').Pool} pool
 * @param {{ id: number, roles: string[] }} user — typically req.user, as populated by
 *   authenticateToken. Core has no notion of "current request" outside a request
 *   handler, so the calling module must pass its own req.user explicitly.
 * @returns {Promise<{ active: boolean, path: string|null, reason: string|null }>}
 *   reason, when active is false, is one of:
 *     'not_configured' — WORKSPACE_BASE_DIR is unset in this deployment's .env
 *     'disabled'       — the workspace_storage row in setup_page_access has
 *                         is_enabled=0 (or the row is missing entirely)
 *     'forbidden'      — the row is enabled, but this user's roles aren't in
 *                         allowed_roles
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
        const rows = await conn.query(
            'SELECT is_enabled, allowed_roles FROM setup_page_access WHERE page_key = ? LIMIT 1',
            ['workspace_storage']
        );
        if (rows.length === 0 || !rows[0].is_enabled) {
            return { active: false, path: null, reason: 'disabled' };
        }

        const { allowed_roles } = rows[0];
        const userRoles = user.roles || [];
        if (!userRoles.includes('developer') && allowed_roles) {
            const allowed = allowed_roles.split(',').map((r) => r.trim());
            if (!userRoles.some((r) => allowed.includes(r))) {
                return { active: false, path: null, reason: 'forbidden' };
            }
        }

        const userDir = path.join(WORKSPACE_BASE_DIR, String(user.id));
        await fs.promises.mkdir(userDir, { recursive: true });
        return { active: true, path: userDir, reason: null };
    } catch (err) {
        console.error('Error resolving user workspace path:', err);
        return { active: false, path: null, reason: 'disabled' };
    } finally {
        if (conn) conn.release();
    }
}

module.exports = { getUserWorkspacePath };
