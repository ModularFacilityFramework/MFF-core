// Low-level, generic database operations shared by moduleDatabaseProvisioner.js
// (per-module databases) and schemaSyncService.js (the core-or-module column-diff
// engine). Nothing in this file knows about "core" or "modules" - it only ever
// takes connection info and paths, so it's usable identically by both callers.
// See docs/MFF-Core_module-database-provisioning.md for the full design.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn, spawnSync } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const mariadb = require('mariadb');
const { logError } = require('./logError');

const STDERR_KEPT = 4000;

// Why a child process failed, in words: Node's own error (ENOBUFS, ENOENT, ...), the signal or exit code, and what
// the program printed. Only text is ever taken from an error object: a spawn error also carries the command line,
// password included, so the object itself must never be re-thrown or logged.
function describeFailure({ error, code, signal, stderr }) {
    const parts = [];
    if (error) parts.push(error.code && !String(error.message).includes(error.code) ? `${error.code}: ${error.message}` : String(error.message));
    if (signal) parts.push(`stopped by signal ${signal}`);
    else if (!error && code !== null && code !== undefined) parts.push(`exit code ${code}`);
    const printed = String(stderr || '').trim();
    parts.push(printed ? `it printed: ${printed.slice(-STDERR_KEPT)}` : 'it printed nothing');
    return parts.join('; ');
}

function failed(what, database, outcome) {
    const reason = describeFailure(outcome);
    logError({
        database,
        errorCode: (outcome.error && outcome.error.code) || null,
        exitCode: outcome.code === undefined ? null : outcome.code,
        signal: outcome.signal || null,
        stderr: String(outcome.stderr || '').trim().slice(-STDERR_KEPT),
        reason
    }, what);
    return new Error(`${what} '${database}': ${reason}`);
}

// Same CLI shape as App_backend/install/setup-database.js - real argv array, no
// shell string, -h forces TCP auth as '<user>'@'<host>' rather than a local-socket
// "localhost" grant. CREATE TABLE IF NOT EXISTS only (whatever schema.sql itself
// contains) - never destructive, safe to re-run against a database that already
// has data.
function importSchema({ host, user, password, name }, schemaPath) {
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    const result = spawnSync(
        'mysql',
        ['-h', host, '-u', user, `-p${password}`, name],
        { input: schemaSql, encoding: 'utf8', env: process.env, stdio: ['pipe', 'inherit', 'pipe'] }
    );
    if (result.error || result.status !== 0) {
        throw failed('Failed to import schema for database', name, { error: result.error, code: result.status, signal: result.signal, stderr: result.stderr });
    }
}

// mysqldump (argv array, no shell) STREAMED through Node's own zlib into the backup file, so a dump of any size
// needs only a few buffers of memory and the backend keeps answering meanwhile. (It used to be held whole in memory,
// where Node stops the program at its buffer limit.) No shell string and no `gzip` binary: the password is a single
// argv element, never shell-interpolated. The file is written as "*.partial" and gets its real name only after
// mysqldump has ended with exit code 0, so a half-written dump is never listed or mistaken for a backup. Sidecar
// checksum format matches `sha256sum`'s own output, same as scripts/db_backup.sh. dir/filePrefix are the caller's
// own choice (e.g. backups/modules/<id>/<id>_... or backups/core/core_...) so this function makes no assumption
// about what's being backed up. -> Promise of the file's path.
async function backupDatabase({ host, user, password, name }, dir, filePrefix) {
    const what = 'Failed to back up database';
    fs.mkdirSync(dir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dumpFile = path.join(dir, `${filePrefix}_${timestamp}.sql.gz`);
    const partial = `${dumpFile}.${crypto.randomBytes(4).toString('hex')}.partial`;

    const child = spawn(
        'mysqldump',
        ['-h', host, '-u', user, `-p${password}`, '--single-transaction', '--routines', '--triggers', '--events', name],
        { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let spawnError = null;
    let stderr = '';
    const ended = new Promise((resolve) => {
        child.on('error', (error) => { spawnError = error; if (!child.pid) resolve({ code: null, signal: null }); });
        child.on('close', (code, signal) => resolve({ code, signal }));
    });
    if (child.stderr) child.stderr.setEncoding('utf8').on('data', (text) => { stderr = (stderr + text).slice(-STDERR_KEPT); });

    const hash = crypto.createHash('sha256');
    const checksummed = new Transform({ transform(chunk, _encoding, done) { hash.update(chunk); done(null, chunk); } });
    let writeError = null;
    const written = child.stdout
        ? pipeline(child.stdout, zlib.createGzip(), checksummed, fs.createWriteStream(partial))
            .catch((error) => { writeError = error; child.kill('SIGTERM'); })
        : Promise.resolve();

    const [{ code, signal }] = await Promise.all([ended, written]);
    const discard = () => fs.rmSync(partial, { force: true });
    if (spawnError) { discard(); throw failed(what, name, { error: spawnError, stderr }); }
    // a write that fails (full disk, no permission) is the cause; the signal is then only this process stopping mysqldump
    if (writeError) { discard(); throw failed(what, name, { error: writeError, stderr }); }
    if (code !== 0) { discard(); throw failed(what, name, { code, signal, stderr }); }

    try {
        fs.renameSync(partial, dumpFile);
        fs.writeFileSync(`${dumpFile}.sha256`, `${hash.digest('hex')}  ${path.basename(dumpFile)}\n`);
    } catch (error) {
        discard();
        throw failed(what, name, { error, stderr });
    }
    return dumpFile;
}

// Wraps mariadb.createConnection for the DB_PROVISION_USER admin account -
// used by every caller that connects as that account (moduleDatabaseProvisioner.js,
// and this file's own createReferenceDatabase/dropReferenceDatabase below). An
// access-denied error here is almost always one of two root causes, not a
// mystery each time - see "One-time setup" in
// docs/MFF-Core_module-database-provisioning.md:
//   1. MariaDB grant-matches a TCP connection against the *resolved* peer
//      hostname, not necessarily the literal string the driver dialed -
//      connecting to '127.0.0.1' commonly resolves to 'localhost' for
//      ACL-matching purposes (via /etc/hosts), so an account only ever
//      granted for one of the two hosts gets rejected even though DB_HOST
//      and the grant "look" correct.
//   2. On a MariaDB server already hosting another MFF-core deployment, a
//      literal 'mff_provisioner' collides with that other deployment's own
//      account/password.
// Rewritten once, here, instead of every caller hitting a bare "Access
// denied" and having to come ask what it means.
async function connectAsProvisioner(host, user, password) {
    try {
        return await mariadb.createConnection({ host, user, password });
    } catch (err) {
        if (err.code === 'ER_ACCESS_DENIED_ERROR' || err.errno === 1045) {
            throw new Error(
                `Access denied connecting as DB_PROVISION_USER ('${user}') to host '${host}'. This is almost ` +
                `always MariaDB grant-matching the connection against a different resolved hostname than DB_HOST ` +
                `says (commonly 'localhost' even when DB_HOST is '127.0.0.1'), or a username collision with ` +
                `another MFF-core deployment's own provisioning account on the same MariaDB server. See ` +
                `"One-time setup" in docs/MFF-Core_module-database-provisioning.md. Original error: ${err.message}`
            );
        }
        throw err;
    }
}

// Creates a throwaway database under the DB_PROVISION_USER account and imports
// schemaPath into it fresh - lets MariaDB itself resolve every column's real,
// fully-qualified type/default/etc, instead of this codebase trying to regex-parse
// schema.sql's SQL text. refDbName must already be caller-derived to match the
// `mff_module_%` wildcard DB_PROVISION_USER is already granted on (see
// schemaSyncService.js) - this function does not enforce that itself, it just
// creates whatever name it's given.
async function createReferenceDatabase({ host, user, password }, refDbName, schemaPath) {
    const conn = await connectAsProvisioner(host, user, password);
    try {
        await conn.query(`CREATE DATABASE \`${refDbName}\``);
    } finally {
        await conn.end();
    }
    importSchema({ host, user, password, name: refDbName }, schemaPath);
}

async function dropReferenceDatabase({ host, user, password }, refDbName) {
    const conn = await connectAsProvisioner(host, user, password);
    try {
        await conn.query(`DROP DATABASE IF EXISTS \`${refDbName}\``);
    } finally {
        await conn.end();
    }
}

const COLUMNS_QUERY = `
    SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, DATA_TYPE, IS_NULLABLE,
           COLUMN_DEFAULT, EXTRA, COLUMN_KEY, COLUMN_COMMENT
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = ?`;

async function loadColumns(conn, schemaName) {
    const rows = await conn.query(COLUMNS_QUERY, [schemaName]);
    const byTable = new Map();
    for (const row of rows) {
        if (!byTable.has(row.TABLE_NAME)) byTable.set(row.TABLE_NAME, new Map());
        byTable.get(row.TABLE_NAME).set(row.COLUMN_NAME, row);
    }
    return byTable;
}

// A column that MariaDB's own information_schema says the reference database has,
// but that ADD COLUMN cannot safely apply to a live table that may already hold
// rows - returns a human-readable reason, or null if it's safe to auto-add.
function isUnsafeToAutoAdd(row) {
    if (/auto_increment/i.test(row.EXTRA)) {
        return 'auto_increment columns cannot be safely added via ALTER TABLE ADD COLUMN - this needs a deliberate manual migration';
    }
    if (row.COLUMN_KEY === 'PRI') {
        return 'primary-key columns cannot be safely added via ALTER TABLE ADD COLUMN - this needs a deliberate manual migration';
    }
    if (row.IS_NULLABLE === 'NO' && row.COLUMN_DEFAULT === null) {
        return 'NOT NULL column with no DEFAULT would fail on a non-empty table - add a DEFAULT in schema.sql, or add this column manually';
    }
    return null;
}

// information_schema.COLUMNS.COLUMN_DEFAULT on MariaDB (10.2.7+) is already an SQL literal or expression, not raw
// text: a nullable column with no default reads as the UNQUOTED word NULL (not an SQL NULL), a string default reads
// quoted with doubled quotes ('it''s', and the text "NULL" as 'NULL'), a number as 1.50, current_timestamp() for the
// function. An SQL NULL means "NOT NULL with no default". So the value is passed through as written; only the
// unquoted NULL and CURRENT_TIMESTAMP need care. (Quoting it again - what this used to do - turned "no default" into
// the TEXT 'NULL', broke DATETIME columns outright, and double-quoted every string default.)
function quoteDefault(row) {
    if (row.COLUMN_DEFAULT === null || row.COLUMN_DEFAULT === undefined) {
        return row.IS_NULLABLE === 'YES' ? 'DEFAULT NULL' : '';
    }
    const raw = String(row.COLUMN_DEFAULT).trim();
    if (/^null$/i.test(raw)) {
        return row.IS_NULLABLE === 'YES' ? 'DEFAULT NULL' : '';
    }
    const now = raw.match(/^current_timestamp(?:\((\d*)\))?$/i);
    if (now && ['timestamp', 'datetime'].includes(row.DATA_TYPE)) {
        return now[1] ? `DEFAULT CURRENT_TIMESTAMP(${now[1]})` : 'DEFAULT CURRENT_TIMESTAMP';
    }
    return `DEFAULT ${raw}`;
}

function buildAddColumnClause(row) {
    const nullClause = row.IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL';
    const onUpdate = /on update/i.test(row.EXTRA) ? 'ON UPDATE CURRENT_TIMESTAMP' : '';
    const comment = row.COLUMN_COMMENT
        ? `COMMENT '${row.COLUMN_COMMENT.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
        : '';
    return [`\`${row.COLUMN_NAME}\``, row.COLUMN_TYPE, nullClause, quoteDefault(row), onUpdate, comment]
        .filter(Boolean)
        .join(' ');
}

// Diffs every table that exists in BOTH the live target and the freshly-imported
// reference database. A table present only in the reference is left alone here -
// importSchema() against the live target (already run before this, by the caller)
// is what creates genuinely new tables; this function only ever looks at columns
// on tables that already exist in both. Never diffs a column that exists in both
// (i.e. never proposes changing an existing column's type/default) - additive-only.
async function diffColumns(targetConn, refConn, targetSchema, refSchema) {
    const [targetCols, refCols] = await Promise.all([
        loadColumns(targetConn, targetSchema),
        loadColumns(refConn, refSchema)
    ]);
    const toAdd = [];
    const skipped = [];
    for (const [table, refTableCols] of refCols) {
        const liveTableCols = targetCols.get(table);
        if (!liveTableCols) continue;
        for (const [colName, row] of refTableCols) {
            if (liveTableCols.has(colName)) continue;
            const reason = isUnsafeToAutoAdd(row);
            if (reason) {
                skipped.push({ table, column: colName, reason });
                continue;
            }
            toAdd.push({ table, column: colName, definition: buildAddColumnClause(row) });
        }
    }
    return { toAdd, skipped };
}

// Runs each ALTER TABLE ADD COLUMN individually - one bad statement doesn't abort
// the rest, and the caller gets a precise per-column record of what actually
// happened. table/column names here always come from information_schema of a
// database this same process just created by importing schema.sql - same trust
// level as the dbName/dbUser this codebase already backtick-interpolates elsewhere
// (moduleDatabaseProvisioner.js), never user-supplied input.
async function applyColumnAdditions(targetConn, toAdd) {
    const applied = [];
    const errors = [];
    for (const item of toAdd) {
        try {
            await targetConn.query(`ALTER TABLE \`${item.table}\` ADD COLUMN ${item.definition}`);
            applied.push(item);
        } catch (err) {
            errors.push({ table: item.table, column: item.column, error: err.message });
        }
    }
    return { applied, errors };
}

module.exports = {
    importSchema,
    backupDatabase,
    connectAsProvisioner,
    createReferenceDatabase,
    dropReferenceDatabase,
    diffColumns,
    applyColumnAdditions,
    quoteDefault,
    buildAddColumnClause
};
