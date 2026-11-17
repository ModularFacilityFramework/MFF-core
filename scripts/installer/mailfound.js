'use strict';
// Finds email (SMTP) settings that already exist on this server, to offer as the suggested
// answers to the email questions:
//   - other MFF-core deployments (found the same way as for ports): the mail keys of their
//     App_backend/.env, and nothing else from that file;
//   - this machine's own mail setup: the relayhost in Postfix's main.cf.
// An SMTP password found in another deployment is kept only in memory, in `secret`, so the
// installer can offer to reuse it. It is never part of anything that is printed or logged.

const fs = require('fs');
const path = require('path');
const { parseEnvText } = require('./envfile');
const { findOtherDeployments, etcPath, readTextNoting } = require('./ports');
const v = require('./validators');

const MAIL_KEYS = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_AUTH', 'SMTP_USER',
    'FROM_EMAIL', 'SYSTEM_EMAIL', 'MAIL_ADMIN_EMAIL', 'SMTP_REJECT_UNAUTHORIZED'];
const PLACEHOLDERS = new Set(['smtp.example.com', 'your_smtp_user', 'your_smtp_password', 'noreply@your-domain.com', 'admin@example.com']);

function readText(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

// "[smtp.example.org]:587" / "smtp.example.org:25" / "smtp.example.org" -> { host, port }
function parsePostfixRelay(text) {
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = /^\s*relayhost\s*=\s*(\S.*?)\s*$/.exec(line);
        if (!m) continue;
        const relay = /^\[?([^\]:\s]+)\]?(?::(\d+))?$/.exec(m[1]);
        if (!relay || v.validateHostname(relay[1])) return null;
        return { host: relay[1], port: relay[2] || '25' };
    }
    return null;
}

function realValue(x) {
    return x !== undefined && x !== '' && !PLACEHOLDERS.has(x);
}

function connectionFor({ SMTP_SECURE, SMTP_PORT }) {
    if (SMTP_SECURE === 'true') return 'ssl';
    return SMTP_PORT === '25' ? 'plain' : 'starttls';
}

// -> { candidates: [{ id, kind, label, values, secret }], notes: [string] } most trusted first.
// notes say what could not be looked at (an unreadable .env), so a miss is never silent.
// values: only real (non-placeholder) mail settings; secret: { SMTP_PASS } when one was found.
function collectMailSettings({ scanRoot = '/', ownDir = '' } = {}) {
    const groups = new Map();
    const notes = [];
    for (const dep of findOtherDeployments({ scanRoot, ownDir })) {
        const env = parseEnvText(readTextNoting(path.join(dep.workDir, '.env'), notes, `The email settings of ${dep.unit}`)).map;
        if (!realValue(env.SMTP_HOST)) continue;
        const values = {};
        for (const k of MAIL_KEYS) if (realValue(env[k])) values[k] = env[k];
        const pass = realValue(env.SMTP_PASS) ? env.SMTP_PASS : '';
        const key = JSON.stringify([values, pass ? 1 : 0]);
        if (!groups.has(key)) groups.set(key, { values, pass, deps: [] });
        groups.get(key).deps.push(dep);
    }
    const candidates = [...groups.values()].map((g) => ({
        kind: 'mff',
        label: `the email settings of ${g.deps.length > 1 ? 'other MFF-core deployments' : 'another MFF-core deployment'} (${g.deps.map((d) => `${d.unit} in ${path.dirname(d.workDir)}`).join('; ')})`,
        short: g.deps.map((d) => d.unit).join(', '),
        values: g.values,
        secret: g.pass ? { SMTP_PASS: g.pass } : {}
    }));

    const postfix = parsePostfixRelay(readText(etcPath(scanRoot, 'etc/postfix/main.cf')));
    if (postfix) {
        candidates.push({
            kind: 'postfix',
            label: "the mail relay this machine's Postfix is set to use (relayhost in /etc/postfix/main.cf)",
            short: 'Postfix on this machine',
            values: { SMTP_HOST: postfix.host, SMTP_PORT: postfix.port, SMTP_SECURE: postfix.port === '465' ? 'true' : 'false' },
            secret: {}
        });
    }
    candidates.forEach((c, i) => { c.id = `cand${i + 1}`; });
    return { candidates, notes };
}

// The candidate whose values are suggested: none when this install already has its own mail
// settings; the one picked in the "which setup" question when several were found; else the only one.
function chosenMail(a, ctx) {
    if (ctx.existing && realValue(ctx.existing.SMTP_HOST)) return null;
    const list = (ctx.mail && ctx.mail.candidates) || [];
    if (!list.length) return null;
    if (list.length > 1) return list.find((c) => c.id === a.MAIL_SOURCE) || null;
    return list[0];
}

// Value suggested for a key from the chosen candidate (undefined when there is none).
function suggested(a, ctx, key) {
    const c = chosenMail(a, ctx);
    if (!c) return undefined;
    if (key === 'SMTP_CONNECTION') return c.values.SMTP_HOST ? connectionFor(c.values) : undefined;
    if (key === 'SMTP_AUTH') return c.values.SMTP_AUTH === 'false' ? 'no' : c.values.SMTP_USER ? 'yes' : undefined;
    return c.values[key];
}

// One sentence telling where the suggestion for `key` came from ('' when it did not come from a found setup).
function sourceNote(a, ctx, key) {
    const c = chosenMail(a, ctx);
    if (!c || suggested(a, ctx, key) === undefined) return '';
    return `Suggested from ${c.label}.`;
}

// Same account on the same server as the chosen candidate, and it has a password to reuse.
function reusablePassword(a, ctx) {
    const c = chosenMail(a, ctx);
    if (!c || !c.secret.SMTP_PASS) return null;
    if (a.SMTP_HOST !== c.values.SMTP_HOST || a.SMTP_USER !== c.values.SMTP_USER) return null;
    return c;
}

module.exports = { collectMailSettings, parsePostfixRelay, chosenMail, suggested, sourceNote, reusablePassword, connectionFor, MAIL_KEYS };
