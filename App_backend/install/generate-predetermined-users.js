require('dotenv').config({ path: '../.env' });
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const QRCode = require('qrcode');
const {
    generatePredeterminedUsers: createPredeterminedUsers,
    getLoginUrl,
    buildAutoLoginUrl,
    DEFAULT_ROLE
} = require('../src/core/services/predeterminedUsers');

const OUTPUT_DIR = path.join(__dirname, 'predetermined-users-output');

/**
 * CLI wrapper around services/predeterminedUsers.js's account creation (same
 * safety checks: refuses without a 'predetermined' database or without
 * FRONTEND_URL set) - this layer only adds writing a QR PNG + a CSV row per
 * account to disk, for an admin to copy off the server and hand to testers. See
 * also predeterminedTestersRoutes.js, which uses the same shared function to
 * stream back a single .xlsx from the admin UI instead of writing files here.
 * Safe to re-run: numbering continues from the highest existing tester###
 * username, so a later batch never collides with or overwrites an earlier one.
 */
async function generatePredeterminedUsers(pool, { count, role = DEFAULT_ROLE, outputDir = OUTPUT_DIR } = {}) {
    const { created, failed, loginUrl } = await createPredeterminedUsers(pool, { count, role });

    fs.mkdirSync(outputDir, { recursive: true });
    const csvPath = path.join(outputDir, 'credentials.csv');
    if (!fs.existsSync(csvPath)) {
        fs.writeFileSync(csvPath, 'username,password,role\n');
    }

    for (const { username, password, role: createdRole } of created) {
        // QR payload is the bare URL and nothing else - a phone's built-in scanner only
        // offers to open a QR as a link when the whole payload is a valid URL; appending
        // extra text makes most scanners show it as plain text instead of a tappable
        // link. credentials.csv below already has username/password for anyone who needs
        // to type them in by hand.
        const autoLoginUrl = buildAutoLoginUrl(loginUrl, username, password);
        await QRCode.toFile(
            path.join(outputDir, `${username}.png`),
            autoLoginUrl,
            { width: 300, margin: 2 }
        );
        fs.appendFileSync(csvPath, `${username},${password},${createdRole}\n`);
    }

    return { created, failed, outputDir };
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
