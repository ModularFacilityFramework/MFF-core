// Per-user page state (selected tab, filters, selections, open sections, unsaved form drafts) kept on the server so it
// survives reload, logout and another browser. One row per (user, key); the value is any JSON.
// Keys are 'moduleId.page.what' (core's own use 'core.<page>.<what>'). The frontend side is
// App_frontend/src/core/pageState.js + hooks/usePageState.js (also handed to modules as coreApi.usePageState).
// schema.sql is the source of truth for new installs; ensurePageStateSchema() creates the table at startup on a
// deployment that predates it (no migrations).

const KEY_RE = /^[A-Za-z0-9_.:-]{1,120}$/;
const MAX_VALUE_BYTES = 64 * 1024;     // one saved value (a form draft included)
const MAX_KEYS_PER_USER = 1000;

class PageStateError extends Error {
    constructor(message, status = 400) { super(message); this.status = status; }
}

async function ensurePageStateSchema(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS core_page_state (
      user_id BIGINT NOT NULL,
      state_key VARCHAR(120) NOT NULL,
      state_value MEDIUMTEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, state_key),
      CONSTRAINT fk_page_state_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

function checkKey(key) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) {
        throw new PageStateError('Invalid key: use 1-120 characters from A-Z a-z 0-9 _ . : -');
    }
    return key;
}

// -> { key: value, ... } for the user; `prefix` (optional) limits to keys that start with it.
async function listState(pool, userId, prefix) {
    let rows;
    if (prefix) {
        const like = `${String(prefix).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        rows = await pool.query('SELECT state_key, state_value FROM core_page_state WHERE user_id = ? AND state_key LIKE ?', [userId, like]);
    } else {
        rows = await pool.query('SELECT state_key, state_value FROM core_page_state WHERE user_id = ?', [userId]);
    }
    const out = {};
    for (const r of rows) {
        try { out[r.state_key] = JSON.parse(r.state_value); } catch (_) { /* unreadable row: treated as not saved */ }
    }
    return out;
}

async function setState(pool, userId, key, value) {
    checkKey(key);
    if (value === undefined) throw new PageStateError('A value is required (use DELETE to remove one)');
    const text = JSON.stringify(value);
    if (Buffer.byteLength(text, 'utf8') > MAX_VALUE_BYTES) throw new PageStateError(`Value too large (max ${MAX_VALUE_BYTES / 1024} KB)`, 413);
    const have = await pool.query('SELECT 1 FROM core_page_state WHERE user_id = ? AND state_key = ?', [userId, key]);
    if (have.length === 0) {
        const n = (await pool.query('SELECT COUNT(*) AS n FROM core_page_state WHERE user_id = ?', [userId]))[0].n;
        if (Number(n) >= MAX_KEYS_PER_USER) throw new PageStateError(`Too many saved page states (max ${MAX_KEYS_PER_USER})`, 413);
    }
    await pool.query(
        `INSERT INTO core_page_state (user_id, state_key, state_value) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE state_value = VALUES(state_value)`, [userId, key, text]);
}

async function deleteState(pool, userId, key) {
    checkKey(key);
    await pool.query('DELETE FROM core_page_state WHERE user_id = ? AND state_key = ?', [userId, key]);
}

module.exports = { ensurePageStateSchema, listState, setState, deleteState, checkKey, PageStateError, KEY_RE, MAX_VALUE_BYTES, MAX_KEYS_PER_USER };
