require('dotenv').config({ path: '../.env' });
const fs = require('fs');
const { spawnSync } = require('child_process');

console.log('=========================================');
console.log('Database Setup');
console.log('=========================================');
console.log(`Database: ${process.env.DB_NAME}`);
console.log(`Host: ${process.env.DB_HOST}`);
console.log(`User: ${process.env.DB_USER}`);
console.log('=========================================\n');

// DB_NAME is used as a bare SQL identifier below (CREATE DATABASE / GRANT ... ON),
// which MariaDB rejects unquoted if it contains a hyphen or other special
// character (e.g. "MFF-core" fails with a syntax error). Backtick-quoting makes
// any valid database name work regardless of what characters it contains.
if (process.env.DB_NAME.includes('`')) {
  console.error('Error: DB_NAME cannot contain a backtick (`) character.');
  process.exit(1);
}

const sql = `
CREATE DATABASE IF NOT EXISTS \`${process.env.DB_NAME}\`;
CREATE USER IF NOT EXISTS '${process.env.DB_USER}'@'${process.env.DB_HOST}' IDENTIFIED BY '${process.env.DB_PASSWORD}';
GRANT ALL PRIVILEGES ON \`${process.env.DB_NAME}\`.* TO '${process.env.DB_USER}'@'${process.env.DB_HOST}';
FLUSH PRIVILEGES;
`;

try {
  console.log('Creating database and user (requires sudo)...');
  // Passed as a real argv element via spawnSync, not interpolated into a shell
  // command string - the mysql binary receives the SQL exactly as written, so
  // backticks/quotes/$ in it are never parsed as shell syntax (command
  // substitution, variable expansion, etc.). stdio stays fully inherited so
  // sudo can still prompt for a password on the real terminal if it needs to.
  let result = spawnSync('sudo', ['mysql', '-e', sql], { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Failed to create database and user');
  }
  console.log('\nDatabase and user created successfully!\n');

  console.log('Importing schema...');
  const schemaSql = fs.readFileSync('schema.sql', 'utf8');
  // -h is required: without it, the client connects via the local unix socket, which
  // MariaDB authenticates as host "localhost" - a different grant than the
  // '...'@'${DB_HOST}' user just created above whenever DB_HOST isn't literally
  // "localhost" (e.g. "127.0.0.1"), causing "Access denied" despite the user existing.
  result = spawnSync(
    'mysql',
    ['-h', process.env.DB_HOST, '-u', process.env.DB_USER, `-p${process.env.DB_PASSWORD}`, process.env.DB_NAME],
    { input: schemaSql, stdio: ['pipe', 'inherit', 'inherit'] }
  );
  if (result.status !== 0) {
    throw new Error('Failed to import schema');
  }
  console.log('\nSchema imported successfully!\n');

  // Records this deployment's mode ONCE - see docs/MFF-Core_predetermined-mode.md.
  // 'standard' (default) if DEPLOYMENT_MODE isn't set, so a .env that predates this
  // feature behaves exactly as it always has. index.js checks this row against
  // DEPLOYMENT_MODE at every startup and refuses to run on a mismatch - this is
  // what makes switching modes actually require a fresh install, not an .env edit.
  const deploymentMode = (process.env.DEPLOYMENT_MODE || 'standard').trim();
  if (!['standard', 'predetermined'].includes(deploymentMode)) {
    console.error(`Error: DEPLOYMENT_MODE must be "standard" or "predetermined" (got "${deploymentMode}").`);
    process.exit(1);
  }
  console.log(`Recording deployment mode: ${deploymentMode}...`);
  const modeSql = `INSERT INTO core_deployment_mode (id, mode) VALUES (1, '${deploymentMode}');`;
  result = spawnSync(
    'mysql',
    ['-h', process.env.DB_HOST, '-u', process.env.DB_USER, `-p${process.env.DB_PASSWORD}`, process.env.DB_NAME],
    { input: modeSql, stdio: ['pipe', 'inherit', 'inherit'] }
  );
  if (result.status !== 0) {
    throw new Error('Failed to record deployment mode');
  }
  console.log('Deployment mode recorded.\n');

  console.log('=========================================');
  console.log('Database setup complete!');
  console.log('=========================================');
} catch (err) {
  console.error('Error:', err.message);
  process.exit(1);
}
