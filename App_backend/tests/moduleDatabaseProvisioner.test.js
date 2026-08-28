// Integration test for module database provisioning
// (App_backend/src/core/services/moduleDatabaseProvisioner.js). Requires a
// real, reachable MariaDB with a DB_PROVISION_USER/DB_PROVISION_PASSWORD
// account already set up per docs/MFF-Core_module-database-provisioning.md. Skips
// gracefully (with a warning) if either isn't configured or unreachable, so
// `npm test` still passes in an environment with no such account.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const os = require('os');
const path = require('path');
const dotenv = require('dotenv');
const mariadb = require('mariadb');
const { ensureModuleDatabase, resetModuleDatabase } = require('../src/core/services/moduleDatabaseProvisioner');

const testId = `td${Date.now().toString().slice(-8)}`;
const dbName = `mff_module_${testId}`;
let moduleDir;
let adminConn;
let reachable = false;

beforeAll(async () => {
  if (!process.env.DB_PROVISION_USER || !process.env.DB_PROVISION_PASSWORD) {
    // eslint-disable-next-line no-console
    console.warn(
      '[moduleDatabaseProvisioner.test.js] Skipping — DB_PROVISION_USER/DB_PROVISION_PASSWORD ' +
      'not set. See docs/MFF-Core_module-database-provisioning.md to create a test provisioning account.'
    );
    return;
  }

  try {
    adminConn = await mariadb.createConnection({
      host: process.env.DB_HOST,
      user: process.env.DB_PROVISION_USER,
      password: process.env.DB_PROVISION_PASSWORD,
      connectTimeout: 2000
    });
    reachable = true;
  } catch (err) {
    reachable = false;
    // eslint-disable-next-line no-console
    console.warn(`[moduleDatabaseProvisioner.test.js] Skipping — cannot reach MariaDB as DB_PROVISION_USER (${err.message}).`);
    return;
  }

  moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-module-test-'));
  fs.writeFileSync(path.join(moduleDir, 'module.manifest.json'), JSON.stringify({
    id: testId,
    label: 'Test Module',
    version: '0.0.1',
    tablePrefix: `${testId}_`,
    mountPath: `/${testId}`,
    backendEntry: 'backend/index.js',
    frontendEntry: 'frontend/index.js'
  }));
  fs.mkdirSync(path.join(moduleDir, 'backend', 'db'), { recursive: true });
  fs.writeFileSync(
    path.join(moduleDir, 'backend', 'db', 'schema.sql'),
    `CREATE TABLE IF NOT EXISTS \`${testId}_things\` (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;\n`
  );
}, 15000);

afterAll(async () => {
  if (reachable && adminConn) {
    try { await adminConn.query(`DROP DATABASE IF EXISTS \`${dbName}\``); } catch (err) { /* best-effort cleanup */ }
    try { await adminConn.query(`DROP USER IF EXISTS '${dbName}'@'${process.env.DB_HOST}'`); } catch (err) { /* best-effort cleanup */ }
    await adminConn.end();
  }
  if (moduleDir && fs.existsSync(moduleDir)) fs.rmSync(moduleDir, { recursive: true, force: true });
  const backupDir = path.join(__dirname, '..', '..', 'backups', 'modules', testId);
  if (fs.existsSync(backupDir)) fs.rmSync(backupDir, { recursive: true, force: true });
}, 15000);

test('fresh install provisions a dedicated database and writes the module .env', async () => {
  if (!reachable) return;
  const result = await ensureModuleDatabase(testId, moduleDir);
  expect(result.provisioned).toBe(true);

  const envPath = path.join(moduleDir, '.env');
  expect(fs.existsSync(envPath)).toBe(true);
  const env = dotenv.parse(fs.readFileSync(envPath));
  expect(env.MODULE_DB_NAME).toBe(dbName);
  expect(env.MODULE_DB_USER).toBe(dbName);

  const rows = await adminConn.query(
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [dbName]
  );
  expect(rows.length).toBe(1);
}, 20000);

test('update backs up existing data before re-applying schema', async () => {
  if (!reachable) return;
  const result = await ensureModuleDatabase(testId, moduleDir);
  expect(result.provisioned).toBe(false);
  expect(fs.existsSync(result.backupFile)).toBe(true);
  expect(fs.existsSync(`${result.backupFile}.sha256`)).toBe(true);
}, 20000);

test('refuses to auto-recover an orphaned database (exists, but .env is gone)', async () => {
  if (!reachable) return;
  fs.rmSync(path.join(moduleDir, '.env'));
  await expect(ensureModuleDatabase(testId, moduleDir)).rejects.toThrow(/already exists/);
}, 20000);

test('reset drops an orphaned database with no .env, producing no backup', async () => {
  if (!reachable) return;
  const result = await resetModuleDatabase(testId, moduleDir);
  expect(result.backupFile).toBeNull();

  const rows = await adminConn.query(
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [dbName]
  );
  expect(rows.length).toBe(0);
}, 20000);

test('reset backs up a reachable database before dropping it', async () => {
  if (!reachable) return;
  const provision = await ensureModuleDatabase(testId, moduleDir);
  expect(provision.provisioned).toBe(true);

  const result = await resetModuleDatabase(testId, moduleDir);
  expect(result.backupFile).not.toBeNull();
  expect(fs.existsSync(result.backupFile)).toBe(true);

  const rows = await adminConn.query(
    'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [dbName]
  );
  expect(rows.length).toBe(0);
}, 20000);
