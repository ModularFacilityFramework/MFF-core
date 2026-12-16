// Database Management admin page (Setup -> Preferences -> Database) - lets a
// developer/administrator apply schema changes (new tables AND new columns on
// already-existing tables) and take backups for core's own database and every
// installed module's own database, from inside the app instead of hand-running
// ALTER TABLE over SSH. See docs/MFF-Core_module-database-provisioning.md.
//
// Every "apply schema" action here is strictly additive by construction -
// CREATE TABLE IF NOT EXISTS and ALTER TABLE ADD COLUMN only, never DROP/MODIFY/
// RENAME - see dbOpsService.js/schemaSyncService.js for the actual mechanism.
const express = require('express');
const { formatDateTime } = require('../../utils/dates');
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const router = express.Router();
const { authenticateToken, checkRole } = require('../../middleware/auth');
const { modulesDir } = require('../../services/moduleLoader');
const { getModules } = require('../../services/moduleRegistry');
const { readModuleDbCredentials, backupsDir, ensureModuleDatabase } = require('../../services/moduleDatabaseProvisioner');
const dbOps = require('../../services/dbOpsService');
const schemaSyncService = require('../../services/schemaSyncService');
const { logError } = require('../../services/logError');

const MODULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..');
const coreSchemaPath = path.join(repoRoot, 'App_backend', 'install', 'schema.sql');

// Deliberately separate from scripts/db_backup.sh's own backups/db/ directory -
// that pre-existing, cron-driven standalone script and this in-app mechanism
// never collide on filenames since neither writes into the other's directory.
function coreBackupsDir() {
    const dir = path.join(repoRoot, 'backups', 'core');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function coreDbConfig() {
    return {
        host: process.env.DB_HOST || '127.0.0.1',
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        name: process.env.DB_NAME
    };
}

function moduleDbConfig(moduleId) {
    return readModuleDbCredentials(moduleId);
}

// Filenames are `<prefix>_<ISO-timestamp-with-dashes>.sql.gz` - lexical sort is
// chronological sort here, since the timestamp format is fixed-width and monotonic.
function latestBackup(dir) {
    if (!fs.existsSync(dir)) return null;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql.gz')).sort().reverse();
    return files.length ? files[0] : null;
}

async function checkStatus(dbConfig) {
    if (!dbConfig || !dbConfig.host || !dbConfig.user) {
        return { reachable: false, tableCount: null, error: 'No database configured' };
    }
    let conn;
    try {
        conn = await mariadb.createConnection({ host: dbConfig.host, user: dbConfig.user, password: dbConfig.password });
        const rows = await conn.query(
            'SELECT COUNT(*) as cnt FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
            [dbConfig.name]
        );
        return { reachable: true, tableCount: Number(rows[0].cnt), error: null };
    } catch (err) {
        return { reachable: false, tableCount: null, error: err.message };
    } finally {
        if (conn) await conn.end();
    }
}

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

// GET /database-management/status
router.get('/status', ...staffOnly, async (req, res) => {
    try {
        const coreStatus = await checkStatus(coreDbConfig());
        const coreBackup = latestBackup(coreBackupsDir());

        const modules = await Promise.all(getModules().map(async (mod) => {
            const dbConfig = moduleDbConfig(mod.id);
            const status = await checkStatus(dbConfig);
            return { id: mod.id, label: mod.label, ...status, lastBackup: latestBackup(backupsDir(mod.id)) };
        }));

        res.json({
            success: true,
            core: { ...coreStatus, lastBackup: coreBackup },
            modules
        });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to fetch database status', error: err.message });
    }
});

// POST /database-management/core/apply-schema
router.post('/core/apply-schema', ...staffOnly, async (req, res) => {
    try {
        const dbConfig = coreDbConfig();
        const backupFile = await dbOps.backupDatabase(dbConfig, coreBackupsDir(), 'core');
        const summary = await schemaSyncService.applySchema({
            dbConfig, schemaPath: coreSchemaPath, refDbNamePrefix: 'core'
        });
        res.json({
            success: true,
            message: `Applied schema.sql to core's database${summary.problems?.length ? ', but it is NOT up to date' : ''}. Backed up first (${formatDateTime(new Date())}).`,
            backupFile: path.basename(backupFile),
            ...summary
        });
    } catch (err) {
        logError({ reason: err.message }, 'Apply Schema failed for core');
        res.status(500).json({ success: false, message: `Failed to apply core's schema: ${err.message}` });
    }
});

// POST /database-management/core/backup
router.post('/core/backup', ...staffOnly, async (req, res) => {
    try {
        const backupFile = await dbOps.backupDatabase(coreDbConfig(), coreBackupsDir(), 'core');
        res.json({ success: true, message: 'Backed up core\'s database.', backupFile: path.basename(backupFile) });
    } catch (err) {
        res.status(500).json({ success: false, message: `Failed to back up core's database: ${err.message}` });
    }
});

// GET /database-management/core/backups
router.get('/core/backups', ...staffOnly, (req, res) => {
    const dir = coreBackupsDir();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql.gz')).sort().reverse();
    res.json({ success: true, backups: files });
});

// GET /database-management/core/download-backup/:filename
router.get('/core/download-backup/:filename', ...staffOnly, (req, res) => {
    const { filename } = req.params;
    const dir = coreBackupsDir();
    const filePath = path.resolve(dir, filename);
    if (path.dirname(filePath) !== path.resolve(dir) || !fs.existsSync(filePath)) {
        return res.status(404).json({ success: false, message: 'Backup not found' });
    }
    res.download(filePath, filename);
});

// POST /database-management/modules/:id/apply-schema - a thin wrapper around the
// exact same ensureModuleDatabase() flow Update already runs; all diff logic
// lives once in schemaSyncService.js, not duplicated per-module here.
router.post('/modules/:id/apply-schema', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    if (!getModules().some((m) => m.id === id)) {
        return res.status(404).json({ success: false, message: `'${id}' is not currently installed/active` });
    }
    try {
        const result = await ensureModuleDatabase(id, path.join(modulesDir(), id));
        const summary = result.schemaSummary || { columnsAdded: [], columnsSkipped: [], errors: [], problems: result.problems || [] };
        const backupNote = result.backupFile ? ` Backed up first (${formatDateTime(new Date())}).` : '';
        res.json({
            success: true,
            message: `Applied schema.sql to '${id}''s database${summary.problems?.length ? ', but it is NOT up to date' : ''}.${backupNote}`,
            backupFile: result.backupFile ? path.basename(result.backupFile) : null,
            ...summary
        });
    } catch (err) {
        logError({ module: id, reason: err.message }, 'Apply Schema failed for a module');
        res.status(500).json({ success: false, message: `Failed to apply '${id}''s schema: ${err.message}` });
    }
});

// POST /database-management/modules/:id/backup
router.post('/modules/:id/backup', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    const dbConfig = moduleDbConfig(id);
    if (!dbConfig) {
        return res.status(404).json({ success: false, message: `'${id}' has no configured database` });
    }
    try {
        const backupFile = await dbOps.backupDatabase(dbConfig, backupsDir(id), id);
        res.json({ success: true, message: `Backed up '${id}''s database.`, backupFile: path.basename(backupFile) });
    } catch (err) {
        res.status(500).json({ success: false, message: `Failed to back up '${id}''s database: ${err.message}` });
    }
});

module.exports = router;
