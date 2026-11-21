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

// Optional profile columns a no-login account may carry (same names as setup_users; empty becomes NULL).
const NO_LOGIN_OPTIONAL_FIELDS = ['university', 'company', 'faculty', 'institute', 'building', 'room', 'phone_number',
    'profile_link', 'linkedin_link', 'group_website'];
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Validates + normalises the body of POST /users/no-login (a record-only person: no password, no login).
// Returns { error } (a plain message for a 400) or { value } ready to INSERT. Required, as in the old app:
// username, first_name, last_name, email. Pure - no database access (uniqueness and existence of group /
// job position are checked by the route).
function normalizeNoLoginInput(body) {
    const b = body || {};
    const text = (v) => (v === undefined || v === null ? '' : String(v).trim());
    const value = { username: text(b.username), first_name: text(b.first_name), last_name: text(b.last_name), email: text(b.email) };
    if (!value.username || !value.first_name || !value.last_name || !value.email) {
        return { error: 'Username, first name, last name and email are required' };
    }
    if (value.username.length > 50) return { error: 'Username can be at most 50 characters' };
    if (value.first_name.length > 100 || value.last_name.length > 100) return { error: 'First and last name can be at most 100 characters' };
    if (value.email.length > 255 || !EMAIL_SHAPE.test(value.email)) return { error: 'Enter a valid email address' };
    const status = b.status === undefined || b.status === null || b.status === '' ? 'active' : b.status;
    if (!STATUSES.includes(status)) return { error: 'Invalid status. Must be "active" or "inactive"' };
    value.status = status;
    for (const f of NO_LOGIN_OPTIONAL_FIELDS) value[f] = text(b[f]) || null;
    const gid = b.group_id === undefined || b.group_id === null || b.group_id === '' ? null : Number(b.group_id);
    if (gid !== null && !(Number.isInteger(gid) && gid > 0)) return { error: 'Unknown group' };
    value.group_id = gid;
    const jid = b.job_position_id === undefined || b.job_position_id === null || b.job_position_id === '' ? null : Number(b.job_position_id);
    if (jid !== null && !(Number.isInteger(jid) && jid > 0)) return { error: 'Unknown job position' };
    value.job_position_id = jid;
    return { value };
}

module.exports = { ensureAccountSchema, canLogin, NO_LOGIN_HASH, ACCOUNT_TYPES, STATUSES, PASSWORD_RULE, normalizeNoLoginInput, NO_LOGIN_OPTIONAL_FIELDS };
