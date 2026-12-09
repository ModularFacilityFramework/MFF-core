// coreApi.secrets (core v0.1.350): a place for a module to keep a secret that a person sets on one of its pages (the
// password of a database it reads, an API key), without it ever being a column of the module's own tables or a line of
// .env. Each value is encrypted at rest with core's DATA_ENCRYPTION_KEY (AES-256-GCM, the key that also protects files),
// kept in core's own table core_module_secrets, and handed back only to the backend of the module that stored it.
//
//   await coreApi.secrets.set('mssql_password', value)   -> true | false (not stored: a bad key, an empty or too long value)
//   await coreApi.secrets.get('mssql_password')          -> the text, or null when there is none (or it cannot be read)
//   await coreApi.secrets.has('mssql_password')          -> true | false  (for a page: "a password is set", never the value)
//   await coreApi.secrets.delete('mssql_password')       -> true when there was one
//   await coreApi.secrets.keys()                         -> ['mssql_password', ...] (names only)
//
// Rules:
//  - a module has its own namespace; it can never read, change or list another module's secrets;
//  - there is no route and no browser call: a module's page can only SET (through the module's own route, which checks who
//    may) and ask has(); the module must never send a stored value back to the browser;
//  - a key is letters, digits, "_", "-", "."; up to 64 characters; a value is text of 1 to 8192 characters;
//  - nothing here throws to a module, and a value is never written to a log.
// The secrets are in core's own database (core_module_secrets), not the module's: encrypted, and useless without the
// DATA_ENCRYPTION_KEY in App_backend/.env, so a backup of the database alone does not give them away. Removing a module
// leaves its secrets until the module (or an administrator) deletes them.
const KEY = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const MODULE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_VALUE = 8192;

const TABLE_SQL = `
CREATE TABLE IF NOT EXISTS core_module_secrets (
  module_id VARCHAR(64) NOT NULL,
  secret_key VARCHAR(64) NOT NULL,
  value_enc TEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, secret_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`;

// schema.sql is the source of truth for new installs; this gives a deployment that predates the table the same one.
async function ensureModuleSecretsSchema(run) {
    await run(TABLE_SQL);
}

function createModuleSecretsService({ run, encrypt, decrypt, logger = console }) {
    const okKey = (key) => typeof key === 'string' && KEY.test(key);

    // Every call is bound to one module id: that is the whole namespace.
    function forModule(moduleId) {
        if (typeof moduleId !== 'string' || !MODULE.test(moduleId)) throw new Error('A module id is needed for its secrets');
        const failed = (what, err) => { logger.warn && logger.warn({ module: moduleId, error: String((err && err.message) || err) }, `secrets: could not ${what}`); };
        return Object.freeze({
            async set(key, value) {
                if (!okKey(key) || typeof value !== 'string' || value.length < 1 || value.length > MAX_VALUE) return false;
                try {
                    await run('INSERT INTO core_module_secrets (module_id, secret_key, value_enc) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE value_enc = VALUES(value_enc)',
                        [moduleId, key, encrypt(value)]);
                    return true;
                } catch (err) { failed('store a secret', err); return false; }
            },
            async get(key) {
                if (!okKey(key)) return null;
                try {
                    const rows = await run('SELECT value_enc FROM core_module_secrets WHERE module_id = ? AND secret_key = ?', [moduleId, key]);
                    return rows.length ? decrypt(rows[0].value_enc) : null;
                } catch (err) { failed('read a secret', err); return null; }
            },
            async has(key) {
                if (!okKey(key)) return false;
                try {
                    return (await run('SELECT 1 AS found FROM core_module_secrets WHERE module_id = ? AND secret_key = ?', [moduleId, key])).length > 0;
                } catch (err) { failed('look for a secret', err); return false; }
            },
            async delete(key) {
                if (!okKey(key)) return false;
                try {
                    const done = await run('DELETE FROM core_module_secrets WHERE module_id = ? AND secret_key = ?', [moduleId, key]);
                    return Number(done && done.affectedRows) > 0;
                } catch (err) { failed('delete a secret', err); return false; }
            },
            async keys() {
                try {
                    return (await run('SELECT secret_key FROM core_module_secrets WHERE module_id = ? ORDER BY secret_key', [moduleId])).map((r) => r.secret_key);
                } catch (err) { failed('list secrets', err); return []; }
            }
        });
    }

    return { forModule };
}

module.exports = { createModuleSecretsService, ensureModuleSecretsSchema, TABLE_SQL };
