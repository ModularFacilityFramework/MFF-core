// Keeps this deployment's module-database "provisioner" working BY ITSELF, from inside the app, so that
// Install / Update in Preferences -> Modules never ends in "run a script on the server".
//
// Background (docs/MFF-Core_module-database-provisioning.md): creating a module's database + user is done by a
// narrowly scoped MariaDB account (DB_PROVISION_USER): it may CREATE USER, owns everything named mff_module_%,
// and may EXECUTE one root-defined procedure, mff_provisioning.grant_module_db, which performs the single GRANT
// MariaDB will not let a wildcard grant perform. install/setup-provisioner.js used to be the only way to set that
// up (a manual `sudo mysql` step). This service does the same thing on demand:
//
//   1. Fast path - the provisioner connects and already holds what it needs: nothing is touched.
//   2. Repair - using the app's OWN database account (config/database.js, DB_USER), which in every deployment
//      already holds the privileges needed (ALL on *.*), it creates what is missing, and only that:
//        - the grant procedure, if it does not exist (an existing one is NEVER redefined: the procedure and the
//          mff_provisioning schema are shared by every MFF-core deployment on the same MariaDB server),
//        - this deployment's provisioner account, if it does not exist (never ALTERed: a same-named account of
//          another deployment is left exactly as it is, with a clear error instead),
//        - the provisioner's three grants (EXECUTE on that one procedure, ALL on mff_module_%, CREATE USER).
//      A generated DB_PROVISION_USER/PASSWORD pair is written to App_backend/.env only after it was verified.
//   3. Fallback - if the provisioner still cannot EXECUTE the procedure (the app account may not re-grant), the
//      one CALL is made by the app account instead (it holds EXECUTE through ALL on *.*), which needs no grant
//      option at all because the procedure runs as its definer. Databases and users are still created by the
//      provisioner.
//
// All SQL here is fixed text; identifiers come from validated configuration (DB_PROVISION_USER) or the module id
// regex, passwords are hex. The app account is used only for this and only from the admin-only Install/Update/
// Reset/Apply-Schema endpoints.
const crypto = require('crypto');

const IDENT = /^[A-Za-z0-9_.-]+$/;
const HOST = /^[A-Za-z0-9._:-]+$/;
const PROC_SCHEMA = 'mff_provisioning';
const PROC_NAME = 'grant_module_db';

// The one CREATE PROCEDURE statement, shared with install/setup-provisioner.js (which wraps it in DELIMITER).
const GRANT_PROCEDURE_SQL = `CREATE PROCEDURE \`${PROC_SCHEMA}\`.\`${PROC_NAME}\`(IN p_db VARCHAR(64), IN p_host VARCHAR(255))
SQL SECURITY DEFINER
BEGIN
  IF p_db NOT REGEXP '^mff_module_[a-z][a-z0-9_]*$' OR CHAR_LENGTH(p_db) > 32 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'grant_module_db: database name must be mff_module_<id>';
  END IF;
  IF p_host NOT REGEXP '^[A-Za-z0-9._:-]+$' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'grant_module_db: invalid host';
  END IF;
  SET @mff_grant_sql = CONCAT('GRANT ALL PRIVILEGES ON \`', p_db, '\`.* TO \`', p_db, '\`@\`', p_host, '\`');
  PREPARE mff_grant_stmt FROM @mff_grant_sql;
  EXECUTE mff_grant_stmt;
  DEALLOCATE PREPARE mff_grant_stmt;
END`;

function hostsFor(dbHost) {
    return Array.from(new Set(['127.0.0.1', 'localhost', dbHost].filter(Boolean)));
}

function grantTextOf(row) {
    return String(Object.values(row || {})[0] || '');
}

// What a list of SHOW GRANTS rows adds up to, for the three things the provisioner needs.
function describeGrants(rows) {
    const lines = (rows || []).map(grantTextOf);
    const on = (re) => lines.filter((l) => re.test(l));
    const globalAll = on(/^GRANT ALL PRIVILEGES ON \*\.\*/i).length > 0;
    const procOnly = new RegExp(`^GRANT .*\\bEXECUTE\\b.* ON PROCEDURE \`?${PROC_SCHEMA}\`?\\.\`?${PROC_NAME}\`?`, 'i');
    const schemaWide = new RegExp(`^GRANT .*(ALL PRIVILEGES|\\bEXECUTE\\b).* ON \`?${PROC_SCHEMA}\`?\\.\\*`, 'i');
    return {
        globalAll,
        canExecute: globalAll || on(procOnly).length > 0 || on(schemaWide).length > 0,
        canCreateUser: globalAll || on(/^GRANT .*\bCREATE USER\b.* ON \*\.\*/i).length > 0,
        ownsModuleDatabases: globalAll || on(/^GRANT ALL PRIVILEGES ON `mff\\_module\\_%`\.\*/i).length > 0,
        canGrant: lines.some((l) => /WITH GRANT OPTION\s*$/i.test(l) && /ON \*\.\*/.test(l))
    };
}

const isProcDenied = (err) =>
    !!err && (err.errno === 1370 || err.errno === 1044 || /execute command denied|denied to user .* for routine/i.test(err.message || ''));

function createProvisionerService(deps = {}) {
    const env = deps.env || process.env;
    const connectApp = deps.connectApp || (async () => require('../config/database').getConnection());
    const connectAs = deps.connectAs || ((host, user, password) => require('./dbOpsService').connectAsProvisioner(host, user, password));
    const appendEnv = deps.appendEnv || ((entries) => require('./coreEnvService').appendToCoreEnv(entries));
    const dbHost = () => env.DB_HOST || '127.0.0.1';

    let inFlight = null;

    async function grantsOf(conn) {
        return describeGrants(await conn.query('SHOW GRANTS FOR CURRENT_USER()'));
    }

    // A name for a deployment that has none configured: distinct per deployment because it comes from this
    // deployment's own database name (two deployments never share a core database on one server).
    function generatedUserName() {
        const base = String(env.DB_NAME || 'core').toLowerCase().replace(/[^a-z0-9_]/g, '_');
        return `mff_prov_${base}`.slice(0, 32);
    }

    async function repair({ user, password, hosts, alreadyConnectable, verifyConnectable }) {
        const app = await connectApp();
        const actions = [];
        try {
            const have = await grantsOf(app);
            if (!have.globalAll) {
                throw new Error(
                    "The app's own database account does not hold ALL PRIVILEGES on *.*, so it cannot set up the module " +
                    'provisioner by itself. Grant it once on the database server, or run install/setup-provisioner.js.'
                );
            }

            // 1. the grant procedure - created only if it does not exist anywhere yet, never redefined
            const procRows = await app.query(
                'SELECT 1 FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ? AND ROUTINE_TYPE = \'PROCEDURE\'',
                [PROC_SCHEMA, PROC_NAME]
            );
            if (procRows.length === 0) {
                if (!have.canGrant) {
                    throw new Error(
                        `The grant procedure ${PROC_SCHEMA}.${PROC_NAME} does not exist yet and the app's database account ` +
                        'cannot create a working one (it needs WITH GRANT OPTION). Create it once with install/setup-provisioner.js.'
                    );
                }
                await app.query(`CREATE DATABASE IF NOT EXISTS \`${PROC_SCHEMA}\``);
                await app.query(GRANT_PROCEDURE_SQL);
                actions.push('created grant procedure');
            }

            // 2. the provisioner account itself (never altered if it exists)
            const accounts = hosts.map((h) => `'${user}'@'${h}'`);
            for (const a of accounts) {
                await app.query(`CREATE USER IF NOT EXISTS ${a} IDENTIFIED BY '${password}'`);
            }

            // Never grant anything to an account whose password is not the one configured here: a same-named
            // account of another deployment is reported and left exactly as it was.
            if (!alreadyConnectable) await verifyConnectable();

            // 3. its grants. Each is independent: if the app account cannot re-grant one, the rest still apply and the
            //    EXECUTE gap is covered by the fallback in grantModuleDb().
            const grantStatements = (a) => [
                `GRANT EXECUTE ON PROCEDURE \`${PROC_SCHEMA}\`.\`${PROC_NAME}\` TO ${a}`,
                `GRANT ALL PRIVILEGES ON \`mff\\_module\\_%\`.* TO ${a}`,
                'GRANT CREATE USER ON *.* TO ' + a
            ];
            const failures = [];
            for (const a of accounts) {
                for (const sql of grantStatements(a)) {
                    try { await app.query(sql); } catch (err) { failures.push(`${sql.split(' TO ')[0]}: ${err.message}`); }
                }
            }
            actions.push(failures.length ? `granted what the app account may (${failures.length} grant(s) refused)` : 'granted the provisioner its privileges');
            return { actions, failures };
        } finally {
            try { app.release ? app.release() : await app.end(); } catch (_) { /* ignore */ }
        }
    }

    async function doEnsure() {
        const host = dbHost();
        let user = env.DB_PROVISION_USER;
        let password = env.DB_PROVISION_PASSWORD;
        const configured = !!(user && password);

        // Fast path: configured and already sufficient - one connection, nothing changed.
        let connectable = false;
        if (configured) {
            let conn;
            try {
                conn = await connectAs(host, user, password);
                connectable = true;
                const have = await grantsOf(conn);
                if (have.canExecute && have.canCreateUser && have.ownsModuleDatabases) {
                    return { user, password, repaired: [], executor: 'provisioner' };
                }
            } catch (err) {
                // not connectable yet (account missing, or wrong password): repaired below
            } finally {
                if (conn) { try { await conn.end(); } catch (_) { /* ignore */ } }
            }
        }

        const generated = !configured;
        if (generated) {
            user = generatedUserName();
            password = crypto.randomBytes(24).toString('hex');
        }
        if (!IDENT.test(user)) throw new Error('DB_PROVISION_USER may contain only letters, digits, _ . -');
        if (/['\\\n\r]/.test(password)) throw new Error("DB_PROVISION_PASSWORD must not contain ', \\ or a newline");
        const hosts = hostsFor(host);
        for (const h of hosts) if (!HOST.test(h)) throw new Error(`Invalid database host '${h}'`);

        const collision = (err) => new Error(
            `The module provisioner account '${user}' exists on this database server but not with the password ` +
            `configured here (it probably belongs to another MFF-core deployment). Set a deployment-distinct ` +
            `DB_PROVISION_USER/DB_PROVISION_PASSWORD in App_backend/.env (or remove both lines and one is generated). ` +
            `Nothing of that account was changed. (${err.message})`
        );
        const verifyConnectable = async () => {
            let c;
            try { c = await connectAs(host, user, password); } catch (err) { throw collision(err); }
            try { await c.end(); } catch (_) { /* ignore */ }
        };

        const { actions, failures } = await repair({ user, password, hosts, alreadyConnectable: connectable, verifyConnectable });

        // Verify the result: the provisioner must now really connect and hold what it needs.
        let conn;
        try {
            conn = await connectAs(host, user, password);
        } catch (err) {
            throw collision(err);
        }
        let have;
        try { have = await grantsOf(conn); } finally { try { await conn.end(); } catch (_) { /* ignore */ } }

        if (generated) appendEnv({ DB_PROVISION_USER: user, DB_PROVISION_PASSWORD: password });

        if (!have.canCreateUser || !have.ownsModuleDatabases) {
            throw new Error(
                `The module provisioner '${user}' still lacks privileges after repair and the app's database account ` +
                `could not grant them: ${failures.join('; ')}.`
            );
        }
        return { user, password, repaired: actions, executor: have.canExecute ? 'provisioner' : 'app' };
    }

    // Idempotent and concurrency-safe: simultaneous callers share one run.
    function ensureProvisioner() {
        if (!inFlight) inFlight = doEnsure().finally(() => { inFlight = null; });
        return inFlight;
    }

    // CALL grant_module_db through whichever account may execute it: the provisioner normally, the app account
    // as the fallback (also retried automatically if the provisioner's EXECUTE turns out not to work).
    async function grantModuleDb(provisionerConn, executor, dbName, host) {
        const sql = `CALL \`${PROC_SCHEMA}\`.\`${PROC_NAME}\`(?, ?)`;
        if (executor === 'provisioner') {
            try {
                await provisionerConn.query(sql, [dbName, host]);
                return;
            } catch (err) {
                if (!isProcDenied(err)) throw err;
            }
        }
        const app = await connectApp();
        try {
            await app.query(sql, [dbName, host]);
        } finally {
            try { app.release ? app.release() : await app.end(); } catch (_) { /* ignore */ }
        }
    }

    return { ensureProvisioner, grantModuleDb };
}

module.exports = {
    createProvisionerService,
    ...createProvisionerService(),
    describeGrants,
    hostsFor,
    GRANT_PROCEDURE_SQL,
    PROC_SCHEMA,
    PROC_NAME
};
