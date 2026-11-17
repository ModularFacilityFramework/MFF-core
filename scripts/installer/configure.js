#!/usr/bin/env node
'use strict';
// Command-line front end used by scripts/install.sh (needs only Node 20 built-ins, except
// `admin`, which loads App_backend's own dependencies after `npm ci`).
//
//   configure.js interview   ask the questions, write App_backend/.env and the choices file
//   configure.js admin       create the first administrator account
//   configure.js db-status   print ready | empty | unknown for the configured core database
//   configure.js render-unit | render-apache   print the generated systemd / Apache text
//
// Common options: --root DIR  --env-path FILE  --state-file FILE  --answers FILE
//                 --unattended  --dry-run  --assume-db ready|empty
//                 --scan-root DIR  look for Apache/systemd files under DIR/etc instead of /etc (testing)
//                 --server-names FILE  JSON {databases:[..], users:[..]} used instead of asking MariaDB (testing)

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');

const v = require('./validators');
const { Prompter, EndOfInput, wrap } = require('./prompt');
const { readEnvFile, parseShellState, formatShellState, parseAnswersFile, formatAnswersFile } = require('./envfile');
const { buildQuestions, ADMIN_QUESTIONS } = require('./questions');
const { runQuestions, saveableAnswers, resolveSecrets, buildValues, buildState, summaryLines, BAR } = require('./interview');
const { buildEnvText, maskEnvText, renderUnit, renderApache } = require('./render');
const { collectTakenPorts } = require('./ports');
const { collectServerNames } = require('./dbnames');
const { detectMail } = require('./mailfound');
const { collectSystem } = require('./sysnames');

function parseArgs(argv) {
    const opts = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const t = argv[i];
        if (t.startsWith('--')) {
            const key = t.slice(2);
            if (['unattended', 'dry-run'].includes(key)) opts[key] = true;
            else opts[key] = argv[++i];
        } else opts._.push(t);
    }
    return opts;
}

function timestamp() {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
}

function newPassword() {
    return crypto.randomBytes(24).toString('base64');
}

// ready = core tables already exist in the database; empty = database missing or no tables.
function dbStatus(dbName, { dryRun, assume }) {
    if (assume) return assume;
    if (dryRun) return 'unknown';
    if (v.validateIdentifier(dbName)) return 'unknown';
    const sql = `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='${dbName}' AND table_name='setup_users'`;
    const r = spawnSync('sudo', ['mysql', '-N', '-B', '-e', sql], { encoding: 'utf8' });
    if (r.status !== 0) return 'unknown';
    return r.stdout.trim() === '1' ? 'ready' : 'empty';
}

function loadAnswers(opts) {
    return opts.answers ? parseAnswersFile(opts.answers) : {};
}

const SAVED_HEADER = 'Answers saved by scripts/install.sh - no passwords or keys are ever kept here.\nThe next run offers them as the defaults (dry runs save them too). To start from the\nsuggestions again, delete this file. It can also be given to --answers as it is.';

// Answers saved by an earlier run (dry or real) in this checkout. Ignored once App_backend/.env is
// newer than they are: the settings file was written (or changed by hand) after those answers.
function loadSavedAnswers(savedPath, envFile) {
    try {
        const saved = fs.statSync(savedPath);
        if (fs.existsSync(envFile) && fs.statSync(envFile).mtimeMs > saved.mtimeMs) return { map: {}, used: false };
        return { map: parseAnswersFile(savedPath), used: true };
    } catch (e) {
        return { map: {}, used: false };
    }
}

async function cmdInterview(opts) {
    const root = path.resolve(opts.root);
    const envFile = opts['env-path'] || path.join(root, 'App_backend', '.env');
    const stateFile = opts['state-file'] || path.join(root, 'App_backend', '.install-choices');
    const dryRun = Boolean(opts['dry-run']);
    const unattended = Boolean(opts.unattended);
    const answers = loadAnswers(opts);

    const savedPath = path.join(root, 'App_backend', '.install-answers');
    const savedAnswers = loadSavedAnswers(savedPath, envFile);
    const existing = readEnvFile(envFile);
    const prevPath = path.join(root, 'App_backend', '.install-choices');
    const prev = fs.existsSync(prevPath) ? parseShellState(fs.readFileSync(prevPath, 'utf8')) : {};
    const status = existing.map.DB_NAME ? dbStatus(existing.map.DB_NAME, { dryRun, assume: opts['assume-db'] }) : (opts['assume-db'] || 'empty');
    const ctx = {
        existing: existing.map, prev, hostname: os.hostname(), dbReady: status === 'ready',
        gen: { password: newPassword },
        folder: path.basename(root),
        mail: detectMail({ scanRoot: opts['scan-root'] || '/' }),
        system: collectSystem({ scanRoot: opts['scan-root'] || '/', root }),
        server: collectServerNames({
            dryRun, fixture: opts['server-names'] ? JSON.parse(fs.readFileSync(opts['server-names'], 'utf8')) : null
        }),
        ports: collectTakenPorts({
            scanRoot: opts['scan-root'] || '/', ownPort: existing.map.BACKEND_PORT || ''
        })
    };

    const io = unattended ? null : new Prompter();
    const say = (t = '') => (io ? io.say(t) : undefined);

    try {
        if (!unattended) {
            say('');
            say(BAR);
            say('  MFF-core installer - a few questions about your installation');
            say(BAR);
            say(wrap('Each question says what your answer changes. Press Enter to accept the suggestion shown. Nothing is written until you confirm at the end.', 2));
            if (Object.keys(existing.map).length) {
                say('');
                say(wrap(`An existing settings file was found (${envFile}). Its values are offered as the defaults, your secrets are kept, and a backup copy is made before it is rewritten.`, 2));
            }
        }

        if (!unattended && Object.keys(savedAnswers.map).length) {
            say('');
            say(wrap(`Your answers from the previous run (${savedPath}) are offered as the defaults. Passwords are never saved, so those are asked again.`, 2));
        }
        const questions = buildQuestions();
        // Saved as they are given (dry runs too), so stopping half-way or answering "no" at the end loses nothing.
        const keep = (answered) => {
            try {
                fs.mkdirSync(path.dirname(savedPath), { recursive: true });
                fs.writeFileSync(savedPath, formatAnswersFile(saveableAnswers(questions, answered), SAVED_HEADER), { mode: 0o600 });
            } catch (e) { /* not being able to save must never stop an install */ }
        };
        const a = await runQuestions({ questions, ctx, io, answers, unattended, saved: savedAnswers.map, onAnswer: keep });
        const secrets = resolveSecrets(a, ctx, answers);
        const values = buildValues(a, ctx, secrets);
        const dbPasswordNote = (answers.DB_PASSWORD && 'from the answers file')
            || (ctx.existing.DB_PASSWORD === a.DB_PASSWORD ? 'kept from the existing settings' : 'set by the installer');
        const summary = summaryLines(a, values, { dbPasswordNote });

        if (!unattended) {
            say('');
            say(BAR);
            say('  Summary');
            say(BAR);
            for (const [label, value] of summary) say(wrap(`${label}: ${value}`, 2));
            say('');
            const ok = await io.ask('  Write these settings and continue? [Y/n] > ');
            if (['n', 'no'].includes(ok.trim().toLowerCase())) {
                say('  Nothing was written. Run the installer again when you are ready.');
                return 2;
            }
        } else {
            for (const [label, value] of summary) console.log(`  ${label}: ${value}`);
        }

        const envText = buildEnvText(values, existing.lines, { stamp: new Date().toISOString() });
        if (dryRun) {
            console.log(`\n[dry-run] would write ${envFile} (secrets hidden):\n`);
            console.log(maskEnvText(envText).split('\n').map((l) => `    ${l}`).join('\n'));
        } else {
            fs.mkdirSync(path.dirname(envFile), { recursive: true });
            if (fs.existsSync(envFile)) {
                const backup = `${envFile}.bak-${timestamp()}`;
                fs.copyFileSync(envFile, backup);
                fs.chmodSync(backup, 0o600);
                console.log(`  Backed up the existing settings file to ${backup}`);
            }
            fs.writeFileSync(envFile, envText, { mode: 0o600 });
            fs.chmodSync(envFile, 0o600);
            console.log(`  Wrote ${envFile}`);
        }

        fs.writeFileSync(stateFile, formatShellState(buildState(a)), { mode: 0o600 });

        if (secrets.fresh.includes('DATA_ENCRYPTION_KEY') && !dryRun) {
            if (!unattended) {
                say('');
                say(BAR);
                say('  BACK UP THIS NOW - the data encryption key');
                say(BAR);
                say(wrap('It protects every uploaded file and every two-factor secret. If it is lost those become permanently unreadable, and nobody can recover it for you. Copy it into your password manager or other safe place:', 2));
                say('');
                say(`      ${values.DATA_ENCRYPTION_KEY}`);
                say('');
                say(wrap(`It is also stored in ${envFile} - back up that file too.`, 2));
                for (;;) {
                    const t = await io.ask('  Type "saved" once you have copied it > ');
                    if (t.trim().toLowerCase() === 'saved') break;
                }
            } else {
                console.log(`  A new data encryption key was generated. BACK UP ${envFile} - without that key encrypted files cannot be recovered.`);
            }
        }
        return 0;
    } catch (err) {
        if (err instanceof EndOfInput) {
            console.error(`\n${err.message}`);
            return 1;
        }
        console.error(`\nProblem with an answer:\n  ${err.message}`);
        return 1;
    } finally {
        if (io) io.close();
    }
}

async function cmdAdmin(opts) {
    const root = path.resolve(opts.root);
    const envFile = opts['env-path'] || path.join(root, 'App_backend', '.env');
    const unattended = Boolean(opts.unattended);
    const answers = loadAnswers(opts);
    const env = readEnvFile(envFile).map;
    const requireBackend = createRequire(path.join(root, 'App_backend', 'package.json'));
    const mariadb = requireBackend('mariadb');
    const { insertAdminUser } = requireBackend(path.join(root, 'App_backend', 'install', 'create-admin-user.js'));

    const pool = mariadb.createPool({
        host: env.DB_HOST || '127.0.0.1', user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
        connectionLimit: 2, bigIntAsNumber: true, insertIdAsNumber: true
    });
    const io = unattended ? null : new Prompter();
    try {
        const rows = await pool.query('SELECT COUNT(*) AS n FROM setup_users');
        const userCount = Number(rows[0].n);
        const ctx = { userCount, mailAdmin: env.MAIL_ADMIN_EMAIL };
        if (!unattended) {
            io.say('');
            io.say(BAR);
            io.say('  First administrator account');
            io.say(BAR);
        }
        if (userCount > 0 && unattended && answers.ADD_ADMIN === undefined) {
            console.log('  Accounts already exist; not creating another administrator (set ADD_ADMIN=yes in the answers file to force).');
            return 0;
        }
        const a = await runQuestions({ questions: ADMIN_QUESTIONS, ctx, io, answers, unattended });
        if (a.ADD_ADMIN === 'no') {
            console.log('  Leaving the existing accounts as they are.');
            return 0;
        }
        const created = await insertAdminUser(pool, {
            username: a.ADMIN_USERNAME, firstName: a.ADMIN_FIRST_NAME, lastName: a.ADMIN_LAST_NAME,
            email: a.ADMIN_EMAIL, password: a.ADMIN_PASSWORD, role: a.ADMIN_ROLE
        });
        console.log(`\n  Created ${created.role} account "${created.username}". Sign in with it first - you will be asked to set up two-factor authentication.`);
        return 0;
    } catch (err) {
        if (err instanceof EndOfInput) { console.error(`\n${err.message}`); return 1; }
        console.error(`\nCould not create the administrator: ${err.message}`);
        return 1;
    } finally {
        if (io) io.close();
        await pool.end();
    }
}

function cmdDbStatus(opts) {
    const root = path.resolve(opts.root);
    const env = readEnvFile(opts['env-path'] || path.join(root, 'App_backend', '.env')).map;
    console.log(dbStatus(env.DB_NAME, { dryRun: Boolean(opts['dry-run']), assume: opts['assume-db'] }));
    return 0;
}

function cmdRender(kind, opts) {
    const root = path.resolve(opts.root);
    const state = parseShellState(fs.readFileSync(opts['state-file'], 'utf8'));
    if (kind === 'unit') {
        process.stdout.write(renderUnit({
            unitName: state.SERVICE_NAME, user: opts.user, workDir: path.join(root, 'App_backend'), nodeBin: opts['node-bin']
        }));
    } else {
        process.stdout.write(renderApache({
            mode: state.WEBSERVER, unitName: state.SERVICE_NAME, subpath: state.PUBLIC_URL_PATH, api: state.API_BASE_PATH,
            port: state.BACKEND_PORT, buildDir: path.join(root, 'App_frontend', 'build'), serverName: state.SERVER_NAME
        }));
    }
    return 0;
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    const cmd = opts._[0];
    if (!opts.root) throw new Error('--root is required');
    switch (cmd) {
        case 'interview': return cmdInterview(opts);
        case 'admin': return cmdAdmin(opts);
        case 'db-status': return cmdDbStatus(opts);
        case 'render-unit': return cmdRender('unit', opts);
        case 'render-apache': return cmdRender('apache', opts);
        default: throw new Error(`Unknown command "${cmd}"`);
    }
}

if (require.main === module) {
    main().then((code) => { process.exitCode = code; }).catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
    });
}

module.exports = { dbStatus };
