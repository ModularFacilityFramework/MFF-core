require('dotenv').config({ path: '../.env' });
const { execSync } = require('child_process');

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
  execSync(`sudo mysql -e "${sql}"`, { stdio: 'inherit' });
  console.log('\nDatabase and user created successfully!\n');
  
  console.log('Importing schema...');
  execSync(`mysql -u ${process.env.DB_USER} -p${process.env.DB_PASSWORD} ${process.env.DB_NAME} < schema.sql`, { stdio: 'inherit' });
  console.log('\nSchema imported successfully!\n');
  console.log('=========================================');
  console.log('Database setup complete!');
  console.log('=========================================');
} catch (err) {
  console.error('Error:', err.message);
  process.exit(1);
}
