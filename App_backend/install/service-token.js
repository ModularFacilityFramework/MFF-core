// Service tokens, from the server's command line: issue, list, revoke (src/core/services/serviceTokens.js).
// A new token is written only to a new file that its owner alone can read - never to the screen, so it cannot end up
// in a pasted terminal output, a log or the shell history.
const fs = require('fs');
const path = require('path');
// Always App_backend/.env, whatever folder the script is started from.
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mariadb = require('mariadb');
const {
    ensureServiceTokenSchema, issueToken, listTokens, revokeToken, normalizeServiceRoutes, normalizeAllowedFrom, DEFAULT_DAYS, NAME
} = require('../src/core/services/serviceTokens');
const { formatDateTime } = require('../src/core/utils/dates');

const USAGE = `Usage (from the repository root):
  node App_backend/install/service-token.js issue --service NAME --module ID --out FILE [--days ${DEFAULT_DAYS}] [--from local]
  node App_backend/install/service-token.js list
  node App_backend/install/service-token.js revoke --id NUMBER

A token lets one program (--service) call one module's (--module) service routes, and nothing else.
--out    a file that does not exist yet; it is created readable by its owner only. The token is never printed.
--days   days until it expires; 0 = never. Default ${DEFAULT_DAYS}.
--from   where it may be used from: "local" (default: from this server, straight to the backend port, not through the
         web server), IP addresses separated by commas, or "any".
To replace a token without a break: issue a new one, give it to the program, then revoke the old one.`;

const OPTIONS = { issue: ['service', 'module', 'out', 'days', 'from'], list: [], revoke: ['id'] };

// -> { command, ...options }. Throws on anything unknown, incomplete or given twice.
function parseArgs(argv) {
    if (argv.includes('-h') || argv.includes('--help') || !argv.length) return { command: 'help' };
    const [command, ...rest] = argv;
    if (!OPTIONS[command]) throw new Error(`Unknown command: ${command}`);
    const out = { command };
    for (let i = 0; i < rest.length; i++) {
        const eq = rest[i].indexOf('=');
        const flag = eq > 0 ? rest[i].slice(0, eq) : rest[i];
        const name = flag.startsWith('--') ? flag.slice(2) : '';
        if (!OPTIONS[command].includes(name)) throw new Error(`Unknown option for ${command}: ${flag}`);
        const value = eq > 0 ? rest[i].slice(eq + 1) : rest[++i];
        if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} needs a value`);
        if (out[name] !== undefined) throw new Error(`${flag} is given twice`);
        out[name] = value;
    }
    const required = { issue: ['service', 'module', 'out'], list: [], revoke: ['id'] }[command];
    for (const name of required) if (out[name] === undefined) throw new Error(`${command} needs --${name}`);
    return out;
}

const wholeNumber = (text, flag) => {
    if (!/^\d+$/.test(text)) throw new Error(`${flag} must be a whole number`);
    return Number(text);
};

// What the installed module says about this service, for the hints after issuing. Never fails.
function describeRoutes(repoRoot, moduleId, service) {
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'App_frontend', 'src', 'core', moduleId, 'module.manifest.json'), 'utf8'));
        const routes = normalizeServiceRoutes(manifest.serviceRoutes, moduleId).filter((r) => r.service === service);
        return { installed: true, mountPath: manifest.mountPath, routes };
    } catch (_) {
        return { installed: false, routes: [] };
    }
}

async function issue(args, { run, log, repoRoot, env }) {
    if (!NAME.test(args.service) || !NAME.test(args.module)) throw new Error('--service and --module are lower-case names');
    const days = args.days === undefined ? DEFAULT_DAYS : wholeNumber(args.days, '--days');
    const allowedFrom = normalizeAllowedFrom(args.from);
    const file = path.resolve(args.out);
    // Created first, and only if nothing is there ('wx' also refuses a link): a token is never issued that cannot be saved.
    let fd;
    try {
        fd = fs.openSync(file, 'wx', 0o600);
    } catch (err) {
        throw new Error(err.code === 'EEXIST' ? `${file} already exists - give a new file name` : `Cannot create ${file}: ${err.message}`);
    }
    let created;
    try {
        await ensureServiceTokenSchema(run);
        created = await issueToken(run, { service: args.service, moduleId: args.module, days, allowedFrom });
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, `${created.token}\n`);
    } catch (err) {
        fs.closeSync(fd);
        fs.unlinkSync(file);
        if (created) await revokeToken(run, created.id).catch(() => {});
        throw err;
    }
    fs.closeSync(fd);

    log(`Token ${created.id} issued: service "${args.service}" -> module "${args.module}".`);
    log(`Usable from: ${created.allowedFrom}. ${days ? `Expires in ${days} days.` : 'Never expires.'}`);
    log(`Saved to ${file} (readable by its owner only). Move it to the program that uses it and delete this copy.`);
    if (created.allowedFrom !== 'local') log('Not limited to this server: the program must use HTTPS, or the token can be read on the network.');
    const found = describeRoutes(repoRoot, args.module, args.service);
    if (!found.installed) log(`Note: module "${args.module}" is not installed here. The token works once it is, with "serviceRoutes" for "${args.service}".`);
    else if (!found.routes.length) log(`Note: the installed "${args.module}" module declares no "serviceRoutes" for "${args.service}" yet. The token works once it does.`);
    else {
        const base = `/${String(env.API_BASE_PATH || '/api').replace(/^\/+|\/+$/g, '')}`;
        const port = env.BACKEND_PORT || env.PORT || '3000';
        for (const r of found.routes) log(`Address from this server: http://127.0.0.1:${port}${base}${found.mountPath}${r.path}/...`);
    }
}

function formatList(rows) {
    if (!rows.length) return 'No service tokens have been issued.';
    const status = (r) => (r.revoked_at ? 'revoked' : r.expired ? 'expired' : 'active');
    const table = [['ID', 'SERVICE', 'MODULE', 'STATUS', 'FROM', 'CREATED (UTC)', 'EXPIRES (UTC)', 'LAST USED (UTC)'],
        ...rows.map((r) => [String(r.id), r.service, r.module_id, status(r), r.allowed_from, formatDateTime(r.created_at), formatDateTime(r.expires_at, 'never'), formatDateTime(r.last_used_at, 'never')])];
    const widths = table[0].map((_, i) => Math.max(...table.map((row) => String(row[i]).length)));
    return table.map((row) => row.map((cell, i) => String(cell).padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}

async function execute(args, deps) {
    const { run, log } = deps;
    if (args.command === 'issue') return issue(args, deps);
    await ensureServiceTokenSchema(run);
    if (args.command === 'list') return log(formatList(await listTokens(run)));
    const id = wholeNumber(args.id, '--id');
    if (!(await revokeToken(run, id))) throw new Error(`No active token with id ${id} (see "list")`);
    return log(`Token ${id} revoked. It is refused from the next request.`);
}

async function runCli() {
    let args;
    try {
        args = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(`${err.message}\n\n${USAGE}`);
        process.exitCode = 64;
        return;
    }
    if (args.command === 'help') { console.log(USAGE); return; }
    const pool = mariadb.createPool({
        host: process.env.DB_HOST,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        connectionLimit: 2,
        insertIdAsNumber: true,
        bigIntAsNumber: true
    });
    try {
        await execute(args, {
            run: (sql, params) => pool.query(sql, params),
            log: (line) => console.log(line),
            repoRoot: path.join(__dirname, '..', '..'),
            env: process.env
        });
    } catch (err) {
        console.error(`Error: ${err.message}`);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
}

module.exports = { parseArgs, execute, formatList, USAGE };

if (require.main === module) {
    runCli();
}
