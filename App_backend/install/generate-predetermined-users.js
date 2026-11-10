require('dotenv').config({ path: '../.env' });
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');
const QRCode = require('qrcode');

// Same as create-admin-user.js's own hardcoded value - deliberately not
// require()-ing config/app.js here, same reason create-admin-user.js avoids
// it: that module throws at require-time if JWT secrets aren't set, which
// this standalone install-time script has no need to depend on.
const SALT_ROUNDS = 10;

const DEFAULT_ROLE = 'facility_user';
const OUTPUT_DIR = path.join(__dirname, 'predetermined-users-output');

// Same FRONTEND_URL config.frontendUrl (utils/emailLinks.js) already builds every
// other login link in the app from - read directly from process.env rather than
// require()-ing config/app.js, for the same reason noted above (SALT_ROUNDS).
function getLoginUrl() {
    const base = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');
    return base ? `${base}/login` : '';
}

// Excludes 0/O, 1/l/I - the classic hand-transcription-ambiguous set - since a
// password here might occasionally need to be typed by hand if a QR scan fails.
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const PASSWORD_LENGTH = 12;

function generatePassword() {
    let pw = '';
    // crypto.randomInt, not randomBytes()%alphabet.length - avoids the modulo
    // bias a non-power-of-two alphabet length would otherwise introduce.
    for (let i = 0; i < PASSWORD_LENGTH; i++) {
        pw += PASSWORD_ALPHABET[crypto.randomInt(0, PASSWORD_ALPHABET.length)];
    }
    return pw;
}

/**
 * Bulk-creates `count` predetermined test accounts (tester001, tester002, ...),
 * each its own random password, plus a QR code and CSV row per account. Refuses
 * to run against anything but a database whose core_deployment_mode row is
 * 'predetermined' - see docs/MFF-Core_predetermined-mode.md. Safe to re-run:
 * numbering continues from the highest existing tester### username rather than
 * starting over, so a later batch never collides with or overwrites an earlier one.
 */
async function generatePredeterminedUsers(pool, { count, role = DEFAULT_ROLE, outputDir = OUTPUT_DIR } = {}) {
    if (!Number.isInteger(count) || count < 1) {
        throw new Error('count must be a positive integer');
    }

    const loginUrl = getLoginUrl();
    if (!loginUrl) {
        throw new Error(
            'Refusing to run: FRONTEND_URL is not set in .env. The whole point of this run is a ' +
            'scannable QR code that gets a tester to the login page, not just credentials to type ' +
            'somewhere else - set FRONTEND_URL first (same variable every other link in the app ' +
            'already uses), then re-run. See docs/MFF-Core_predetermined-mode.md.'
        );
    }

    const conn = await pool.getConnection();
    try {
        const modeRows = await conn.query('SELECT mode FROM core_deployment_mode WHERE id = 1');
        const mode = modeRows[0]?.mode;
        if (mode !== 'predetermined') {
            throw new Error(
                `Refusing to run: this database's deployment mode is '${mode || 'unset'}', not 'predetermined'. ` +
                `This script bulk-creates test accounts and must never be run against a standard/production database. ` +
                `See docs/MFF-Core_predetermined-mode.md.`
            );
        }

        const roleRows = await conn.query('SELECT id FROM setup_roles WHERE role = ?', [role]);
        if (!roleRows.length) {
            throw new Error(`Role '${role}' does not exist in the setup_roles table — was schema.sql imported?`);
        }

        const existing = await conn.query("SELECT username FROM setup_users WHERE username REGEXP '^tester[0-9]+$'");
        const highest = existing.reduce((max, row) => {
            const n = parseInt(row.username.slice('tester'.length), 10);
            return Number.isFinite(n) && n > max ? n : max;
        }, 0);
        const startNumber = highest + 1;
        const endNumber = highest + count;
        const padWidth = Math.max(3, String(endNumber).length);

        fs.mkdirSync(outputDir, { recursive: true });
        const csvPath = path.join(outputDir, 'credentials.csv');
        if (!fs.existsSync(csvPath)) {
            fs.writeFileSync(csvPath, 'username,password,role\n');
        }

        const created = [];
        const failed = [];
        for (let n = startNumber; n <= endNumber; n++) {
            const username = `tester${String(n).padStart(padWidth, '0')}`;
            const password = generatePassword();
            try {
                const hash = await bcrypt.hash(password, SALT_ROUNDS);
                const result = await conn.query(
                    `INSERT INTO setup_users (username, first_name, last_name, email, password_hash, status, created_at)
                     VALUES (?, 'Test', 'User', ?, ?, 'active', NOW())`,
                    [username, `${username}@predetermined.local`, hash]
                );
                const userId = Number(result.insertId);
                await conn.query(
                    'INSERT INTO setup_user_roles (user_id, role_id, assigned_at) VALUES (?, ?, NOW())',
                    [userId, roleRows[0].id]
                );

                // Login link first line, plain text, same as username/password below it -
                // a generic QR reader shows/copies it, and most camera apps also offer to
                // open it directly since it's a bare URL on its own line. loginUrl is
                // guaranteed set here - the function already refused to run without it.
                await QRCode.toFile(
                    path.join(outputDir, `${username}.png`),
                    `Login: ${loginUrl}\nUsername: ${username}\nPassword: ${password}`,
                    { width: 300, margin: 2 }
                );
                fs.appendFileSync(csvPath, `${username},${password},${role}\n`);

                created.push({ username, password, role });
            } catch (err) {
                failed.push({ username, error: err.message });
            }
        }

        return { created, failed, outputDir };
    } finally {
        conn.release();
    }
}

function parseArgs(argv) {
    const args = { role: DEFAULT_ROLE };
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === '--count') args.count = parseInt(argv[++i], 10);
        else if (argv[i] === '--role') args.role = argv[++i];
    }
    return args;
}

async function runCli() {
    const { count, role } = parseArgs(process.argv.slice(2));
    if (!Number.isInteger(count) || count < 1) {
        console.error('Usage: node generate-predetermined-users.js --count <n> [--role <role>]');
        process.exitCode = 1;
        return;
    }

    console.log('=========================================');
    console.log('Generate Predetermined Test Users');
    console.log('=========================================');
    console.log(`Count: ${count}`);
    console.log(`Role: ${role}`);
    console.log(`Login link (in every QR code): ${getLoginUrl() || '(FRONTEND_URL not set - this run will fail)'}`);
    console.log('=========================================\n');

    const pool = mariadb.createPool({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        connectionLimit: 5
    });

    try {
        const { created, failed, outputDir } = await generatePredeterminedUsers(pool, { count, role });
        console.log(`Created ${created.length} account(s), ${failed.length} failed.`);
        if (failed.length) {
            failed.forEach((f) => console.error(`  FAILED ${f.username}: ${f.error}`));
        }
        console.log(`\nQR codes and credentials.csv written to: ${outputDir}`);
        console.log('This directory contains real plaintext passwords - distribute the QR codes/CSV,');
        console.log('then delete it from the server. It is already gitignored.');
        if (failed.length) process.exitCode = 1;
    } catch (err) {
        console.error('Error:', err.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

module.exports = { generatePredeterminedUsers };

if (require.main === module) {
    runCli();
}
