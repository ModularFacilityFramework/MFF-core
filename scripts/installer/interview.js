'use strict';
// Runs the question list (interactive or from an answers file) and turns the answers into the
// final App_backend/.env values. No file or process side effects: configure.js does the writing.

const crypto = require('crypto');
const v = require('./validators');
const { wrap } = require('./prompt');
const { SMTP_CHOICES } = require('./questions');

const BAR = '='.repeat(72);

function show(io, text) {
    if (io) io.say(text);
}

function describeChoice(q) {
    return q.choices.map((c, i) => `      ${i + 1}) ${c.label}`).join('\n');
}

function normalizeYesNo(raw) {
    const b = v.parseYesNo(raw);
    return b === null ? null : (b ? 'yes' : 'no');
}

function pickChoice(q, raw) {
    const s = String(raw).trim();
    if (/^\d+$/.test(s) && q.choices[Number(s) - 1]) return q.choices[Number(s) - 1].value;
    const hit = q.choices.find((c) => c.value === s);
    return hit ? hit.value : null;
}

// Resolves one question's value. Returns the normalised string.
async function resolveQuestion(q, a, ctx, io, answers, unattended) {
    const def = q.default ? q.default(a, ctx) : undefined;
    const given = answers[q.id];
    const label = q.title;
    const fail = (msg) => { throw new Error(`${label}\n    -> ${msg}`); };

    // ---- unattended: take the answers-file value, else the default / existing / generated one.
    if (unattended) {
        let raw = given !== undefined ? given : def;
        if (q.kind === 'secretgen') raw = given !== undefined ? given : (q.existingValue(a, ctx) || ctx.gen.password());
        if (q.kind === 'secret') raw = given !== undefined ? given : (q.existingValue ? q.existingValue(a, ctx) : '') || '';
        if (q.kind === 'confirmedsecret') raw = given;
        if (raw === undefined || raw === null) raw = '';
        return finish(q, raw, a, ctx, fail, true);
    }

    // ---- interactive
    io.say('');
    io.say(`  ? ${q.title}`);
    if (q.explain) io.say(wrap(q.explain, 4));
    if (q.example) io.say(`    Example: ${q.example}`);
    if (q.kind === 'choice') io.say(describeChoice(q));

    for (;;) {
        let raw;
        if (q.kind === 'yesno') {
            const d = def === 'no' ? 'y/N' : 'Y/n';
            raw = await io.ask(`    [${d}] > `);
            if (raw.trim() === '') raw = def === 'no' ? 'no' : 'yes';
        } else if (q.kind === 'choice') {
            const di = Math.max(0, q.choices.findIndex((c) => c.value === def)) + 1;
            raw = await io.ask(`    Number [${di}] > `);
            if (raw.trim() === '') raw = String(di);
        } else if (q.kind === 'secretgen') {
            const have = q.existingValue(a, ctx);
            raw = await io.askSecret(`    Password (hidden; Enter = ${have ? 'keep the existing one' : 'generate one'}) > `);
            if (raw === '') raw = have || ctx.gen.password();
        } else if (q.kind === 'secret') {
            const have = q.existingValue ? q.existingValue(a, ctx) : '';
            raw = await io.askSecret(`    Value (hidden; Enter = ${have ? 'keep the existing one' : q.optional ? 'skip' : 'required'}) > `);
            if (raw === '') raw = have || '';
        } else if (q.kind === 'confirmedsecret') {
            raw = await io.askSecret('    Password (hidden) > ');
            const err = q.validate(raw);
            if (err) { io.say(`    ! ${err}`); continue; }
            const again = await io.askSecret('    Type it again (hidden) > ');
            if (again !== raw) { io.say('    ! The two entries differ - please try again.'); continue; }
        } else {
            const shown = def !== undefined && def !== '' ? def : '';
            const hint = shown ? `Enter = ${shown}` : q.optional ? 'Enter = leave empty' : 'required';
            raw = await io.ask(`    ${hint} > `);
            if (raw.trim() === '') raw = def === undefined ? '' : def;
            else if (q.optional && raw.trim() === '-') raw = '';
        }
        try {
            return finish(q, raw, a, ctx, (msg) => { throw new Error(msg); }, false);
        } catch (e) {
            io.say(`    ! ${e.message}`);
        }
    }
}

// Normalise + validate a raw value for question q. Throws Error(message) on a bad value.
function finish(q, raw, a, ctx, fail, unattended) {
    let value = typeof raw === 'string' ? raw : String(raw);
    if (q.kind === 'yesno') {
        value = normalizeYesNo(value);
        if (value === null) fail('Answer yes or no.');
        return value;
    }
    if (q.kind === 'choice') {
        const hit = pickChoice(q, value);
        if (!hit) fail(`Choose one of: ${q.choices.map((c) => c.value).join(', ')}${unattended ? '' : ' (or its number)'}.`);
        return hit;
    }
    if (q.kind === 'text') value = value.trim();
    // A kept existing secret already works - never reject it for failing today's stricter rules.
    if (value !== '' && q.existingValue && value === q.existingValue(a, ctx)) return value;
    if (value === '' && q.optional) return '';
    if (value === '' && q.kind !== 'secret' && q.kind !== 'secretgen') {
        if (q.validate) { const err = q.validate(value, a); if (err) fail(err); }
        return value;
    }
    if (value === '' && q.kind === 'secret' && !q.optional) fail('This cannot be empty.');
    if (q.validate) {
        const err = q.validate(value, a);
        if (err) fail(err);
    }
    return q.normalize ? q.normalize(value) : value;
}

async function runQuestions({ questions, ctx, io, answers = {}, unattended }) {
    const a = {};
    let section = null;
    for (const q of questions) {
        if (q.when && !q.when(a, ctx)) continue;

        if (q.advanced && a.ADVANCED !== 'yes') {
            // Not reviewed: silently take the existing or default value.
            const d = q.default(a, ctx);
            a[q.id] = q.kind === 'yesno' ? normalizeYesNo(d) : String(d);
            continue;
        }

        if (!unattended && q.section && q.section !== section) {
            section = q.section;
            io.say('');
            io.say(`-- ${section} ${'-'.repeat(Math.max(2, 68 - section.length))}`);
        }

        const locked = q.lock ? q.lock(a, ctx) : null;
        if (locked) {
            a[q.id] = locked.value;
            if (!unattended) {
                io.say('');
                io.say(`  ${q.title}`);
                io.say(wrap(`Kept as "${locked.value}": ${locked.reason}.`, 4));
            }
            continue;
        }
        a[q.id] = await resolveQuestion(q, a, ctx, io, answers, unattended);
    }
    return a;
}

function resolveSecrets(a, ctx, answers) {
    const out = { fresh: [] };
    const pick = (key, make, check) => {
        const fromAnswers = answers[key];
        if (fromAnswers) {
            const err = check(fromAnswers);
            if (err) throw new Error(`${key} in the answers file: ${err}`);
            return fromAnswers;
        }
        const have = ctx.existing[key];
        if (have) {
            const err = check(have);
            if (!err) return have;
            if (ctx.dbReady) throw new Error(`The existing ${key} in App_backend/.env is not valid (${err}). Fix it by hand - replacing it could make existing data unreadable.`);
        }
        out.fresh.push(key);
        return make();
    };
    const jwtCheck = (x) => (x.length >= 32 ? null : 'It must be at least 32 characters.');
    out.JWT_ACCESS_SECRET = pick('JWT_ACCESS_SECRET', () => crypto.randomBytes(48).toString('base64'), jwtCheck);
    out.JWT_REFRESH_SECRET = pick('JWT_REFRESH_SECRET', () => crypto.randomBytes(48).toString('base64'), jwtCheck);
    if (out.JWT_ACCESS_SECRET === out.JWT_REFRESH_SECRET) throw new Error('The two sign-in secrets must be different.');
    out.DATA_ENCRYPTION_KEY = pick('DATA_ENCRYPTION_KEY', () => crypto.randomBytes(32).toString('base64'), v.validate32ByteKey);
    return out;
}

function buildValues(a, ctx, secrets) {
    const e = ctx.existing;
    const keep = (k) => e[k] || '';
    const modules = a.MODULES_WANTED === 'yes';
    const email = a.EMAIL_ENABLED === 'yes';
    const conn = SMTP_CHOICES.find((c) => c.value === a.SMTP_CONNECTION) || SMTP_CHOICES[0];
    const origins = [a.PUBLIC_ORIGIN, ...v.normalizeOriginList(a.EXTRA_ORIGINS)];
    const cors = origins.filter((o, i) => origins.indexOf(o) === i).join(',');
    const adv = (k, d) => a[k] !== undefined ? a[k] : d;

    return {
        DB_HOST: '127.0.0.1',
        DB_USER: a.DB_USER,
        DB_PASSWORD: a.DB_PASSWORD,
        DB_NAME: a.DB_NAME,
        DB_CONNECTION_LIMIT: adv('DB_CONNECTION_LIMIT', '5'),

        DB_PROVISION_USER: modules ? a.DB_PROVISION_USER : keep('DB_PROVISION_USER'),
        DB_PROVISION_PASSWORD: modules ? a.DB_PROVISION_PASSWORD : keep('DB_PROVISION_PASSWORD'),
        GITHUB_TOKEN: modules ? a.GITHUB_TOKEN : keep('GITHUB_TOKEN'),

        SMTP_HOST: email ? a.SMTP_HOST : '',
        SMTP_PORT: email ? a.SMTP_PORT : '587',
        SMTP_SECURE: email ? conn.secure : 'false',
        SMTP_AUTH: email && a.SMTP_AUTH === 'yes' ? 'true' : 'false',
        SMTP_USER: email && a.SMTP_AUTH === 'yes' ? a.SMTP_USER : '',
        SMTP_PASS: email && a.SMTP_AUTH === 'yes' ? a.SMTP_PASS : '',
        SMTP_REJECT_UNAUTHORIZED: email && a.SMTP_REJECT_UNAUTHORIZED === 'no' ? 'false' : 'true',
        FROM_EMAIL: email ? a.FROM_EMAIL : '',
        SYSTEM_EMAIL: email ? a.SYSTEM_EMAIL : '',
        MAIL_ADMIN_EMAIL: email ? a.MAIL_ADMIN_EMAIL : '',

        APP_NAME: a.APP_NAME,
        APP_BANNER_TITLE: a.APP_BANNER_TITLE,
        FACILITY_NAME: a.FACILITY_NAME,
        PUBLIC_URL_PATH: a.PUBLIC_URL_PATH,

        NODE_ENV: 'production',
        BACKEND_PORT: a.BACKEND_PORT,
        API_BASE_PATH: a.API_BASE_PATH,
        FRONTEND_URL: a.PUBLIC_ORIGIN + (a.PUBLIC_URL_PATH === '/' ? '' : a.PUBLIC_URL_PATH),
        CORS_ORIGINS: cors,
        LOG_LEVEL: adv('LOG_LEVEL', 'info'),
        ENABLE_METRICS: adv('ENABLE_METRICS', 'no') === 'yes' ? 'true' : 'false',
        UPLOAD_DIR_NAME: adv('UPLOAD_DIR_NAME', 'uploads'),
        PUBLIC_UPLOAD_DIR_NAME: adv('PUBLIC_UPLOAD_DIR_NAME', 'public-uploads'),
        WORKSPACE_BASE_DIR: modules ? (a.WORKSPACE_BASE_DIR || '') : keep('WORKSPACE_BASE_DIR'),

        DATA_ENCRYPTION_KEY: secrets.DATA_ENCRYPTION_KEY,
        JWT_ACCESS_SECRET: secrets.JWT_ACCESS_SECRET,
        JWT_REFRESH_SECRET: secrets.JWT_REFRESH_SECRET,
        JWT_ACCESS_EXPIRES_IN: adv('JWT_ACCESS_EXPIRES_IN', '15m'),
        JWT_REFRESH_EXPIRES_IN: adv('JWT_REFRESH_EXPIRES_IN', '7d'),
        SUPERUSER_ROLE: a.SUPERUSER_ENABLED === 'yes' ? a.SUPERUSER_ROLE : '',

        DEPLOYMENT_MODE: a.DEPLOYMENT_MODE,
        SYSTEMD_SERVICE_NAME: `${a.SERVICE_NAME}.service`
    };
}

// Installer-only choices (not part of .env) that the shell script and the next run need.
function buildState(a) {
    return {
        MODULES_WANTED: a.MODULES_WANTED,
        EMAIL_ENABLED: a.EMAIL_ENABLED,
        PUBLIC_ORIGIN: a.PUBLIC_ORIGIN,
        PUBLIC_URL_PATH: a.PUBLIC_URL_PATH,
        API_BASE_PATH: a.API_BASE_PATH,
        BACKEND_PORT: a.BACKEND_PORT,
        DB_NAME: a.DB_NAME,
        DEPLOYMENT_MODE: a.DEPLOYMENT_MODE,
        WEBSERVER: a.WEBSERVER,
        SERVER_NAME: a.SERVER_NAME || '',
        SERVICE_NAME: a.SERVICE_NAME
    };
}

// What the person sees before anything is written: plain labels, never variable names.
function summaryLines(a, values, secrets) {
    const L = [];
    const modules = a.MODULES_WANTED === 'yes';
    L.push(['Address people use', values.FRONTEND_URL || a.PUBLIC_ORIGIN]);
    L.push(['Other allowed addresses', v.normalizeOriginList(a.EXTRA_ORIGINS).join(', ') || '(none)']);
    L.push(['Website served at', a.PUBLIC_URL_PATH === '/' ? 'the root of the address' : `the sub-folder ${a.PUBLIC_URL_PATH}`]);
    L.push(['Backend requests forwarded from', a.API_BASE_PATH]);
    L.push(['Backend private port', a.BACKEND_PORT]);
    L.push(['Application name / banner', `${a.APP_NAME} / ${a.APP_BANNER_TITLE}`]);
    L.push(['Facility', a.FACILITY_NAME]);
    L.push(['Kind of installation', a.DEPLOYMENT_MODE === 'standard' ? 'Normal (PERMANENT choice)' : 'Temporary test, generated accounts (PERMANENT choice)']);
    L.push(['Main database', `${a.DB_NAME} (user ${a.DB_USER}, password ${secrets.dbPasswordNote})`]);
    L.push(['Email', a.EMAIL_ENABLED === 'yes' ? `via ${a.SMTP_HOST}:${values.SMTP_PORT}, from ${a.FROM_EMAIL}` : 'not set up']);
    L.push(['Break-glass superuser role', values.SUPERUSER_ROLE || 'none (recommended)']);
    L.push(['Add-on modules', modules ? `yes (account ${a.DB_PROVISION_USER}; GitHub token ${a.GITHUB_TOKEN ? 'provided' : 'not provided'}; shared folder ${a.WORKSPACE_BASE_DIR || 'none'})` : 'not set up']);
    L.push(['Web server', { 'apache-rules': 'Apache - rules added to every site', 'apache-site': `Apache - new site for ${a.SERVER_NAME}`, none: 'left to you' }[a.WEBSERVER]]);
    L.push(['Background service', `${a.SERVICE_NAME}.service`]);
    L.push(['Fixed by the installer', 'database on this machine (127.0.0.1); production mode; random sign-in and encryption keys']);
    return L;
}

module.exports = { runQuestions, resolveSecrets, buildValues, buildState, summaryLines, BAR, show };
