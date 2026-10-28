// One-time, per-deployment setup of the account the running backend uses to
// provision a database for each installed module - see
// docs/MFF-Core_module-database-provisioning.md. Run once (never per module):
//   cd App_backend/install && node setup-provisioner.js
//
// Why a stored procedure: MariaDB will not let a wildcard grant
// (`mff\_module\_%`.* WITH GRANT OPTION) re-grant on a specific database, so the
// provisioner could never GRANT to a new module's user without a manual,
// per-module `sudo mysql` step. Instead root defines ONE procedure
// (SQL SECURITY DEFINER) that performs that single GRANT, but only for names
// matching mff_module_<id> and only to the user of the same name. The
// provisioner gets EXECUTE on it - no broad privilege, nothing per module.
// Idempotent; ends with a self-test that proves it works on this MariaDB.
const { spawnSync } = require('child_process');

const IDENT = /^[A-Za-z0-9_.-]+$/;
const HOST = /^[A-Za-z0-9._:-]+$/;
const SELFTEST_ID = 'mff_module_setupselftest';

function validate({ user, password, hosts }) {
    if (!user || !IDENT.test(user)) {
        throw new Error('DB_PROVISION_USER must be set and contain only letters, digits, _ . -');
    }
    if (!password || /['\\\n\r]/.test(password)) {
        throw new Error("DB_PROVISION_PASSWORD must be set and must not contain ', \\ or a newline");
    }
    for (const h of hosts) {
        if (!HOST.test(h)) throw new Error(`Invalid host '${h}'`);
    }
}

function hostsFor(dbHost) {
    return Array.from(new Set(['127.0.0.1', 'localhost', dbHost].filter(Boolean)));
}

// Run as root (sudo mysql). Uses DELIMITER, so it must be piped on stdin.
function buildSetupSql({ user, password, hosts }) {
    validate({ user, password, hosts });
    const accounts = hosts.map((h) => `'${user}'@'${h}'`);
    return `
CREATE DATABASE IF NOT EXISTS \`mff_provisioning\`;
DROP PROCEDURE IF EXISTS \`mff_provisioning\`.\`grant_module_db\`;
DELIMITER $$
CREATE PROCEDURE \`mff_provisioning\`.\`grant_module_db\`(IN p_db VARCHAR(64), IN p_host VARCHAR(255))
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
END$$
DELIMITER ;
${accounts.map((a) => `CREATE USER IF NOT EXISTS ${a} IDENTIFIED BY '${password}';`).join('\n')}
${accounts.map((a) => `GRANT EXECUTE ON PROCEDURE \`mff_provisioning\`.\`grant_module_db\` TO ${a};`).join('\n')}
${accounts.map((a) => `GRANT ALL PRIVILEGES ON \`mff\\_module\\_%\`.* TO ${a};`).join('\n')}
${accounts.map((a) => `GRANT CREATE USER ON *.* TO ${a};`).join('\n')}
`;
}

// Run as the provisioner itself (mysql -h <host> -u <user>): the exact calls
// provisionFresh() makes. Proves the grant works end to end on this server.
function buildSelfTestSql(host, selfTestPassword) {
    if (!HOST.test(host)) throw new Error(`Invalid host '${host}'`);
    if (!/^[A-Za-z0-9]+$/.test(selfTestPassword || '')) throw new Error('Invalid self-test password');
    return `
CREATE DATABASE \`${SELFTEST_ID}\`;
CREATE USER '${SELFTEST_ID}'@'${host}' IDENTIFIED BY '${selfTestPassword}';
CALL \`mff_provisioning\`.\`grant_module_db\`('${SELFTEST_ID}', '${host}');
`;
}

function buildSelfTestCleanupSql(host) {
    return `
DROP DATABASE IF EXISTS \`${SELFTEST_ID}\`;
DROP USER IF EXISTS '${SELFTEST_ID}'@'${host}';
`;
}

function runCli() {
  require('dotenv').config({ path: '../.env' });
  const user = process.env.DB_PROVISION_USER;
  const password = process.env.DB_PROVISION_PASSWORD;
  const dbHost = process.env.DB_HOST || '127.0.0.1';

  console.log('=========================================');
  console.log('Module database provisioner setup');
  console.log('=========================================');
  console.log(`Provisioning account: ${user}`);
  console.log(`DB_HOST: ${dbHost}\n`);

  try {
    const sql = buildSetupSql({ user, password, hosts: hostsFor(dbHost) });
    console.log('Creating account and grant procedure (requires sudo)...');
    let result = spawnSync('sudo', ['mysql'], { input: sql, stdio: ['pipe', 'inherit', 'inherit'] });
    if (result.status !== 0) throw new Error('Failed to create the provisioner account/procedure');
    console.log('Created.\n');

    console.log(`Self-test as '${user}'@'${dbHost}' (creates and drops a scratch database)...`);
    const runAsProvisioner = (input) =>
      spawnSync('mysql', ['-h', dbHost, '-u', user, `-p${password}`], { input, encoding: 'utf8' });

    const selfTestPassword = require('crypto').randomBytes(16).toString('hex');
    result = runAsProvisioner(buildSelfTestSql(dbHost, selfTestPassword));
    if (result.status === 0) {
      // The granted user must actually be able to use its database.
      result = spawnSync(
        'mysql',
        ['-h', dbHost, '-u', SELFTEST_ID, `-p${selfTestPassword}`, SELFTEST_ID, '-e', 'CREATE TABLE selftest (id INT)'],
        { encoding: 'utf8' }
      );
    }
    const failed = result.status !== 0;
    const detail = `${result.stdout || ''}${result.stderr || ''}`.trim();
    runAsProvisioner(buildSelfTestCleanupSql(dbHost));
    if (failed) {
      throw new Error(
        `Self-test failed - modules would not be installable. MariaDB said:\n${detail}\n` +
        `If this is "Access denied" for '${user}', the account may already exist on this MariaDB server ` +
        `(e.g. used by another deployment) with a different password - use a deployment-distinct DB_PROVISION_USER.`
      );
    }
    console.log('Self-test passed.\n');

    console.log('=========================================');
    console.log('Done. Modules can now be installed with no further database setup.');
    console.log('=========================================');
  } catch (err) {
    console.error('Error:', err.message);
    process.exit(1);
  }
}

if (require.main === module) runCli();

module.exports = { buildSetupSql, buildSelfTestSql, buildSelfTestCleanupSql, hostsFor, SELFTEST_ID };
