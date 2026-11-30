const crypto = require('crypto');
const bcrypt = require('bcrypt');
const signOutEvents = require('./signOutEvents');
const { findRole } = require('./rolesService');

// Same value install/create-admin-user.js and install/generate-predetermined-users.js
// already hardcode - deliberately not pulling in config/app.js here, since that module
// throws at require-time if JWT secrets aren't set, which this has no need to depend on.
const SALT_ROUNDS = 10;

const DEFAULT_ROLE = 'facility_user';

// Excludes 0/O, 1/l/I - the classic hand-transcription-ambiguous set - since a password
// here might occasionally need to be typed by hand if a QR scan fails.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const PASSWORD_LENGTH = 12;

function generatePassword() {
    let pw = '';
    // crypto.randomInt, not randomBytes()%alphabet.length - avoids the modulo bias a
    // non-power-of-two alphabet length would otherwise introduce.
    for (let i = 0; i < PASSWORD_LENGTH; i++) {
        pw += PASSWORD_ALPHABET[crypto.randomInt(0, PASSWORD_ALPHABET.length)];
    }
    return pw;
}

// Same FRONTEND_URL config.frontendUrl (utils/emailLinks.js) already builds every other
// login link in the app from - read directly from process.env rather than require()-ing
// config/app.js, for the same reason noted above (SALT_ROUNDS).
function getLoginUrl() {
    const base = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    return base ? `${base}/login` : '';
}

// Embeds the username/password directly in the login link itself (?username=...&password=...)
// so opening it - from a QR scan or by tapping it - logs the tester straight in with no form
// to fill in by hand. LoginPage.js only ever honors these query params when the backend
// reports deploymentMode: 'predetermined' - this is deliberately not something a standard
// deployment's login page will act on, since shipping credentials in a URL (browser history,
// server/proxy logs) is only acceptable here because predetermined mode is explicitly for
// low-stakes anonymous test accounts with no real facility data behind them.
function buildAutoLoginUrl(loginUrl, username, password) {
    if (!loginUrl) return '';
    const url = new URL(loginUrl);
    url.searchParams.set('username', username);
    url.searchParams.set('password', password);
    return url.toString();
}

// Shared by every function in this file that touches tester### accounts - refuses to run
// against anything but a database whose core_deployment_mode row is 'predetermined', so
// none of this can ever be pointed at a standard/production database by mistake.
async function assertPredeterminedMode(conn, actionDescription) {
    const modeRows = await conn.query('SELECT mode FROM core_deployment_mode WHERE id = 1');
    const mode = modeRows[0]?.mode;
    if (mode !== 'predetermined') {
        throw new Error(
            `Refusing to run: this database's deployment mode is '${mode || 'unset'}', not 'predetermined'. ` +
            `This ${actionDescription} and must never be run against a standard/production database. ` +
            `See docs/MFF-Core_predetermined-mode.md.`
        );
    }
}

/**
 * Bulk-creates `count` predetermined test accounts (tester001, tester002, ...), each its
 * own random password. Shared by install/generate-predetermined-users.js (CLI, writes QR
 * PNGs + credentials.csv to disk) and predeterminedTestersRoutes.js (admin UI, streams an
 * .xlsx back) so the account-creation/safety logic lives in exactly one place - only the
 * output format differs between the two callers.
 *
 * Refuses to run against anything but a database whose core_deployment_mode row is
 * 'predetermined', and unless FRONTEND_URL is set in .env - see
 * docs/MFF-Core_predetermined-mode.md. Safe to re-run: numbering continues from the
 * highest existing tester### username rather than starting over, so a later batch never
 * collides with or overwrites an earlier one.
 */
async function generatePredeterminedUsers(pool, { count, role = DEFAULT_ROLE } = {}) {
    if (!Number.isInteger(count) || count < 1) {
        throw new Error('count must be a positive integer');
    }

    const loginUrl = getLoginUrl();
    if (!loginUrl) {
        throw new Error(
            'Refusing to run: FRONTEND_URL is not set in .env. The whole point of this run is a ' +
            'scannable QR code that gets a tester to the login page, not just credentials to type ' +
            'somewhere else - set FRONTEND_URL first (same variable every other link in the app ' +
            'already uses), then re-run. See docs/MFF-Core_predetermined-mode.md.'
        );
    }

    const conn = await pool.getConnection();
    try {
        await assertPredeterminedMode(conn, 'bulk-creates test accounts');

        const storedRole = await findRole(conn, role);
        if (!storedRole) {
            throw new Error(`Role '${role}' does not exist in the setup_roles table — was schema.sql imported?`);
        }

        const existing = await conn.query("SELECT username FROM setup_users WHERE username REGEXP '^tester[0-9]+$'");
        const highest = existing.reduce((max, row) => {
            const n = parseInt(row.username.slice('tester'.length), 10);
            return Number.isFinite(n) && n > max ? n : max;
        }, 0);
        const startNumber = highest + 1;
        const endNumber = highest + count;
        const padWidth = Math.max(3, String(endNumber).length);

        const created = [];
        const failed = [];
        for (let n = startNumber; n <= endNumber; n++) {
            const username = `tester${String(n).padStart(padWidth, '0')}`;
            const password = generatePassword();
            try {
                const hash = await bcrypt.hash(password, SALT_ROUNDS);
                const result = await conn.query(
                    `INSERT INTO setup_users (username, first_name, last_name, email, password_hash, status, created_at)
                     VALUES (?, 'Test', 'User', ?, ?, 'active', NOW())`,
                    [username, `${username}@predetermined.local`, hash]
                );
                const userId = Number(result.insertId);
                await conn.query(
                    'INSERT INTO setup_user_roles (user_id, role_id, assigned_at) VALUES (?, ?, NOW())',
                    [userId, storedRole.id]
                );
                created.push({ username, password, role });
            } catch (err) {
                failed.push({ username, error: err.message });
            }
        }

        return { created, failed, loginUrl };
    } finally {
        conn.release();
    }
}

// A tester account that holds the developer role is a developer's account (developerAccounts.js): its password and
// status are changed only when the caller says it may (includeDevelopers).
const NOT_A_DEVELOPER = `NOT IN (SELECT dur.user_id FROM setup_user_roles dur
    JOIN setup_roles dr ON dr.id = dur.role_id WHERE dr.role = 'developer')`;

/**
 * Resets the password of every existing tester### account to a fresh random one and
 * returns the new plaintext passwords - the only way to recover usable credentials for
 * testers whose original password was never saved anywhere, since password_hash is a
 * one-way bcrypt hash and the original plaintext cannot be read back out of it. Creates
 * no accounts and deletes none; only setup_users.password_hash is updated for rows that
 * already exist. Same safety checks as generatePredeterminedUsers (predetermined-mode
 * database, FRONTEND_URL set) since this is just as capable of being pointed at the wrong
 * database by mistake.
 */
async function resetPredeterminedTesterPasswords(pool, { includeDevelopers = false } = {}) {
    const loginUrl = getLoginUrl();
    if (!loginUrl) {
        throw new Error(
            'Refusing to run: FRONTEND_URL is not set in .env. The whole point of this run is a ' +
            'scannable QR code that gets a tester to the login page, not just credentials to type ' +
            'somewhere else - set FRONTEND_URL first (same variable every other link in the app ' +
            'already uses), then re-run. See docs/MFF-Core_predetermined-mode.md.'
        );
    }

    const conn = await pool.getConnection();
    try {
        await assertPredeterminedMode(conn, 'resets test-account passwords');

        const testers = await conn.query(
            `SELECT u.id, u.username, r.role AS role
             FROM setup_users u
             JOIN setup_user_roles ur ON ur.user_id = u.id
             JOIN setup_roles r ON r.id = ur.role_id
             WHERE u.username REGEXP '^tester[0-9]+$'${includeDevelopers ? '' : ` AND u.id ${NOT_A_DEVELOPER}`}
             ORDER BY u.username`
        );

        const reset = [];
        const failed = [];
        for (const tester of testers) {
            const password = generatePassword();
            try {
                const hash = await bcrypt.hash(password, SALT_ROUNDS);
                await conn.query('UPDATE setup_users SET password_hash = ? WHERE id = ?', [hash, tester.id]);
                signOutEvents.emit(tester.id, 'password_changed');
                reset.push({ username: tester.username, password, role: tester.role });
            } catch (err) {
                failed.push({ username: tester.username, error: err.message });
            }
        }

        return { reset, failed, loginUrl };
    } finally {
        conn.release();
    }
}

/**
 * Reports whether tester### logins are currently open, by checking setup_users.status
 * (the exact column/values authRoutes.js's own POST /login already checks - 'active' lets
 * a login through, anything else is rejected with "Account is not active") across every
 * existing tester### account. Reuses that existing enforcement instead of adding a second,
 * separate login-blocking mechanism.
 */
async function getTesterLoginStatus(pool) {
    const conn = await pool.getConnection();
    try {
        await assertPredeterminedMode(conn, 'reads/controls tester-account login status');
        const rows = await conn.query(
            "SELECT COUNT(*) AS total, SUM(status = 'active') AS activeCount FROM setup_users WHERE username REGEXP '^tester[0-9]+$'"
        );
        const total = Number(rows[0]?.total || 0);
        const activeCount = Number(rows[0]?.activeCount || 0);
        return { enabled: total > 0 && activeCount === total, total };
    } finally {
        conn.release();
    }
}

/**
 * Opens or closes logins for every existing tester### account, by flipping that same
 * setup_users.status column between 'active' and 'inactive'. Matches only usernames
 * against the tester### pattern, so no other account - including the administrator
 * running this - is ever touched by it.
 */
async function setTesterLoginStatus(pool, enabled, { includeDevelopers = false } = {}) {
    const conn = await pool.getConnection();
    try {
        await assertPredeterminedMode(conn, 'controls tester-account login status');
        const status = enabled ? 'active' : 'inactive';
        const which = `username REGEXP '^tester[0-9]+$'${includeDevelopers ? '' : ` AND id ${NOT_A_DEVELOPER}`}`;
        const result = await conn.query(`UPDATE setup_users SET status = ? WHERE ${which}`, [status]);
        if (!enabled) {
            const closed = await conn.query(`SELECT id FROM setup_users WHERE ${which}`);
            for (const tester of closed || []) signOutEvents.emit(tester.id, 'deactivated');
        }
        return { enabled, affected: Number(result.affectedRows || 0) };
    } finally {
        conn.release();
    }
}

module.exports = {
    generatePredeterminedUsers,
    resetPredeterminedTesterPasswords,
    getTesterLoginStatus,
    setTesterLoginStatus,
    getLoginUrl,
    buildAutoLoginUrl,
    generatePassword,
    DEFAULT_ROLE
};
