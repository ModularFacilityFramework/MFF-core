// Provisions and maintains a module's own dedicated MariaDB database - see
// docs/MFF-Core_module-database-provisioning.md. Used by both POST /:id/install and
// POST /:id/update in modulesManagementRoutes.js, so both endpoints share one
// idempotent check-first flow: does this module's database already exist?
//
//   - No local App_frontend/src/core/<id>/.env, and the database doesn't
//     exist either -> fresh provision, using the admin-level
//     DB_PROVISION_USER/DB_PROVISION_PASSWORD credential (never the app's own
//     narrowly-scoped runtime DB_USER, which can't create databases/users).
//   - A working .env exists -> back it up (mysqldump, gzip, sha256 sidecar)
//     before touching anything, then re-apply schema.sql. Re-applying is
//     non-destructive by construction (CREATE TABLE IF NOT EXISTS only) - the
//     backup is a safety net, not something this file ever restores from
//     automatically.
//   - The database exists but .env is missing/unusable ("orphaned") -> refuse
//     to auto-recover. The provisioning account deliberately has no SELECT
//     anywhere (see docs/MFF-Core_module-database-provisioning.md), so it cannot back
//     this data up before resetting credentials - silently generating a new
//     password here could permanently orphan real data instead of protecting
//     it. This is a manual-recovery case, not a bug to route around.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const mariadb = require('mariadb');
const dotenv = require('dotenv');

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

function readModuleEnv(moduleDir) {
    const envPath = path.join(moduleDir, '.env');
    if (!fs.existsSync(envPath)) return null;
    return dotenv.parse(fs.readFileSync(envPath));
}

function writeModuleEnv(moduleDir, { host, user, password, name }) {
    const envPath = path.join(moduleDir, '.env');
    const contents = `MODULE_DB_HOST=${host}\nMODULE_DB_USER=${user}\nMODULE_DB_PASSWORD=${password}\nMODULE_DB_NAME=${name}\n`;
    fs.writeFileSync(envPath, contents, { mode: 0o600 });
}

// Same CLI shape as App_backend/install/setup-database.js - real argv array,
// no shell string, -h forces TCP auth as '<user>'@'<host>' rather than a
// local-socket "localhost" grant.
function importSchema({ host, user, password, name }, schemaPath) {
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    const result = spawnSync(
        'mysql',
        ['-h', host, '-u', user, `-p${password}`, name],
        { input: schemaSql, encoding: 'utf8', stdio: ['pipe', 'inherit', 'pipe'] }
    );
    if (result.status !== 0) {
        throw new Error(`Failed to import schema for database '${name}': ${result.stderr}`);
    }
}

// mysqldump via spawnSync (argv array, no shell), gzipped with Node's own
// zlib rather than piping to a `gzip` binary - avoids a shell string entirely
// (the password is a single argv element, never shell-interpolated) and
// avoids depending on `gzip` being installed. Sidecar checksum format matches
// `sha256sum`'s own output, same as scripts/db_backup.sh.
function backupDatabase({ host, user, password, name }, moduleId) {
    const dir = backupsDir(moduleId);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dumpFile = path.join(dir, `${moduleId}_${timestamp}.sql.gz`);

    const result = spawnSync(
        'mysqldump',
        ['-h', host, '-u', user, `-p${password}`, '--single-transaction', '--routines', '--triggers', '--events', name],
        { maxBuffer: 1024 * 1024 * 1024 }
    );
    if (result.status !== 0) {
        throw new Error(`Failed to back up database '${name}': ${result.stderr}`);
    }

    const gzipped = zlib.gzipSync(result.stdout);
    fs.writeFileSync(dumpFile, gzipped);
    const checksum = crypto.createHash('sha256').update(gzipped).digest('hex');
    fs.writeFileSync(`${dumpFile}.sha256`, `${checksum}  ${path.basename(dumpFile)}\n`);

    return dumpFile;
}

async function provisionFresh({ dbName, dbUser, dbHost, schemaPath, moduleDir }) {
    const adminUser = process.env.DB_PROVISION_USER;
    const adminPassword = process.env.DB_PROVISION_PASSWORD;
    if (!adminUser || !adminPassword) {
        throw new Error(
            'DB_PROVISION_USER/DB_PROVISION_PASSWORD are not set in App_backend/.env - required to provision a ' +
            'module database. See docs/MFF-Core_module-database-provisioning.md.'
        );
    }

    const adminConn = await mariadb.createConnection({ host: dbHost, user: adminUser, password: adminPassword });
    try {
        const rows = await adminConn.query(
            'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
            [dbName]
        );
        if (rows.length > 0) {
            throw new Error(
                `Database '${dbName}' already exists but '${path.join(moduleDir, '.env')}' is missing or invalid. ` +
                `Refusing to automatically reset its credentials - this could silently orphan real data. ` +
                `See the manual-recovery runbook in docs/MFF-Core_module-database-provisioning.md.`
            );
        }

        const password = crypto.randomBytes(24).toString('hex');
        // Backtick-quoted identifier + single-argv-element interpolation, same
        // reasoning as install/setup-database.js: dbName/dbUser are derived only
        // from the already-regex-validated module id, and password is
        // guaranteed hex-only - neither can contain a quote, backtick, or
        // backslash.
        await adminConn.query(`CREATE DATABASE \`${dbName}\``);
        await adminConn.query(`CREATE USER '${dbUser}'@'${dbHost}' IDENTIFIED BY '${password}'`);
        await adminConn.query(`GRANT ALL PRIVILEGES ON \`${dbName}\`.* TO '${dbUser}'@'${dbHost}'`);
        // No FLUSH PRIVILEGES: CREATE USER/GRANT apply immediately on their
        // own - it's only needed after directly editing the grant tables,
        // which this never does. Calling it here just means the provisioning
        // account also needs RELOAD, a broad, unrelated privilege, for no
        // actual benefit - and docs/MFF-Core_module-database-provisioning.md's setup
        // SQL never granted it, so this failed for every deployment that
        // followed those docs exactly.

        const creds = { host: dbHost, user: dbUser, password, name: dbName };
        importSchema(creds, schemaPath);
        writeModuleEnv(moduleDir, creds);
        return { provisioned: true, backupFile: null };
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
    const adminUser = process.env.DB_PROVISION_USER;
    const adminPassword = process.env.DB_PROVISION_PASSWORD;
    if (!adminUser || !adminPassword) {
        throw new Error(
            'DB_PROVISION_USER/DB_PROVISION_PASSWORD are not set in App_backend/.env - required to reset a ' +
            'module database. See docs/MFF-Core_module-database-provisioning.md.'
        );
    }

    let backupFile = null;
    const existingEnv = readModuleEnv(moduleDir);
    if (existingEnv) {
        const creds = {
            host: existingEnv.MODULE_DB_HOST,
            user: existingEnv.MODULE_DB_USER,
            password: existingEnv.MODULE_DB_PASSWORD,
            name: existingEnv.MODULE_DB_NAME
        };
        try {
            const conn = await mariadb.createConnection({
                host: creds.host, user: creds.user, password: creds.password, database: creds.name
            });
            await conn.end();
            backupFile = backupDatabase(creds, moduleId);
        } catch (err) {
            // unreachable/orphaned - nothing to back up, fall through to drop
        }
    }

    const adminConn = await mariadb.createConnection({ host: dbHost, user: adminUser, password: adminPassword });
    try {
        await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``);
        await adminConn.query(`DROP USER IF EXISTS '${dbUser}'@'${dbHost}'`);
    } finally {
        await adminConn.end();
    }

    return { backupFile };
}

async function ensureModuleDatabase(moduleId, moduleDir) {
    const { dbName, dbUser } = deriveNames(moduleId);
    const dbHost = process.env.DB_HOST || '127.0.0.1';
    const manifest = JSON.parse(fs.readFileSync(path.join(moduleDir, 'module.manifest.json'), 'utf8'));
    const schemaPath = schemaPathFor(moduleDir, manifest);

    const existingEnv = readModuleEnv(moduleDir);
    if (existingEnv) {
        const creds = {
            host: existingEnv.MODULE_DB_HOST,
            user: existingEnv.MODULE_DB_USER,
            password: existingEnv.MODULE_DB_PASSWORD,
            name: existingEnv.MODULE_DB_NAME
        };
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
            const backupFile = backupDatabase(creds, moduleId);
            importSchema(creds, schemaPath);
            return { provisioned: false, backupFile };
        }
        // Stored .env exists but doesn't work (stale/corrupt) - fall through
        // to the admin path below, which will correctly refuse if the
        // database itself still exists (orphaned case) rather than guessing.
    }

    return provisionFresh({ dbName, dbUser, dbHost, schemaPath, moduleDir });
}

module.exports = { ensureModuleDatabase, resetModuleDatabase, backupsDir };
