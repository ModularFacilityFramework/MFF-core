const path = require('path');
// Always App_backend/.env, whatever folder the script is started from.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');
const { refusedName } = require('../src/core/services/reservedNames');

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

        const refused = await refusedName(conn, username);
        if (refused) throw new Error(`${username}: ${refused.message}`);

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

const USAGE = `Usage: node create-admin-user.js [--username NAME] [--first-name NAME] [--last-name NAME] [--email ADDRESS] [--role ROLE]

Creates a user account and gives it a role. Anything not given on the command line is asked for;
the password is always asked for (hidden, typed twice, any non-empty password). Run from any folder.
Roles: ${ROLES.join(', ')}`;

const FLAGS = { '--username': 'username', '--first-name': 'firstName', '--last-name': 'lastName', '--email': 'email', '--role': 'role' };

// -> { username?, firstName?, lastName?, email?, role?, help? }. Throws Error on an unknown or incomplete option.
function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const eq = arg.indexOf('=');
        const name = eq > 0 ? arg.slice(0, eq) : arg;
        if (name === '-h' || name === '--help') { out.help = true; continue; }
        if (!FLAGS[name]) throw new Error(`Unknown option: ${arg}`);
        const value = eq > 0 ? arg.slice(eq + 1) : argv[++i];
        if (value === undefined || (eq < 0 && value.startsWith('--'))) throw new Error(`${name} needs a value`);
        out[FLAGS[name]] = value.trim();
    }
    return out;
}

// Fills in whatever is missing by asking (validated, asked again until it is right); a value given on the
// command line is validated too and refused if wrong. io = { say, ask, askSecret }. Nothing touches the database here.
async function collectDetails(io, given, v) {
    const check = (value, validate, what) => {
        const err = validate(value);
        if (err) throw new Error(`${what}: ${err}`);
        return value;
    };
    const askValid = async (prompt, validate, preset, what) => {
        if (preset !== undefined) return check(preset, validate, what);
        for (;;) {
            const value = (await io.ask(prompt)).trim();
            const err = validate(value);
            if (!err) return value;
            io.say(`  ! ${err}`);
        }
    };
    const name = (x) => v.validateText(x, { max: 60 });
    const username = await askValid('Username: ', v.validateUsername, given.username, 'Username');
    const firstName = await askValid('First name: ', name, given.firstName, 'First name');
    const lastName = await askValid('Last name: ', name, given.lastName, 'Last name');
    const email = await askValid('Email: ', v.validateEmail, given.email, 'Email');

    let role = given.role;
    if (role !== undefined) {
        if (!ROLES.includes(role)) throw new Error(`Role: choose one of ${ROLES.join(', ')}.`);
    } else {
        io.say('\nAvailable roles:');
        ROLES.forEach((r, i) => io.say(`${i + 1}. ${r}`));
        for (;;) {
            const choice = (await io.ask('\nSelect role (1-6) [2 = administrator]: ')).trim();
            role = ROLES[parseInt(choice === '' ? '2' : choice, 10) - 1];
            if (role) break;
            io.say('  ! Choose a number from 1 to 6.');
        }
    }

    io.say(`\nCreating: ${username} (${firstName} ${lastName}), ${email}, role ${role}`);
    let password;
    for (;;) {
        password = await io.askSecret('Password: ');
        const err = v.validateAdminPassword(password);
        if (err) { io.say(`  ! ${err}`); continue; }
        if ((await io.askSecret('Repeat password: ')) !== password) { io.say('  ! The two entries differ - please try again.'); continue; }
        break;
    }
    return { username, firstName, lastName, email, role, password };
}

async function runCli() {
    let given;
    try {
        given = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`${err.message}\n\n${USAGE}`);
        process.exitCode = 64;
        return;
    }
    if (given.help) { console.log(USAGE); return; }

    const { Prompter, EndOfInput } = require('../../scripts/installer/prompt');
    const v = require('../../scripts/installer/validators');
    const io = new Prompter();

    console.log('=========================================');
    console.log('Create User');
    console.log('=========================================\n');

    let details;
    try {
        details = await collectDetails(io, given, v);
    } catch (err) {
        console.error(err instanceof EndOfInput ? `\n${err.message} Nothing was created.` : `\n${err.message}\nNothing was created.`);
        io.close();
        process.exitCode = 1;
        return;
    }

    // Only now, with every answer valid and the password confirmed, is the database touched.
    const pool = mariadb.createPool({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        connectionLimit: 5
    });

    try {
        const created = await insertAdminUser(pool, details);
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
        io.close();
    }
}

module.exports = { insertAdminUser, parseArgs, collectDetails, ROLES };

if (require.main === module) {
    runCli();
}
