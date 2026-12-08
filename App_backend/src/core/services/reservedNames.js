// User names MFF refuses at registration, when an administrator creates an account, and at approval: names of accounts
// no person signs in with, and the facility's own list (Users & Groups → Users → Blocked user names).
const { lookupLinuxAccount } = require('./linuxAccountService');

// Refused even where this server has no such account (other machines of the facility may).
const ALWAYS_SYSTEM = ['root', 'daemon', 'bin', 'sys', 'sync', 'nobody', 'www-data', 'apache', 'nginx', 'mysql', 'mariadb',
    'postgres', 'sshd', 'slurm', 'munge', 'beegfs'];

const REFUSALS = {
    system: { status: 400, message: 'This name is a system account. Choose another user name.' },
    blocked: { status: 400, message: 'This name is blocked by the facility. Choose another user name.' },
    recorded: { status: 409, message: 'This name belongs to a Linux account on record. Choose another user name.' },
    unchecked: { status: 503, message: 'The server could not check this user name. Please try again.' }
};
const refusal = (reason) => ({ reason, ...REFUSALS[reason] });
const normal = (name) => String(name || '').trim().toLowerCase();

const noTable = (err) => err && (err.errno === 1146 || err.code === 'ER_NO_SUCH_TABLE');

async function isBlocked(db, name) {
    try {
        return (await db.query('SELECT 1 FROM setup_blocked_usernames WHERE username = ?', [name])).length > 0;
    } catch (err) {
        if (noTable(err)) return false;   // an installer run before the backend has started once: nothing listed yet
        throw err;
    }
}

// -> null when the name may be used, else { reason: 'system'|'blocked'|'recorded'|'unchecked', status, message }.
// A name the server cannot check is refused too, rather than let through.
async function refusedName(db, username, lookup = lookupLinuxAccount) {
    const typed = String(username || '').trim();
    const name = normal(typed);
    if (!name) return null;
    if (ALWAYS_SYSTEM.includes(name)) return refusal('system');
    const found = [];
    for (const spelling of new Set([typed, name])) found.push(await lookup(spelling));
    if (found.some((a) => a.status === 'found' && a.system)) return refusal('system');
    if (await isBlocked(db, name)) return refusal('blocked');
    if (await isRecordedAccount(db, name)) return refusal('recorded');
    return found.some((a) => a.status === 'unknown') ? refusal('unchecked') : null;
}

// A Linux account on the register that belongs to no current person (a service account, or a deleted person's): some
// modules run things as the account named like the user, so nobody may take that name.
async function isRecordedAccount(db, name) {
    try {
        const rows = await db.query(
            `SELECT a.id FROM setup_linux_accounts a LEFT JOIN setup_users u ON u.id = a.user_id
              WHERE LOWER(a.name) = ? AND u.id IS NULL LIMIT 1`, [name]);
        return Array.isArray(rows) && rows.length > 0;
    } catch (err) {
        if (noTable(err)) return false;      // not made yet on this database
        throw err;
    }
}

// The same for a stored account, under the user name it will have (a matched registration: the one it asked for).
async function refusedAccount(db, userId) {
    const [row] = await db.query(
        `SELECT COALESCE(c.requested_username, u.username) AS username
           FROM setup_users u LEFT JOIN setup_registration_claims c ON c.user_id = u.id WHERE u.id = ?`, [userId]);
    return row ? refusedName(db, row.username) : null;
}

// ── the facility's own list ────────────────────────────────────────────────

async function ensureReservedNamesSchema(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS setup_blocked_usernames (
        username VARCHAR(50) NOT NULL PRIMARY KEY,
        added_by_username VARCHAR(50) NULL,
        added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

const listBlocked = (pool) => pool.query('SELECT username, added_by_username, added_at FROM setup_blocked_usernames ORDER BY username');

async function addBlocked(pool, username, addedBy) {
    const name = normal(username);
    if (!name || name.length > 50 || /[\s:/\\]/.test(name)) return { status: 400, error: 'Enter one user name: up to 50 characters, no spaces, ":" or "/"' };
    if (ALWAYS_SYSTEM.includes(name)) return { status: 409, error: 'That name is always refused: it is a system account' };
    try {
        await pool.query('INSERT INTO setup_blocked_usernames (username, added_by_username) VALUES (?, ?)', [name, addedBy || null]);
    } catch (err) {
        if (err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY')) return { status: 409, error: 'That name is already on the list' };
        throw err;
    }
    return { username: name };
}

const removeBlocked = async (pool, username) =>
    Number((await pool.query('DELETE FROM setup_blocked_usernames WHERE username = ?', [normal(username)])).affectedRows) > 0;

module.exports = { refusedName, refusedAccount, ensureReservedNamesSchema, listBlocked, addBlocked, removeBlocked, ALWAYS_SYSTEM };
