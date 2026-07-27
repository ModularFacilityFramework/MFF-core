// Integration test for the install flow (App_backend/install/schema.sql +
// create-admin-user.js). Requires a real, reachable MariaDB — set DB_HOST /
// DB_USER / DB_PASSWORD / DB_NAME to point at a database the configured user
// can create tables and rows in. Skips gracefully (with a warning) if no
// database is reachable, so `npm test` still passes in an environment with
// no MariaDB configured.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { insertAdminUser, ROLES } = require('../install/create-admin-user');

const schemaPath = path.join(__dirname, '..', 'install', 'schema.sql');

let pool;
let reachable = false;

beforeAll(async () => {
  pool = mariadb.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: 2,
    connectTimeout: 2000,
    acquireTimeout: 3000,
    bigIntAsNumber: true,
    insertIdAsNumber: true,
    multipleStatements: true
  });

  try {
    const conn = await pool.getConnection();
    conn.release();
    reachable = true;
  } catch (err) {
    reachable = false;
    // eslint-disable-next-line no-console
    console.warn(
      `[install.test.js] Skipping — cannot reach MariaDB at ${process.env.DB_HOST} ` +
      `as ${process.env.DB_USER}/${process.env.DB_NAME} (${err.message}). ` +
      `Set DB_HOST/DB_USER/DB_PASSWORD/DB_NAME to a real test database to run this suite.`
    );
  }
}, 10000);

afterAll(async () => {
  if (pool) await pool.end();
});

test('schema.sql imports cleanly and seeds all roles', async () => {
  if (!reachable) return;
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  const conn = await pool.getConnection();
  try {
    await conn.query(schemaSql);
    const roles = await conn.query('SELECT role FROM setup_roles ORDER BY role');
    expect(roles.map(r => r.role).sort()).toEqual([...ROLES].sort());
  } finally {
    conn.release();
  }
});

test('insertAdminUser creates a user and assigns the requested role', async () => {
  if (!reachable) return;
  const username = `_test_admin_${Date.now()}`;
  let userId;
  try {
    const created = await insertAdminUser(pool, {
      username,
      firstName: 'Test',
      lastName: 'Admin',
      email: `${username}@example.test`,
      password: 'TestPassword123',
      role: 'administrator'
    });
    userId = created.userId;

    expect(created.username).toBe(username);
    expect(created.role).toBe('administrator');

    const conn = await pool.getConnection();
    try {
      const rows = await conn.query(
        `SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id WHERE ur.user_id = ?`,
        [userId]
      );
      expect(rows.map(r => r.role)).toEqual(['administrator']);
    } finally {
      conn.release();
    }
  } finally {
    if (userId) {
      const conn = await pool.getConnection();
      await conn.query('DELETE FROM setup_users WHERE id = ?', [userId]);
      conn.release();
    }
  }
});

test('insertAdminUser rejects a role that does not exist in setup_roles', async () => {
  if (!reachable) return;
  const username = `_test_bad_role_${Date.now()}`;
  await expect(insertAdminUser(pool, {
    username,
    firstName: 'Test',
    lastName: 'BadRole',
    email: `${username}@example.test`,
    password: 'TestPassword123',
    role: 'not_a_real_role'
  })).rejects.toThrow(/does not exist in the setup_roles table/);
});
