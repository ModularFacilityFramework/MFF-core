// Account type and registration state of a user (setup_users).
//   account_type         'standard' (can log in) | 'no_login' (a contact/record: never logs in, whatever its status)
//   status               'active' | 'inactive' - applies to EVERY account, login or not
//   registration_pending 1 only for a self-registration that awaits an admin's decision. This is its own state:
//                        "inactive" no longer means "pending approval", so the approval list shows real registrations
//                        only - never no-login contacts and never accounts an admin deliberately disabled.
// Login is allowed only for account_type = 'standard' AND status = 'active' (plus the password/MFA checks).
// schema.sql is the source of truth for new installs; ensureAccountSchema() gives an existing deployment the same
// shape at startup (idempotent), so a plain pull + restart is enough.

const NO_LOGIN_HASH = '!no_login';          // not a bcrypt string: bcrypt.compare() is always false
const ACCOUNT_TYPES = ['standard', 'no_login'];
const STATUSES = ['active', 'inactive'];
const PASSWORD_RULE = /^(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9]).{8,}$/;   // same rule as registration / reset

const canLogin = (user) => !!user && user.account_type === 'standard' && user.status === 'active';

async function ensureAccountSchema(pool) {
    const conn = await pool.getConnection();
    try {
        const has = async (col) => (await conn.query(
            "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'setup_users' AND COLUMN_NAME = ?", [col])).length > 0;
        let addedType = false;
        let addedPending = false;
        if (!(await has('account_type'))) {
            await conn.query("ALTER TABLE setup_users ADD COLUMN account_type ENUM('standard','no_login') NOT NULL DEFAULT 'standard'");
            addedType = true;
        }
        if (!(await has('registration_pending'))) {
            await conn.query('ALTER TABLE setup_users ADD COLUMN registration_pending TINYINT(1) NOT NULL DEFAULT 0');
            addedPending = true;
        }
        let backfilled = 0;
        if (addedPending) {
            // Until now an inactive account WAS "pending approval" (the only way to tell). Keep what an admin sees
            // today: inactive standard accounts that never logged in stay in the approval list, once.
            const r = await conn.query("UPDATE setup_users SET registration_pending = 1 WHERE status = 'inactive' AND account_type = 'standard' AND last_login IS NULL");
            backfilled = Number(r.affectedRows || 0);
        }
        return { addedType, addedPending, backfilled };
    } finally {
        conn.release();
    }
}

module.exports = { ensureAccountSchema, canLogin, NO_LOGIN_HASH, ACCOUNT_TYPES, STATUSES, PASSWORD_RULE };
