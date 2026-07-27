require('dotenv').config({ path: '../.env' });
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');
const readline = require('readline');

const ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser', 'facility_user'];

/**
 * Creates a user and assigns them a role. Throws if the role doesn't exist
 * in setup_roles or the insert fails — callers must handle/report the error.
 */
async function insertAdminUser(pool, { username, firstName, lastName, email, password, role }) {
    const conn = await pool.getConnection();
    try {
        // Validate the role exists before touching setup_users — otherwise an invalid
        // role leaves an orphaned, role-less user behind instead of failing cleanly.
        const roleRows = await conn.query('SELECT id FROM setup_roles WHERE role = ?', [role]);
        if (!roleRows.length) {
            throw new Error(`Role '${role}' does not exist in the setup_roles table — was schema.sql imported?`);
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const result = await conn.query(`
            INSERT INTO setup_users (username, first_name, last_name, email, password_hash, status, created_at)
            VALUES (?, ?, ?, ?, ?, 'active', NOW())
        `, [username, firstName, lastName, email, hashedPassword]);

        const userId = Number(result.insertId);

        await conn.query(`
            INSERT INTO setup_user_roles (user_id, role_id, assigned_at)
            VALUES (?, ?, NOW())
        `, [userId, roleRows[0].id]);

        return { userId, username, email, role };
    } finally {
        conn.release();
    }
}

async function runCli() {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const question = (prompt) => new Promise((resolve) => rl.question(prompt, resolve));

    console.log('=========================================');
    console.log('Create First Admin User');
    console.log('=========================================\n');

    const username = await question('Username: ');
    const firstName = await question('First Name: ');
    const lastName = await question('Last Name: ');
    const email = await question('Email: ');
    const password = await question('Password: ');

    console.log('\nAvailable roles:');
    ROLES.forEach((r, i) => console.log(`${i + 1}. ${r}`));

    const roleChoice = await question('\nSelect role (1-6): ');
    const role = ROLES[parseInt(roleChoice, 10) - 1];

    if (!role) {
        console.error('Invalid role selection');
        rl.close();
        process.exitCode = 1;
        return;
    }

    const pool = mariadb.createPool({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        connectionLimit: 5
    });

    try {
        const created = await insertAdminUser(pool, { username, firstName, lastName, email, password, role });
        console.log('\n=========================================');
        console.log('User created successfully!');
        console.log('=========================================');
        console.log(`Username: ${created.username}`);
        console.log(`Email: ${created.email}`);
        console.log(`Role: ${created.role}`);
        console.log('=========================================');
    } catch (err) {
        console.error('Error creating user:', err.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
        rl.close();
    }
}

module.exports = { insertAdminUser, ROLES };

if (require.main === module) {
    runCli();
}
