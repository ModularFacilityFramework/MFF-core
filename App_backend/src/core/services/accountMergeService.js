// Self-registration against an existing no-login record, and merging a registration into such a record.
//
// A no-login record (PI, student, contact) may already hold the person's real username and email. Both are unique in
// setup_users, so the registration is stored as its own pending row with a placeholder for whatever collides, and
// setup_registration_claims keeps what the person actually asked for and which record it matches. Nothing about the
// existing record changes until an administrator approves. Approval MERGES the pending row INTO the record: the record
// keeps its id (so everything that refers to it, in core and in every module, stays right), gets the registration's
// password and two-factor setup and becomes a login account; the pending row is removed. Every merge is logged in
// core_user_merge_log in the same transaction, with a snapshot of both rows (never a password hash or MFA secret).
//
// Two login accounts are never merged.
const crypto = require('crypto');
const { ensureDefaultRole, DEFAULT_ROLE } = require('./rolesService');
const { normalizePrimaries } = require('./groupPisService');
const { refusedName } = require('./reservedNames');

const PLACEHOLDER = '~reg-';                       // "~" cannot start a self-registered username
const USERNAME_TAKEN = 'Username already exists';
const EMAIL_TAKEN = 'An account with this email already exists';
const ALREADY_WAITING = 'A registration with this username or email is already waiting for approval. Please contact an administrator.';

class MergeError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.name = 'MergeError';
        this.status = status;
        Object.assign(this, extra);
    }
}

async function ensureRegistrationSchema(pool) {
    const conn = await pool.getConnection();
    try {
        await conn.query(`CREATE TABLE IF NOT EXISTS setup_registration_claims (
          user_id BIGINT NOT NULL PRIMARY KEY,
          target_user_id BIGINT NULL,
          requested_username VARCHAR(50) NOT NULL,
          requested_email VARCHAR(255) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE KEY uq_claim_username (requested_username),
          UNIQUE KEY uq_claim_email (requested_email),
          KEY idx_claim_target (target_user_id),
          CONSTRAINT fk_claim_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE,
          CONSTRAINT fk_claim_target FOREIGN KEY (target_user_id) REFERENCES setup_users(id) ON DELETE SET NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        await conn.query(`CREATE TABLE IF NOT EXISTS core_user_merge_log (
          id BIGINT AUTO_INCREMENT PRIMARY KEY,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          action ENUM('merge','reject') NOT NULL,
          performed_by BIGINT NULL,
          performed_by_username VARCHAR(50) NULL,
          source_user_id BIGINT NOT NULL,
          source_username VARCHAR(50) NOT NULL,
          target_user_id BIGINT NULL,
          target_username VARCHAR(50) NULL,
          details MEDIUMTEXT NOT NULL,
          KEY idx_merge_log_target (target_user_id),
          KEY idx_merge_log_source (source_user_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    } finally {
        conn.release();
    }
}

async function inTransaction(pool, fn) {
    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();
        try {
            const out = await fn(conn);
            await conn.commit();
            return out;
        } catch (err) {
            try { await conn.rollback(); } catch (_) { /* keep the original error */ }
            throw err;
        }
    } finally {
        conn.release();
    }
}

const isDuplicateKey = (err) => !!err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062);
const PROFILE_COLUMNS = ['university', 'company', 'faculty', 'institute', 'building', 'room', 'phone_number',
    'profile_link', 'photo_link', 'linkedin_link', 'group_website'];

// ── self-registration ──────────────────────────────────────────────────────

// Stores a self-registration. Returns { userId, matched: { id, username } | null }; "matched" is the no-login record
// this registration is waiting to be merged into. Throws MergeError(400) when the username or email belongs to a login
// account (or another waiting registration).
async function createRegistration(pool, data, passwordHash) {
    const username = String(data.username || '').trim();
    const email = String(data.email || '').trim();
    if (username.startsWith('~')) throw new MergeError(400, 'A username cannot start with "~"');
    try {
        return await inTransaction(pool, async (conn) => {
            const refused = await refusedName(conn, username);
            if (refused) throw new MergeError(refused.status, refused.message);
            const find = async (column, value) => (await conn.query(
                `SELECT id, username, account_type FROM setup_users WHERE ${column} = ? FOR UPDATE`, [value]))[0] || null;
            const byName = await find('username', username);
            if (byName && byName.account_type !== 'no_login') throw new MergeError(400, USERNAME_TAKEN);
            const waiting = await conn.query(
                'SELECT user_id FROM setup_registration_claims WHERE requested_username = ? OR requested_email = ?', [username, email]);
            if (waiting.length) throw new MergeError(400, ALREADY_WAITING);
            const byEmail = await find('email', email);
            if (byEmail && byEmail.account_type !== 'no_login') throw new MergeError(400, EMAIL_TAKEN);

            const token = `${PLACEHOLDER}${crypto.randomBytes(8).toString('hex')}`;
            const storedUsername = byName ? token : username;
            const storedEmail = byEmail ? `${token}@pending.invalid` : email;
            const result = await conn.query(
                `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, ${PROFILE_COLUMNS.join(', ')},
                     status, registration_pending)
                 VALUES (?, ?, ?, ?, ?, ${PROFILE_COLUMNS.map(() => '?').join(', ')}, 'inactive', 1)`,
                [storedUsername, passwordHash, data.first_name, data.last_name, storedEmail,
                    ...PROFILE_COLUMNS.map((c) => data[c] || null)]
            );
            const userId = Number(result.insertId);
            const matched = byName || byEmail;
            if (matched) {
                await conn.query(
                    'INSERT INTO setup_registration_claims (user_id, target_user_id, requested_username, requested_email) VALUES (?, ?, ?, ?)',
                    [userId, matched.id, username, email]);
            }
            // The default role is a real stored row from the start (see rolesService.js), not something the UI implies.
            await ensureDefaultRole(conn, userId);
            return { userId, matched: matched ? { id: Number(matched.id), username: matched.username } : null };
        });
    } catch (err) {
        if (isDuplicateKey(err)) throw new MergeError(400, ALREADY_WAITING);   // two registrations at the same moment
        throw err;
    }
}

const claimOf = async (conn, userId) => (await conn.query('SELECT * FROM setup_registration_claims WHERE user_id = ?', [userId]))[0] || null;

// Before anything activates a pending row: a registration that is waiting for a record cannot become an account of its
// own while that record holds its username or email. When both are free again (the record was deleted), the row gets
// them back. Returns when the row may be activated; throws MergeError(409, mergeRequired) otherwise.
async function releaseClaim(conn, userId) {
    const claim = await claimOf(conn, userId);
    if (!claim) return false;
    const taken = await conn.query('SELECT id FROM setup_users WHERE (username = ? OR email = ?) AND id <> ?',
        [claim.requested_username, claim.requested_email, userId]);
    if (taken.length) {
        throw new MergeError(409,
            `This registration (${claim.requested_username}) matches an existing no-login record: use "Approve & merge", or reject it.`,
            { mergeRequired: true, targetId: claim.target_user_id === null ? null : Number(claim.target_user_id) });
    }
    await conn.query('UPDATE setup_users SET username = ?, email = ? WHERE id = ?', [claim.requested_username, claim.requested_email, userId]);
    await conn.query('DELETE FROM setup_registration_claims WHERE user_id = ?', [userId]);
    return true;
}

const withoutSecrets = (row) => {
    if (!row) return null;
    const { password_hash, totp_secret, ...rest } = row;
    return rest;
};

async function writeLog(conn, entry) {
    await conn.query(
        `INSERT INTO core_user_merge_log (action, performed_by, performed_by_username, source_user_id, source_username,
             target_user_id, target_username, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [entry.action, entry.admin.id, entry.admin.username || null, entry.sourceId, entry.sourceUsername,
            entry.targetId ?? null, entry.targetUsername ?? null,
            JSON.stringify(entry.details, (k, v) => (typeof v === 'bigint' ? Number(v) : v))]
    );
}

// Rejecting a registration that is waiting for a record removes the pending row (it only holds the unapproved request,
// under a placeholder name) so the person can register again; the record is untouched. Logged. Returns null when the
// row is not such a registration, else { email, first_name, last_name } for the notification.
async function rejectClaimedRegistration(pool, userId, admin) {
    return inTransaction(pool, async (conn) => {
        const claim = await claimOf(conn, userId);
        if (!claim) return null;
        const row = (await conn.query('SELECT * FROM setup_users WHERE id = ? FOR UPDATE', [userId]))[0];
        if (!row || !row.registration_pending) return null;
        await writeLog(conn, {
            action: 'reject', admin, sourceId: userId, sourceUsername: claim.requested_username,
            targetId: claim.target_user_id, targetUsername: null,
            details: { registration: withoutSecrets(row), requested_email: claim.requested_email }
        });
        await conn.query('DELETE FROM setup_users WHERE id = ?', [userId]);
        return { email: claim.requested_email, first_name: row.first_name, last_name: row.last_name };
    });
}

// ── references to a user ───────────────────────────────────────────────────
// Every place core stores a user id. how:
//   move       the rows now belong to the record
//   combine    the same, but where the record already has that row (same unique key) its own is kept; the other is
//              copied into the merge log before it goes
//   roles      the record keeps its roles and gains any extra one the registration was given
//   credential the record's are removed, the registration's become the record's (it is their password they go with)
//   discard    one-time tokens and sessions: removed for both
//   claim      this file's own table
//   history    an audit trail of what happened under that id: never rewritten
const REFERENCES = [
    { table: 'core_file_uploads', column: 'uploaded_by', label: 'Uploaded files', how: 'move' },
    { table: 'core_tickets', column: 'user_id', label: 'Support tickets raised', how: 'move' },
    { table: 'core_feedback', column: 'user_id', label: 'Feedback sent', how: 'move' },
    { table: 'core_feedback', column: 'responded_by', label: 'Feedback answered', how: 'move' },
    { table: 'core_tags', column: 'created_by', label: 'Tags made', how: 'move' },
    { table: 'core_tickets', column: 'assigned_to_id', label: 'Support tickets assigned', how: 'move' },
    { table: 'core_ticket_responses', column: 'user_id', label: 'Support ticket replies', how: 'move' },
    { table: 'core_notifications', column: 'user_id', label: 'Notifications', how: 'move' },
    { table: 'core_comments', column: 'user_id', label: 'Comments', how: 'move' },
    { table: 'core_shares', column: 'owner_id', label: 'Items shared by them', how: 'move' },
    { table: 'core_shares', column: 'target_user_id', label: 'Items shared with them', how: 'move' },
    { table: 'core_app_branding', column: 'updated_by', label: 'Branding changes', how: 'move' },
    { table: 'core_settings', column: 'updated_by', label: 'Settings changes', how: 'move' },
    { table: 'setup_group_pis', column: 'user_id', label: 'Groups they are PI of', how: 'combine' },
    { table: 'setup_equipment_group_members', column: 'user_id', label: 'Equipment groups', how: 'combine' },
    { table: 'core_daily_report_recipients', column: 'user_id', label: 'Daily report recipient', how: 'combine' },
    { table: 'core_daily_report_sends', column: 'user_id', label: 'Daily reports sent to them', how: 'combine' },
    { table: 'core_daily_reports', column: 'made_by', label: 'Daily reports made', how: 'move' },
    { table: 'setup_module_access', column: 'subject_id', where: "subject_type = 'user'", label: 'Module access grants', how: 'combine' },
    { table: 'setup_module_page_access', column: 'subject_id', where: "subject_type = 'user'", label: 'Module page grants', how: 'combine' },
    { table: 'core_page_state', column: 'user_id', label: 'Saved page settings', how: 'combine' },
    { table: 'setup_user_preferences', column: 'user_id', label: 'Preferences', how: 'combine' },
    { table: 'setup_user_roles', column: 'user_id', label: 'Roles', how: 'roles' },
    { table: 'setup_linux_accounts', column: 'user_id', label: 'Linux account', how: 'move' },
    { table: 'setup_linux_accounts', column: 'updated_by', label: 'Linux account changes', how: 'history' },
    { table: 'setup_job_access', column: 'user_id', label: 'Job system access', how: 'move' },
    { table: 'setup_job_access', column: 'updated_by', label: 'Job system changes', how: 'history' },
    { table: 'setup_mfa_recovery_codes', column: 'user_id', label: 'Two-factor recovery codes', how: 'credential' },
    { table: 'setup_mfa_setup_pending', column: 'user_id', label: 'Unfinished two-factor setup', how: 'discard' },
    { table: 'setup_mfa_email_otp', column: 'user_id', label: 'E-mailed sign-in codes', how: 'discard' },
    { table: 'setup_password_resets', column: 'user_id', label: 'Password-reset links', how: 'discard' },
    { table: 'core_refresh_tokens', column: 'user_id', label: 'Sign-in sessions', how: 'discard' },
    { table: 'setup_registration_claims', column: 'user_id', label: 'Registration request', how: 'claim' },
    { table: 'setup_registration_claims', column: 'target_user_id', label: 'Registrations matched to it', how: 'claim' },
    { table: 'core_module_background_audit', column: 'user_id', label: 'Background-call audit entries', how: 'history' },
    { table: 'core_nucleo_jobs', column: 'requested_by', label: 'Nucleo jobs asked for', how: 'history' }
];
// Comma-separated user ids in setup_user_preferences.
const ID_LIST_COLUMNS = ['ticket_notification_user_ids', 'project_info_user_ids', 'user_management_user_ids'];

const quote = (name) => `\`${String(name).replace(/`/g, '``')}\``;
const whereRef = (ref) => `${quote(ref.column)} = ?${ref.where ? ` AND ${ref.where}` : ''}`;
const countRows = async (conn, ref, id) => Number((await conn.query(`SELECT COUNT(*) AS n FROM ${quote(ref.table)} WHERE ${whereRef(ref)}`, [id]))[0].n);

// The references that exist in THIS database, plus any foreign key to setup_users that the list above does not know
// (a table added later, or left over): a merge must not silently lose rows through it.
async function referencesHere(conn) {
    const columns = new Set((await conn.query(
        'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
    )).map((r) => `${r.t}.${r.c}`));
    const known = REFERENCES.filter((r) => columns.has(`${r.table}.${r.column}`));
    const foreignKeys = await conn.query(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = 'setup_users' AND REFERENCED_COLUMN_NAME = 'id'`);
    const unknown = foreignKeys.filter((k) => !REFERENCES.some((r) => r.table === k.t && r.column === k.c))
        .map((k) => ({ table: k.t, column: k.c }));
    return { known, unknown };
}

async function linuxAccountsOf(conn, userIds) {
    try {
        return await conn.query('SELECT name FROM setup_linux_accounts WHERE user_id IN (?, ?)', userIds);
    } catch (err) {
        if (err && err.errno === 1146) return [];     // not made yet on this database
        throw err;
    }
}

// People the job system knows by their user name.
async function jobNamesOf(conn, userIds) {
    try {
        return await conn.query('SELECT username FROM setup_job_access WHERE user_id IN (?, ?)', userIds);
    } catch (err) {
        if (err && err.errno === 1146) return [];     // not made yet on this database
        throw err;
    }
}

const idList = (text) => String(text || '').split(',').map((s) => s.trim()).filter(Boolean);

// ── suggestions ────────────────────────────────────────────────────────────

const plain = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const stem = (username) => String(username || '').trim().toLowerCase().replace(/[._-]\d{1,3}$/, '');
const localPart = (email) => String(email || '').toLowerCase().split('@')[0];

// How likely a no-login record is the same person as a registration: { score, reasons }.
function matchScore(registration, record) {
    const reasons = [];
    let score = 0;
    const add = (points, reason) => { score += points; reasons.push(reason); };
    if (registration.target_id && registration.target_id === record.id) add(1000, 'registered with this record\'s username or email');
    const a = String(registration.username || '').toLowerCase();
    const b = String(record.username || '').toLowerCase();
    if (a && a === b) add(100, 'same username');
    else if (stem(a) && stem(a) === stem(b)) add(80, `username ${registration.username} looks like a copy of ${record.username}`);
    else if (plain(b).length >= 4 && plain(a).startsWith(plain(b)) && plain(a).length - plain(b).length <= 2) add(40, 'similar username');
    if (registration.email && String(registration.email).toLowerCase() === String(record.email || '').toLowerCase()) add(90, 'same email');
    else if (localPart(registration.email).length >= 4 && localPart(registration.email) === localPart(record.email)) add(30, 'same name before the @ in the email');
    const [f1, l1, f2, l2] = [registration.first_name, registration.last_name, record.first_name, record.last_name].map(plain);
    if (l1 && f1 === f2 && l1 === l2) add(70, 'same first and last name');
    else if (l1 && f1 === l2 && l1 === f2) add(60, 'first and last name swapped');
    else if (l1 && l1 === l2 && f1[0] && f1[0] === f2[0]) add(35, 'same last name and first initial');
    return { score, reasons };
}

const userRow = async (conn, id, lock = false) => (await conn.query(`SELECT * FROM setup_users WHERE id = ?${lock ? ' FOR UPDATE' : ''}`, [id]))[0] || null;

// The registration as the person made it (the requested username/email, not the placeholders).
const asRequested = (row, claim) => ({
    ...row,
    username: claim ? claim.requested_username : row.username,
    email: claim ? claim.requested_email : row.email
});

// null when `row` may be merged into a record, else the reason it may not.
function sourceProblem(row) {
    if (row.account_type !== 'standard') return 'The first account is not a registration: it cannot log in.';
    if (row.last_login) return 'This account has already been used to log in, so it is a real login account, not a registration waiting for approval.';
    if (!row.registration_pending && row.status === 'active') return 'This is an active login account. Only a registration that is waiting, or an inactive account that never logged in, can be merged.';
    if (!String(row.password_hash || '').startsWith('$2')) return 'This account has no password to give to the record.';
    return null;
}

async function mergeCandidates(pool, sourceId) {
    const conn = await pool.getConnection();
    try {
        const row = await userRow(conn, sourceId);
        if (!row) throw new MergeError(404, 'User not found');
        const claim = await claimOf(conn, sourceId);
        const source = asRequested(row, claim);
        const targetId = claim && claim.target_user_id !== null ? Number(claim.target_user_id) : null;
        const records = (await conn.query(
            `SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.status, g.group_name, j.name AS job_position
             FROM setup_users u LEFT JOIN setup_groups g ON g.id = u.group_id LEFT JOIN setup_job_positions j ON j.id = u.job_position_id
             WHERE u.account_type = 'no_login' AND u.registration_pending = 0 AND u.id <> ?
             ORDER BY u.first_name, u.last_name, u.username, u.id`, [sourceId])).map((r) => ({ ...r, id: Number(r.id) }));
        const suggestions = records
            .map((r) => ({ ...r, ...matchScore({ ...source, target_id: targetId }, r) }))
            .filter((r) => r.score >= 30)
            .sort((x, y) => y.score - x.score)
            .slice(0, 10);
        return {
            source: {
                id: Number(row.id), username: source.username, email: source.email,
                first_name: row.first_name, last_name: row.last_name
            },
            problem: sourceProblem(row),
            linked_target_id: targetId,
            suggestions,
            records
        };
    } finally {
        conn.release();
    }
}

// ── the plan: exactly what a merge would do ────────────────────────────────

const FIELDS = [
    ['username', 'Username'], ['first_name', 'First name'], ['last_name', 'Last name'], ['email', 'Email'],
    ['group_id', 'Group'], ['job_position_id', 'Job position'], ['university', 'University'], ['company', 'Company'],
    ['faculty', 'Faculty'], ['institute', 'Institute'], ['building', 'Building'], ['room', 'Room'],
    ['phone_number', 'Phone number'], ['profile_link', 'Profile link'], ['photo_link', 'Photo link'],
    ['linkedin_link', 'LinkedIn link'], ['group_website', 'Group website'], ['notes', 'Notes']
];
const blank = (v) => v === null || v === undefined || v === '';

const roleNames = async (conn, id) => (await conn.query(
    'SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.role', [id])).map((r) => r.role);

async function buildPlan(conn, { sourceId, targetId, choices = {}, admin, workspaceHasFiles }, lock = false) {
    if (!Number.isInteger(sourceId) || !Number.isInteger(targetId) || sourceId <= 0 || targetId <= 0) throw new MergeError(400, 'Choose the two accounts to merge');
    if (sourceId === targetId) throw new MergeError(400, 'An account cannot be merged into itself');
    if (!choices || typeof choices !== 'object' || Array.isArray(choices)) throw new MergeError(400, 'choices must be an object');
    for (const [field, from] of Object.entries(choices)) {
        if (!FIELDS.some(([f]) => f === field) || !['record', 'registration'].includes(from)) throw new MergeError(400, `Unknown choice: ${field}`);
    }
    // Always lock in id order, so two merges cannot dead-lock each other.
    const rows = {};
    for (const id of [sourceId, targetId].sort((a, b) => a - b)) rows[id] = await userRow(conn, id, lock);
    const sourceRow = rows[sourceId];
    const targetRow = rows[targetId];
    if (!sourceRow || !targetRow) throw new MergeError(404, 'One of the two accounts no longer exists');
    const claim = await claimOf(conn, sourceId);
    const requested = asRequested(sourceRow, claim);

    const blockers = [];
    const warnings = [];
    if (targetRow.account_type === 'standard' && sourceRow.account_type === 'standard') {
        const targetReason = targetRow.registration_pending ? 'The chosen record is itself a registration.' : 'The chosen record is already a login account.';
        blockers.push(`Both are login accounts, and two login accounts are never merged. ${targetReason}`);
    } else if (targetRow.account_type !== 'no_login') {
        blockers.push('The record to keep must be a no-login record.');
    }
    const problem = sourceProblem(sourceRow);
    if (problem) blockers.push(problem);

    const groupNames = new Map((await conn.query('SELECT id, group_name FROM setup_groups')).map((g) => [Number(g.id), g.group_name]));
    const jobNames = new Map((await conn.query('SELECT id, name FROM setup_job_positions')).map((j) => [Number(j.id), j.name]));
    const display = (field, v) => {
        if (blank(v)) return '';
        if (field === 'group_id') return groupNames.get(Number(v)) || `group ${v}`;
        if (field === 'job_position_id') return jobNames.get(Number(v)) || `job position ${v}`;
        return String(v);
    };

    const values = {};
    const fields = [];
    for (const [field, label] of FIELDS) {
        const record = targetRow[field];
        const registration = requested[field];
        let from = 'record';
        let choice = false;
        if (blank(record) && !blank(registration)) from = 'registration';
        else if (!blank(record) && !blank(registration) && String(record) !== String(registration)) {
            choice = true;
            from = choices[field] || 'record';
        }
        values[field] = from === 'registration' ? registration : record;
        if (blank(record) && blank(registration)) continue;
        fields.push({
            field, label, record: display(field, record), registration: display(field, registration),
            result: display(field, values[field]), from, choice
        });
    }
    for (const [column, label] of [['username', 'username'], ['email', 'email address']]) {
        const clash = await conn.query(`SELECT id, username FROM setup_users WHERE ${column} = ? AND id NOT IN (?, ?)`, [values[column], sourceId, targetId]);
        if (clash.length) blockers.push(`The ${label} ${values[column]} belongs to another account (#${clash[0].id}).`);
        if (String(values[column]).startsWith('~')) blockers.push(`Choose a real ${label}.`);
    }

    // A Linux account is the user name, and a person has one.
    const linux = await linuxAccountsOf(conn, [sourceId, targetId]);
    if (linux.length > 1) blockers.push('Both accounts have a Linux account: only one person can keep one.');
    for (const account of linux) {
        if (account.name !== values.username) blockers.push(`The Linux account "${account.name}" belongs to this person: keep the user name ${account.name}.`);
    }

    const jobs = await jobNamesOf(conn, [sourceId, targetId]);
    if (jobs.length > 1) blockers.push('Both accounts are in the job system: only one person can keep one place there.');
    for (const job of jobs) {
        if (job.username !== values.username) blockers.push(`The job system knows this person as "${job.username}": keep the user name ${job.username}.`);
    }

    // The merged account is a login account: its user name must be one a person may have.
    const refused = await refusedName(conn, values.username);
    if (refused) blockers.push(`${values.username}: ${refused.message}`);

    const sourceRoles = await roleNames(conn, sourceId);
    const targetRoles = await roleNames(conn, targetId);
    const gained = sourceRoles.filter((r) => !targetRoles.includes(r) && !(r === DEFAULT_ROLE && targetRoles.length));
    let resultRoles = [...targetRoles, ...gained].sort();
    if (!resultRoles.length) resultRoles = [DEFAULT_ROLE];
    if (resultRoles.includes('developer') && !(admin && (admin.roles || []).includes('developer'))) {
        blockers.push('The result would be a login with the developer role. Only a developer can approve that.');
    }
    const strong = resultRoles.filter((r) => r !== DEFAULT_ROLE);
    if (strong.length) warnings.push(`Whoever made this registration will be able to log in with these roles: ${strong.join(', ')}. Check it is really that person.`);

    const emailsDiffer = !blank(targetRow.email) && String(targetRow.email).toLowerCase() !== String(requested.email).toLowerCase();
    if (emailsDiffer) warnings.push(`The email addresses differ (record: ${targetRow.email}; registration: ${requested.email}). The one you keep receives the approval message and password-reset links.`);
    if (plain(targetRow.last_name) !== plain(requested.last_name) || plain(targetRow.first_name) !== plain(requested.first_name)) {
        warnings.push(`The names differ (record: ${targetRow.first_name} ${targetRow.last_name}; registration: ${requested.first_name} ${requested.last_name}). Check it is the same person.`);
    }
    if (!sourceRow.totp_enabled) warnings.push('Two-factor sign-in was not set up during registration: it will be asked for at the first login.');

    const { known, unknown } = await referencesHere(conn);
    for (const ref of unknown) {
        const n = await countRows(conn, ref, sourceId);
        if (n) blockers.push(`${ref.table}.${ref.column} holds ${n} row(s) for the account being removed and core does not know how to move them. Nothing was changed.`);
    }
    const moved = [];
    const kept = [];
    const dropped = [];
    for (const ref of known) {
        if (ref.how === 'claim') continue;
        const fromSource = await countRows(conn, ref, sourceId);
        const onTarget = await countRows(conn, ref, targetId);
        const entry = (count) => ({ table: ref.table, column: ref.column, label: ref.label, count });
        if (onTarget && !['discard', 'credential'].includes(ref.how)) kept.push(entry(onTarget));
        if (!fromSource) continue;
        if (ref.how === 'discard') dropped.push(entry(fromSource));
        else if (ref.how === 'history') warnings.push(`${fromSource} ${ref.label.toLowerCase()} stay under the old id ${sourceId} (an audit trail is not rewritten).`);
        else if (ref.how !== 'roles') moved.push(entry(fromSource));
    }
    const lists = [];
    if (known.some((r) => r.table === 'setup_user_preferences')) {
        const prefs = await conn.query(`SELECT id, ${ID_LIST_COLUMNS.join(', ')} FROM setup_user_preferences`);
        for (const row of prefs) {
            for (const column of ID_LIST_COLUMNS) {
                const ids = idList(row[column]);
                if (ids.includes(String(sourceId))) {
                    lists.push({ rowId: Number(row.id), column, value: [...new Set(ids.map((i) => (i === String(sourceId) ? String(targetId) : i)))].join(',') });
                }
            }
        }
    }
    if (lists.length) moved.push({ table: 'setup_user_preferences', column: 'notification lists', label: 'Notification recipient lists', count: lists.length });
    if (workspaceHasFiles && await workspaceHasFiles(sourceId)) {
        warnings.push(`The workspace folder of the removed account (named ${sourceId}) has files. They are not moved: move them to folder ${targetId} by hand.`);
    }
    if (!sourceRow.registration_pending) {
        warnings.push(`The removed account was not waiting for approval, so it may have been picked somewhere in a module. Module data that refers to id ${sourceId} is not updated.`);
    }

    const changes = [
        `Record #${targetId} keeps its id and becomes a login account with the username ${values.username}.`,
        targetRow.status === 'active' ? 'It stays active.' : 'It changes from inactive to active.',
        sourceRow.totp_enabled ? 'Its password and two-factor sign-in come from the registration.' : 'Its password comes from the registration.',
        `Its roles will be: ${resultRoles.join(', ')}.`,
        `The registration #${sourceId} (${requested.username}) is removed.`
    ];

    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(
        { sourceRow, targetRow, claim, sourceRoles, targetRoles, values, moved, kept, dropped, lists },
        (k, v) => (typeof v === 'bigint' ? Number(v) : v))).digest('hex');

    const person = (row, extra) => ({
        id: Number(row.id), username: row.username, email: row.email, first_name: row.first_name, last_name: row.last_name,
        status: row.status, account_type: row.account_type, ...extra
    });
    return {
        public: {
            source: person(requested, { registration_pending: !!sourceRow.registration_pending, two_factor_set_up: !!sourceRow.totp_enabled, roles: sourceRoles }),
            target: person(targetRow, { group_name: groupNames.get(Number(targetRow.group_id)) || null, job_position: jobNames.get(Number(targetRow.job_position_id)) || null, roles: targetRoles }),
            result_username: values.username, result_email: values.email, result_roles: resultRoles,
            fields, changes, kept, moved, dropped, warnings, blockers, fingerprint
        },
        sourceRow, targetRow, claim, requested, values, known, lists, gained, targetRoles, sourceRoles
    };
}

async function previewMerge(pool, options) {
    // One consistent snapshot for the whole preview.
    return inTransaction(pool, async (conn) => (await buildPlan(conn, options)).public);
}

// Do the merge the administrator previewed. Everything, the log entry included, is one transaction.
async function applyMerge(pool, options) {
    const { sourceId, targetId, fingerprint, admin } = options;
    try {
        return await inTransaction(pool, async (conn) => {
            const plan = await buildPlan(conn, options, true);
            if (plan.public.blockers.length) throw new MergeError(409, plan.public.blockers[0], { blockers: plan.public.blockers });
            if (!fingerprint || fingerprint !== plan.public.fingerprint) {
                throw new MergeError(409, 'These accounts changed since the preview (or nothing was previewed). Review the changes again.', { stale: true });
            }
            const { known, values, sourceRow, targetRow, claim } = plan;
            const removedRows = {};

            if (known.some((r) => r.table === 'setup_group_pis')) {
                // If the removed account was the primary PI of a group the record is also in, the record becomes primary.
                await conn.query(`UPDATE setup_group_pis t JOIN setup_group_pis s ON s.group_id = t.group_id AND s.user_id = ? AND s.is_primary = 1
                    SET t.is_primary = 1 WHERE t.user_id = ?`, [sourceId, targetId]);
            }
            for (const ref of known) {
                const table = quote(ref.table);
                const column = quote(ref.column);
                const and = ref.where ? ` AND ${ref.where}` : '';
                if (ref.how === 'move') {
                    await conn.query(`UPDATE ${table} SET ${column} = ? WHERE ${whereRef(ref)}`, [targetId, sourceId]);
                } else if (ref.how === 'combine') {
                    await conn.query(`UPDATE IGNORE ${table} SET ${column} = ? WHERE ${whereRef(ref)}`, [targetId, sourceId]);
                    const left = await conn.query(`SELECT * FROM ${table} WHERE ${whereRef(ref)}`, [sourceId]);
                    if (left.length) {
                        removedRows[ref.table] = left;
                        await conn.query(`DELETE FROM ${table} WHERE ${column} = ?${and}`, [sourceId]);
                    }
                } else if (ref.how === 'credential') {
                    await conn.query(`DELETE FROM ${table} WHERE ${whereRef(ref)}`, [targetId]);
                    await conn.query(`UPDATE ${table} SET ${column} = ? WHERE ${whereRef(ref)}`, [targetId, sourceId]);
                } else if (ref.how === 'discard') {
                    await conn.query(`DELETE FROM ${table} WHERE ${column} IN (?, ?)`, [sourceId, targetId]);
                } else if (ref.how === 'roles') {
                    for (const role of plan.gained) {
                        await conn.query(`INSERT IGNORE INTO setup_user_roles (user_id, role_id, assigned_at)
                            SELECT ?, id, NOW() FROM setup_roles WHERE role = ?`, [targetId, role]);
                    }
                    await conn.query(`DELETE FROM ${table} WHERE ${column} = ?`, [sourceId]);
                }
            }
            if (known.some((r) => r.table === 'setup_registration_claims')) {
                await conn.query('DELETE FROM setup_registration_claims WHERE user_id IN (?, ?)', [sourceId, targetId]);
                await conn.query('UPDATE setup_registration_claims SET target_user_id = ? WHERE target_user_id = ?', [targetId, sourceId]);
            }
            for (const list of plan.lists) {
                await conn.query(`UPDATE setup_user_preferences SET ${quote(list.column)} = ? WHERE id = ?`, [list.value, list.rowId]);
            }
            // Nothing that should have moved may be left: deleting the row would take it with it.
            for (const ref of known) {
                if (ref.how === 'history' || ref.how === 'claim') continue;
                if (await countRows(conn, ref, sourceId)) throw new Error(`merge: ${ref.table}.${ref.column} still refers to user ${sourceId}`);
            }
            // The registration row goes first: its username / email may be the ones the record takes over.
            await conn.query('DELETE FROM setup_users WHERE id = ?', [sourceId]);
            const set = FIELDS.map(([f]) => f);
            await conn.query(
                `UPDATE setup_users SET ${set.map((f) => `${quote(f)} = ?`).join(', ')}, account_type = 'standard', status = 'active',
                     registration_pending = 0, password_hash = ?, totp_secret = ?, totp_enabled = ?, workspace_storage_enabled = ?
                 WHERE id = ?`,
                [...set.map((f) => (values[f] === undefined ? null : values[f])), sourceRow.password_hash, sourceRow.totp_secret,
                    sourceRow.totp_enabled ? 1 : 0, targetRow.workspace_storage_enabled || sourceRow.workspace_storage_enabled ? 1 : 0, targetId]);
            await ensureDefaultRole(conn, targetId);
            if (known.some((r) => r.table === 'setup_group_pis')) await normalizePrimaries(conn);
            await writeLog(conn, {
                action: 'merge', admin, sourceId, sourceUsername: plan.requested.username, targetId, targetUsername: values.username,
                details: {
                    record_before: withoutSecrets(targetRow), registration: withoutSecrets(sourceRow),
                    requested: claim ? { username: claim.requested_username, email: claim.requested_email } : null,
                    choices: options.choices || {}, fields: plan.public.fields,
                    roles: { record_before: plan.targetRoles, registration: plan.sourceRoles, after: plan.public.result_roles },
                    moved: plan.public.moved, kept: plan.public.kept, dropped: plan.public.dropped, removed_rows: removedRows
                }
            });
            return {
                targetId, username: values.username, email: values.email, first_name: values.first_name, last_name: values.last_name,
                registered_username: plan.requested.username, registered_email: plan.requested.email
            };
        });
    } catch (err) {
        if (isDuplicateKey(err)) throw new MergeError(409, 'The username or email was taken while merging. Nothing was changed; review the changes again.', { stale: true });
        throw err;
    }
}

async function listMergeLog(pool, limit = 200) {
    const rows = await pool.query(
        `SELECT id, created_at, action, performed_by, performed_by_username, source_user_id, source_username,
                target_user_id, target_username FROM core_user_merge_log ORDER BY id DESC LIMIT ?`, [limit]);
    return rows.map((r) => ({ ...r }));
}

module.exports = {
    ensureRegistrationSchema, createRegistration, releaseClaim, rejectClaimedRegistration, mergeCandidates,
    previewMerge, applyMerge, listMergeLog, matchScore, claimOf, MergeError, REFERENCES, ID_LIST_COLUMNS,
    USERNAME_TAKEN, EMAIL_TAKEN, ALREADY_WAITING
};
