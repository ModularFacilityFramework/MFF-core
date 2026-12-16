// The one schema-apply orchestration algorithm used by BOTH core's own database
// (databaseManagementRoutes.js) and every module's own database
// (moduleDatabaseProvisioner.js's ensureModuleDatabase) - one diff engine, not two.
// See docs/MFF-Core_module-database-provisioning.md for the full design and why
// this needs no new database grant beyond what DB_PROVISION_USER already has.
const crypto = require('crypto');
const mariadb = require('mariadb');
const dbOps = require('./dbOpsService');
const provisionerService = require('./provisionerService');
const { getLogger } = require('./logger');
const { schemaProblems } = require('./schemaFileCheck');

const log = getLogger('schemaSync');

// Always prefixed mff_module_ so the throwaway reference database satisfies the
// exact `mff_module_%` wildcard DB_PROVISION_USER is already granted on - no new
// SQL grant is ever run against the server for this. A random suffix means
// concurrent Apply Schema clicks (core + a module, or two admins) never collide,
// and the name never needs to be predictable.
function refDbNameFor(prefix) {
    const suffix = crypto.randomBytes(4).toString('hex');
    return `mff_module__schemadiff_${prefix}_${suffix}`;
}

/**
 * @param {{dbConfig: {host,user,password,name}, schemaPath: string, refDbNamePrefix: string}} args
 *   dbConfig is the LIVE target's own credentials (core's DB_USER/DB_PASSWORD/DB_NAME,
 *   or a module's own MODULE_<ID>_DB_* creds) - never the provisioning account, since the
 *   target database already owns full DDL rights on itself.
 * @returns {Promise<{columnsAdded: Array, columnsSkipped: Array, errors: Array, problems: string[]}>}
 *   problems: what schema.sql names and the database still has not (see schemaFileCheck.js): not up to date.
 */
async function applySchema({ dbConfig, schemaPath, refDbNamePrefix }) {
    // Repairs/creates the provisioner account from inside the app if this deployment lacks it (see provisionerService.js).
    const prov = await provisionerService.ensureProvisioner();
    const provisionerCreds = { host: dbConfig.host, user: prov.user, password: prov.password };

    // Step 1: safe, pre-existing behavior - creates any genuinely new tables
    // against the live target. CREATE TABLE IF NOT EXISTS only, unchanged.
    dbOps.importSchema(dbConfig, schemaPath);

    // Steps 2-5: reference-database diff for new columns on already-existing tables.
    // targetConn must select dbConfig.name as its default database - the later
    // ALTER TABLE `table` ADD COLUMN ... statements are unqualified (no db prefix),
    // so without this MariaDB has no database context to run them against and
    // fails with "No database selected" even though the diff step itself (pure
    // information_schema queries, which are schema-qualified by their own WHERE
    // clause) works fine without one.
    const refDbName = refDbNameFor(refDbNamePrefix);
    const targetConn = await mariadb.createConnection({
        host: dbConfig.host, user: dbConfig.user, password: dbConfig.password, database: dbConfig.name
    });
    let refConn;
    const summary = { columnsAdded: [], columnsSkipped: [], errors: [], problems: [] };
    try {
        await dbOps.createReferenceDatabase(provisionerCreds, refDbName, schemaPath);
        refConn = await dbOps.connectAsProvisioner(
            provisionerCreds.host, provisionerCreds.user, provisionerCreds.password
        );
        const { toAdd, skipped } = await dbOps.diffColumns(targetConn, refConn, dbConfig.name, refDbName);
        summary.columnsSkipped = skipped;
        const { applied, errors } = await dbOps.applyColumnAdditions(targetConn, toAdd);
        summary.columnsAdded = applied;
        summary.errors = errors;
        // The server log (journalctl -u <backend unit>) is where a failed or skipped column must be visible: the
        // response of an Update only reaches whoever clicked it.
        for (const c of applied) log.info({ db: dbConfig.name, table: c.table, column: c.column, definition: c.definition }, 'schema sync: column added');
        for (const c of skipped) log.warn({ db: dbConfig.name, table: c.table, column: c.column, reason: c.reason }, 'schema sync: column NOT added (needs a manual change)');
        for (const e of errors) log.error({ db: dbConfig.name, table: e.table, column: e.column, error: e.error }, 'schema sync: adding a column FAILED');
        summary.problems = await schemaProblems(targetConn, dbConfig.name, schemaPath, [...skipped, ...errors]);
        for (const problem of summary.problems) log.error({ db: dbConfig.name }, `schema sync: NOT up to date - ${problem}`);
    } finally {
        if (refConn) await refConn.end();
        // Always attempted, even if the diff/apply steps above threw - a throwaway
        // database is never left behind on the server.
        await dbOps.dropReferenceDatabase(provisionerCreds, refDbName);
        await targetConn.end();
    }
    return summary;
}

module.exports = { applySchema };
