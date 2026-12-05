// Background identity for a module: lets a module act for a USER when there is no live request (a timer in the
// module advancing that user's queue while no browser is open), without the module ever holding a token.
//
// What a module gets (coreApi, bound to the calling module's own id by moduleLoader.js):
//   callModuleAsUser(userId, targetModuleId, method, path, { params, body, timeoutMs })  -> { ok, status, data, error }
//   getUserWorkspacePathForUserId(userId)                                               -> { active, path, reason }
// Every call is refused (ok:false, status:0, refused:true, reason) unless ALL of these hold:
//   1. the module's manifest says "actsAsUsers": true                     (reason 'not_declared')
//   2. the target is in the module's manifest "requires" or "optionalCalls" (reason 'not_required')
//   3. the user exists, is active, standard (can log in), not pending      (reason 'user_unavailable')
//   4. the user may use the calling module right now (same rule as live delegation: directly, or through a
//      module that requires it); and holds the page an "optionalCalls" entry names  (reason 'no_access')
// Core then mints a 60 s access token for that user (claim bg:{by,target}), used only on a loopback request to the
// target module; the token is valid only on that module's own routes (middleware/auth.js) and the module never sees
// it. The target runs it as that user: its own per-user gate still applies, req.user.backgroundBy names the caller.
// Every call - allowed or refused - is logged and stored in core_module_background_audit.
const { getLogger } = require('./logger');
const { canLogin } = require('./accountsService');

const log = getLogger('moduleBackground');
const TOKEN_TTL = '60s';
const AUDIT_KEEP_DAYS = 180;

async function ensureBackgroundAuditSchema(pool) {
    const conn = await pool.getConnection();
    try {
        await conn.query(`CREATE TABLE IF NOT EXISTS core_module_background_audit (
          id BIGINT AUTO_INCREMENT PRIMARY KEY,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          module_id VARCHAR(64) NOT NULL,
          target_id VARCHAR(64) NULL,
          user_id BIGINT NULL,
          method VARCHAR(16) NOT NULL,
          path VARCHAR(255) NULL,
          outcome ENUM('ok','failed','refused') NOT NULL,
          reason VARCHAR(64) NULL,
          status INT NULL,
          KEY idx_bg_audit_created (created_at),
          KEY idx_bg_audit_module (module_id, created_at),
          KEY idx_bg_audit_user (user_id, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        const r = await conn.query('DELETE FROM core_module_background_audit WHERE created_at < (NOW() - INTERVAL ? DAY)', [AUDIT_KEEP_DAYS]);
        return { pruned: Number(r.affectedRows || 0) };
    } finally {
        conn.release();
    }
}

function createModuleBackgroundService(deps) {
    const { run, getModuleList, canActFor, canAccessPage, callModule, signToken, getWorkspacePath } = deps;
    const sign = signToken;

    const refusal = (reason, error) => ({ ok: false, status: 0, data: null, error, refused: true, reason });
    const cleanPath = (p) => String(p || '').split('?')[0].slice(0, 255);

    async function audit(entry) {
        log.info({ audit: 'module_background', ...entry }, `module '${entry.module_id}' ${entry.outcome} as user ${entry.user_id} -> ${entry.target_id || '-'} ${entry.method} ${entry.path || ''}${entry.reason ? ` (${entry.reason})` : ''}`);
        try {
            await run(
                'INSERT INTO core_module_background_audit (module_id, target_id, user_id, method, path, outcome, reason, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [entry.module_id, entry.target_id || null, entry.user_id, entry.method, entry.path || null, entry.outcome, entry.reason || null, entry.status ?? null]
            );
        } catch (err) {
            log.error({ err: err.message }, 'could not store the background audit row (the log line above is still written)');
        }
    }

    async function loadUser(userId) {
        const rows = await run(
            `SELECT u.id, u.username, u.status, u.account_type, u.registration_pending, u.group_id, r.role
             FROM setup_users u
             LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
             LEFT JOIN setup_roles r ON r.id = ur.role_id
             WHERE u.id = ?`, [userId]);
        if (!rows.length) return null;
        const u = rows[0];
        return {
            id: Number(u.id), username: u.username, status: u.status, account_type: u.account_type,
            registration_pending: Number(u.registration_pending) === 1, group_id: u.group_id,
            roles: rows.filter((x) => x.role).map((x) => x.role)
        };
    }

    // Shared checks 1, 3, 4 (and 2 when a target is given). Returns { user } or { refused: {reason,error} }.
    async function authorize(caller, userId, target) {
        const mod = getModuleList().find((m) => m.id === caller);
        if (!mod || mod.actsAsUsers !== true) {
            return { refused: { reason: 'not_declared', error: `Module '${caller}' does not declare "actsAsUsers": true in its manifest` } };
        }
        const optional = (mod.optionalCalls || []).find((o) => o.module === target) || null;
        if (target !== undefined && !(mod.requires || []).includes(target) && !optional) {
            return { refused: { reason: 'not_required', error: `Module '${caller}' does not list '${target}' in its manifest "requires" or "optionalCalls"` } };
        }
        const id = Number(userId);
        if (!Number.isInteger(id) || id <= 0) return { refused: { reason: 'user_unavailable', error: 'Invalid user id' } };
        const user = await loadUser(id);
        if (!user || !canLogin(user) || user.registration_pending) {
            return { refused: { reason: 'user_unavailable', error: 'The user does not exist or is not an active, standard account' } };
        }
        if (!(await canActFor(user, caller))) {
            return { refused: { reason: 'no_access', error: `The user may no longer use module '${caller}'` } };
        }
        if (optional && optional.page && !(await canAccessPage(user, caller, optional.page))) {
            return { refused: { reason: 'no_access', error: `The user does not hold page '${optional.page}' of module '${caller}'` } };
        }
        return { user };
    }

    // Never throws.
    async function callModuleAsUser(caller, userId, target, method, path, opts = {}) {
        const base = { module_id: caller, target_id: target, user_id: Number.isInteger(Number(userId)) ? Number(userId) : null, method: String(method || 'GET').toUpperCase(), path: cleanPath(path) };
        try {
            const a = await authorize(caller, userId, target);
            if (a.refused) {
                await audit({ ...base, outcome: 'refused', reason: a.refused.reason });
                return refusal(a.refused.reason, a.refused.error);
            }
            const token = sign({ sub: a.user.id, username: a.user.username, bg: { by: caller, target } }, { expiresIn: TOKEN_TTL });
            const { caller: _ignored, ...rest } = opts || {};
            const result = await callModule(`Bearer ${token}`, target, method, path, { ...rest, caller });
            await audit({ ...base, outcome: result.ok ? 'ok' : 'failed', status: result.status, reason: result.ok ? null : String(result.error || '').slice(0, 64) });
            return result;
        } catch (err) {
            log.error({ err: err.message, caller, target }, 'callModuleAsUser failed unexpectedly');
            return { ok: false, status: 0, data: null, error: err.message };
        }
    }

    // Never throws; same shape as getUserWorkspacePath.
    async function getUserWorkspacePathForUserId(caller, userId) {
        const base = { module_id: caller, target_id: null, user_id: Number.isInteger(Number(userId)) ? Number(userId) : null, method: 'WORKSPACE', path: null };
        try {
            const a = await authorize(caller, userId);
            if (a.refused) {
                await audit({ ...base, outcome: 'refused', reason: a.refused.reason });
                return { active: false, path: null, reason: 'forbidden' };
            }
            const r = await getWorkspacePath({ id: a.user.id });
            await audit({ ...base, outcome: r.active ? 'ok' : 'failed', reason: r.active ? null : r.reason });
            return r;
        } catch (err) {
            log.error({ err: err.message, caller }, 'getUserWorkspacePathForUserId failed unexpectedly');
            return { active: false, path: null, reason: 'forbidden' };
        }
    }

    return { callModuleAsUser, getUserWorkspacePathForUserId, authorize };
}

module.exports = { createModuleBackgroundService, ensureBackgroundAuditSchema, TOKEN_TTL };
