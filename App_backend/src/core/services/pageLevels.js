// A page grant has a level: none, read (look) or write (change). The tables behind it, the one-time move of the grants
// made before levels existed (they all become "write", so nobody gains or loses anything), and the record of changes.
const LEVELS = ['none', 'read', 'write'];
const RANK = { none: 0, read: 1, write: 2 };
const highest = (levels) => levels.reduce((best, level) => (RANK[level] > RANK[best] ? level : best), 'none');
const atLeast = (level, needed) => RANK[level] >= RANK[needed];
// Looking needs read, anything else needs write.
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const levelNeeded = (method) => (SAFE_METHODS.includes(String(method || 'GET').toUpperCase()) ? 'read' : 'write');

const LEVEL_COLUMN = "level ENUM('none','read','write') NOT NULL DEFAULT 'write'";
const GRANT_TABLES = ['setup_module_page_access_roles', 'setup_module_page_access'];   // the second is the "done" mark

const TABLES = [
    // What someone gets on a page who is not named by any grant of it ("everyone else with the module").
    `CREATE TABLE IF NOT EXISTS setup_module_page_default (
        module_id VARCHAR(64) NOT NULL,
        page_key VARCHAR(64) NOT NULL,
        level ENUM('none','read','write') NOT NULL,
        PRIMARY KEY (module_id, page_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    // Modules that were in use before levels: their pages keep what they were when the module starts using levels.
    `CREATE TABLE IF NOT EXISTS setup_module_levels (
        module_id VARCHAR(64) NOT NULL PRIMARY KEY,
        pinned_at TIMESTAMP NULL DEFAULT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_grant_changes (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        changed_by BIGINT NULL,
        changed_by_username VARCHAR(50) NULL,
        module_id VARCHAR(64) NOT NULL,
        page_key VARCHAR(64) NULL,
        subject_type VARCHAR(10) NOT NULL,
        subject_id BIGINT NULL,
        old_value VARCHAR(10) NULL,
        new_value VARCHAR(10) NULL,
        KEY idx_grant_changes_subject (subject_type, subject_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

async function hasColumn(pool, table, column) {
    const rows = await pool.query(
        'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
    return rows.length > 0;
}

// Idempotent, at every start. -> { migrated: true } the one time the grant tables gain their level.
async function ensurePageLevelSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
    let migrated = false;
    for (const table of GRANT_TABLES) {
        if (await hasColumn(pool, table, 'level')) continue;
        // a copy of the grants as they were, kept
        await pool.query(`CREATE TABLE IF NOT EXISTS ${table}_before_levels LIKE ${table}`);
        await pool.query(`INSERT IGNORE INTO ${table}_before_levels SELECT * FROM ${table}`);
        if (table === 'setup_module_page_access') {
            await pool.query(`INSERT IGNORE INTO setup_module_levels (module_id)
                SELECT module_id FROM setup_module_access UNION SELECT module_id FROM setup_module_access_roles`);
        }
        await pool.query(`ALTER TABLE ${table} ADD COLUMN ${LEVEL_COLUMN}`);
        migrated = true;
    }
    return { migrated };
}

// A module that was in use before levels and now says "accessLevels": true: record what each of its pages gave to
// everyone else (open pages stay write, closed pages stay closed), once, so the new starting values change nothing.
// Runs at every start, before the first request. -> the module ids pinned now
async function pinExistingModules(pool, modules) {
    const waiting = new Set((await pool.query('SELECT module_id FROM setup_module_levels WHERE pinned_at IS NULL')).map((r) => r.module_id));
    const pinned = [];
    for (const mod of modules) {
        if (!mod.accessLevels || !waiting.has(mod.id)) continue;
        for (const page of mod.declaredPages || []) {
            const granted = await pool.query(
                `SELECT 1 FROM setup_module_page_access WHERE module_id = ? AND page_key = ?
                 UNION ALL SELECT 1 FROM setup_module_page_access_roles WHERE module_id = ? AND page_key = ? LIMIT 1`,
                [mod.id, page.key, mod.id, page.key]);
            const level = !granted.length && page.openByDefault ? 'write' : 'none';
            await pool.query('INSERT IGNORE INTO setup_module_page_default (module_id, page_key, level) VALUES (?, ?, ?)', [mod.id, page.key, level]);
        }
        await pool.query('UPDATE setup_module_levels SET pinned_at = CURRENT_TIMESTAMP WHERE module_id = ?', [mod.id]);
        pinned.push(mod.id);
    }
    return pinned;
}

module.exports = { LEVELS, highest, atLeast, levelNeeded, ensurePageLevelSchema, pinExistingModules };
