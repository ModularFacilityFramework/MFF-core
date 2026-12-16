// Provisions and maintains a module's own dedicated MariaDB database - see
// docs/MFF-Core_module-database-provisioning.md. Used by both POST /:id/install and
// POST /:id/update in modulesManagementRoutes.js, so both endpoints share one
// idempotent check-first flow: does this module's database already exist?
//
//   - No MODULE_<ID>_DB_* credentials in core's own App_backend/.env, and the
//     database doesn't exist either -> fresh provision, using the admin-level
//     DB_PROVISION_USER/DB_PROVISION_PASSWORD credential (never the app's own
//     narrowly-scoped runtime DB_USER, which can't create databases/users).
//   - Working credentials exist -> back it up (mysqldump, gzip, sha256 sidecar)
//     before touching anything, then re-apply schema.sql. Re-applying is
//     non-destructive by construction (CREATE TABLE IF NOT EXISTS only) - the
//     backup is a safety net, not something this file ever restores from
//     automatically.
//   - The database exists but its credentials are missing/unusable ("orphaned")
//     -> refuse to auto-recover. The provisioning account deliberately has no
//     SELECT anywhere (see docs/MFF-Core_module-database-provisioning.md), so
//     it cannot back this data up before resetting credentials - silently
//     generating a new password here could permanently orphan real data
//     instead of protecting it. This is a manual-recovery case, not a bug to
//     route around.
//
// Per CLAUDE.md's "MFF architecture rules" (exactly one .env in the whole
// system, App_backend/.env, owned by core - no module holds its own, database
// credentials included): a module's DB credentials live in that same one file,
// namespaced MODULE_<ID>_DB_HOST/_USER/_PASSWORD/_NAME - never a module-local
// .env. A module reads them back via coreApi.getModuleConfig() (see
// moduleConfigService.js), the exact same mechanism as any other module config
// value - getModuleConfig() needs no special-casing for these keys, since it
// already returns everything under a module's own MODULE_<ID>_ namespace.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mariadb = require('mariadb');
const dbOps = require('./dbOpsService');
const schemaSyncService = require('./schemaSyncService');
const { schemaProblems } = require('./schemaFileCheck');
const coreEnv = require('./coreEnvService');
const provisionerService = require('./provisionerService');

const MODULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
// mff_module_ is 11 chars; 32 total keeps the derived name safe even on
// pre-10.4 MariaDB, which capped usernames at 32 characters (MariaDB only
// widened this to 80 in 10.4.3). See docs/MFF-Core_module-database-provisioning.md.
const MAX_DERIVED_NAME_LENGTH = 32;

function deriveNames(moduleId) {
    if (!MODULE_ID_PATTERN.test(moduleId)) {
        throw new Error(`Invalid module id '${moduleId}'`);
    }
    const name = `mff_module_${moduleId}`;
    if (name.length > MAX_DERIVED_NAME_LENGTH) {
        throw new Error(
            `Module id '${moduleId}' produces a database/username '${name}' longer than ${MAX_DERIVED_NAME_LENGTH} ` +
            `characters - too long for older MariaDB versions to accept safely as a username. Use a shorter module id.`
        );
    }
    return { dbName: name, dbUser: name };
}

function backupsDir(moduleId) {
    const dir = path.join(__dirname, '..', '..', '..', '..', 'backups', 'modules', moduleId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
}

function schemaPathFor(moduleDir, manifest) {
    return path.join(moduleDir, path.dirname(manifest.backendEntry), 'db', 'schema.sql');
}

// Reads this module's own DB credentials out of core's single App_backend/.env,
// via process.env (already loaded once at startup by config/database.js's own
// dotenv.config() call) - never a module-local file. Returns null unless all
// four keys are present, same "missing/unusable = treat as not provisioned"
// behavior the old module-local-.env check had.
function readModuleDbCredentials(moduleId) {
    const prefix = `MODULE_${moduleId.toUpperCase()}_DB_`;
    const host = process.env[`${prefix}HOST`];
    const user = process.env[`${prefix}USER`];
    const password = process.env[`${prefix}PASSWORD`];
    const name = process.env[`${prefix}NAME`];
    if (!host || !user || !password || !name) return null;
    return { host, user, password, name };
}

// Writes this module's own DB credentials into core's single App_backend/.env,
// namespaced MODULE_<ID>_DB_* - appends only, never touches any existing line,
// so nothing else in the file is disturbed. Also sets process.env directly so
// a call to getModuleConfig() later in this same running process sees the new
// values immediately - the module itself still isn't require()'d until the
// next restart regardless (moduleLoader.js only scans installed modules at
// startup), so a restart is still needed before the module can actually use
// them, same as before.
function writeModuleDbCredentialsToCoreEnv(moduleId, { host, user, password, name }) {
    const prefix = `MODULE_${moduleId.toUpperCase()}_DB_`;
    coreEnv.appendToCoreEnv({
        [`${prefix}HOST`]: host, [`${prefix}USER`]: user, [`${prefix}PASSWORD`]: password, [`${prefix}NAME`]: name
    });
}

// Mirror of the write above, for Reset/Remove - strips this module's four
// MODULE_<ID>_DB_* lines back out of App_backend/.env (and process.env) once
// its database/user are dropped, so a later Install doesn't find stale
// credentials pointing at a database that no longer exists. Rewrites the
// whole file (filtering by exact key prefix, never touching any other line's
// content) rather than appending, since removal can't just add a line.
function removeModuleDbCredentialsFromCoreEnv(moduleId) {
    coreEnv.removeFromCoreEnvByPrefix(`MODULE_${moduleId.toUpperCase()}_DB_`);
}

// connectAsProvisioner - shared with dbOpsService.js's own admin-account
// connections (createReferenceDatabase/dropReferenceDatabase), see that
// file for what it does and why.

async function provisionFresh({ moduleId, dbName, dbUser, dbHost, schemaPath }) {
    // The provisioner account repairs/creates itself from inside the app when this deployment is missing it or one of
    // its grants (see provisionerService.js) - there is no manual server step in front of Install/Update.
    const prov = await provisionerService.ensureProvisioner();
    const adminConn = await dbOps.connectAsProvisioner(dbHost, prov.user, prov.password);
    let createdDb = false;
    let createdUser = false;
    try {
        const rows = await adminConn.query(
            'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
            [dbName]
        );
        if (rows.length > 0) {
            throw new Error(
                `Database '${dbName}' already exists but its MODULE_${moduleId.toUpperCase()}_DB_* credentials ` +
                `are missing or invalid in App_backend/.env. Refusing to automatically reset its credentials - ` +
                `this could silently orphan real data. See the manual-recovery runbook in ` +
                `docs/MFF-Core_module-database-provisioning.md.`
            );
        }

        const password = crypto.randomBytes(24).toString('hex');
        // Backtick-quoted identifier + single-argv-element interpolation, same
        // reasoning as install/setup-database.js: dbName/dbUser are derived only
        // from the already-regex-validated module id, and password is
        // guaranteed hex-only - neither can contain a quote, backtick, or
        // backslash.
        await adminConn.query(`CREATE DATABASE \`${dbName}\``);
        createdDb = true;
        await adminConn.query(`CREATE USER '${dbUser}'@'${dbHost}' IDENTIFIED BY '${password}'`);
        createdUser = true;
        await provisionerService.grantModuleDb(adminConn, prov.executor, dbName, dbHost);
        // No FLUSH PRIVILEGES: CREATE USER/GRANT apply immediately on their
        // own and it would need RELOAD, a broad, unrelated privilege.

        const creds = { host: dbHost, user: dbUser, password, name: dbName };
        dbOps.importSchema(creds, schemaPath);
        writeModuleDbCredentialsToCoreEnv(moduleId, creds);
        const problems = await newDatabaseProblems(creds, schemaPath);
        return { provisioned: true, backupFile: null, ...(problems.length ? { problems } : {}) };
    } catch (err) {
        // Undo only what this call created (the existence check above proves the
        // database wasn't there before), so a failed install leaves nothing
        // behind and a retry via Update starts clean instead of hitting the
        // orphaned-database refusal.
        let cleanupNote = '';
        try {
            if (createdDb) await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
            if (createdUser) await adminConn.query(`DROP USER IF EXISTS '${dbUser}'@'${dbHost}'`);
            if (createdDb || createdUser) removeModuleDbCredentialsFromCoreEnv(moduleId);
        } catch (cleanupErr) {
            cleanupNote = ` (cleanup also failed: ${cleanupErr.message} - use Reset on the module)`;
        }
        err.message += cleanupNote;
        throw err;
    } finally {
        await adminConn.end();
    }
}

// Used by POST /:id/reset (modulesManagementRoutes.js) to recover a module
// stuck partway through install (clone succeeded, npm install or database
// provisioning then failed) - drops whatever database/user exist for this
// module id so a plain Install can start clean. Backs up first if the
// module's own stored credentials still connect; skips the backup (nothing
// else can read an orphaned/never-provisioned database) rather than failing.
// DROP DATABASE/USER IF EXISTS make the three possible starting states
// (backed up, orphaned, never existed) safe to handle with one code path.
async function resetModuleDatabase(moduleId, moduleDir) {
    const { dbName, dbUser } = deriveNames(moduleId);
    const dbHost = process.env.DB_HOST || '127.0.0.1';
    let backupFile = null;
    const creds = readModuleDbCredentials(moduleId);
    if (creds) {
        let reachable = true;
        try {
            const conn = await mariadb.createConnection({
                host: creds.host, user: creds.user, password: creds.password, database: creds.name
            });
            await conn.end();
        } catch (err) {
            reachable = false;   // unreachable/orphaned - nothing to back up, fall through to drop
        }
        // A database that answers but cannot be backed up is NOT dropped: this throws before anything is removed.
        if (reachable) {
            try {
                backupFile = await dbOps.backupDatabase(creds, backupsDir(moduleId), moduleId);
            } catch (err) {
                err.message += ' - nothing was removed, because the database could not be backed up first';
                throw err;
            }
        }
    }

    const prov = await provisionerService.ensureProvisioner();
    const adminConn = await dbOps.connectAsProvisioner(dbHost, prov.user, prov.password);
    try {
        await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
        await adminConn.query(`DROP USER IF EXISTS '${dbUser}'@'${dbHost}'`);
    } finally {
        await adminConn.end();
    }
    removeModuleDbCredentialsFromCoreEnv(moduleId);

    return { backupFile };
}

// A dump of the module's own database before anything changes (Update all takes it for every module first).
// Returns { backupFile } or throws; { backupFile: null } when the module has no provisioned database yet.
async function backupModuleDatabase(moduleId) {
    const creds = readModuleDbCredentials(moduleId);
    if (!creds) return { backupFile: null };
    return { backupFile: await dbOps.backupDatabase(creds, backupsDir(moduleId), moduleId) };
}

// options.skipBackup: the caller already took a dump of this database in the same operation (Update all).
async function ensureModuleDatabase(moduleId, moduleDir, options = {}) {
    const { dbName, dbUser } = deriveNames(moduleId);
    const dbHost = process.env.DB_HOST || '127.0.0.1';
    const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module.manifest.json'), 'utf8'));
    const schemaPath = schemaPathFor(moduleDir, manifest);

    const creds = readModuleDbCredentials(moduleId);
    if (creds) {
        let reachable = true;
        try {
            const conn = await mariadb.createConnection({
                host: creds.host, user: creds.user, password: creds.password, database: creds.name
            });
            await conn.end();
        } catch (err) {
            reachable = false;
        }

        if (reachable) {
            const backupFile = options.skipBackup ? null : await dbOps.backupDatabase(creds, backupsDir(moduleId), moduleId);
            // applySchema() re-runs schema.sql (new tables, unchanged behavior) AND
            // now also diffs+adds any new columns on already-existing tables - see
            // schemaSyncService.js. This is what gives the existing Update button
            // column-diffing "for free", with no module-specific code here.
            const schemaSummary = await schemaSyncService.applySchema({
                dbConfig: creds, schemaPath, refDbNamePrefix: moduleId
            });
            return { provisioned: false, backupFile, schemaSummary };
        }
        // Stored credentials exist but don't work (stale/corrupt) - fall through
        // to the admin path below, which will correctly refuse if the
        // database itself still exists (orphaned case) rather than guessing.
    }

    return provisionFresh({ moduleId, dbName, dbUser, dbHost, schemaPath });
}

// The same check for a database just made. It reports only: it never undoes the install.
async function newDatabaseProblems(creds, schemaPath) {
    let conn;
    try {
        conn = await mariadb.createConnection({ host: creds.host, user: creds.user, password: creds.password, database: creds.name });
        return await schemaProblems(conn, creds.name, schemaPath);
    } catch (err) {
        return [`The new database could not be checked against schema.sql: ${err.message}`];
    } finally {
        if (conn) await conn.end();
    }
}

module.exports = { ensureModuleDatabase, backupModuleDatabase, resetModuleDatabase, backupsDir, readModuleDbCredentials };
