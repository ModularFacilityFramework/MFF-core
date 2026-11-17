'use strict';
// Finds out what mail service this server has, to suggest answers to the email questions.
// It works the same on any server and knows nothing about other installations: it looks only at
//   - mail services that are installed (program or configuration file present) and whether they
//     are running (systemctl): Postfix, Exim, Sendmail, OpenSMTPD, nullmailer, msmtp, ssmtp;
//   - what is listening locally on the mail ports 25, 465 and 587 (ss);
//   - for the services that relay to another server, where to (Postfix relayhost, Exim smarthost,
//     msmtp host/port, ssmtp mailhub, nullmailer remotes). Only the server address, port, user name
//     and connection type are read from those files - never a password.
// Nothing is installed or started by the installer.

const fs = require('fs');
const { spawnSync } = require('child_process');
const { etcPath, listeningPorts } = require('./ports');
const v = require('./validators');

const MAIL_PORTS = [25, 587, 465]; // in order of preference for a local connection

const SERVICES = [
    { id: 'postfix', name: 'Postfix', unit: 'postfix', bins: ['usr/sbin/postfix'], conf: 'etc/postfix/main.cf' },
    { id: 'exim', name: 'Exim', unit: 'exim4', bins: ['usr/sbin/exim4', 'usr/sbin/exim'], conf: 'etc/exim4/update-exim4.conf.conf' },
    { id: 'sendmail', name: 'Sendmail', unit: 'sendmail', bins: [], conf: 'etc/mail/sendmail.cf' },
    { id: 'opensmtpd', name: 'OpenSMTPD', unit: 'opensmtpd', bins: ['usr/sbin/smtpd'], conf: 'etc/smtpd.conf' },
    { id: 'nullmailer', name: 'nullmailer', unit: 'nullmailer', bins: ['usr/sbin/nullmailer-send'], conf: 'etc/nullmailer/remotes' },
    { id: 'msmtp', name: 'msmtp', unit: null, bins: ['usr/bin/msmtp'], conf: 'etc/msmtprc' },
    { id: 'ssmtp', name: 'ssmtp', unit: null, bins: ['usr/sbin/ssmtp'], conf: 'etc/ssmtp/ssmtp.conf' }
];

function readText(file) {
    try { return fs.readFileSync(file, 'utf8'); } catch (e) { return ''; }
}

const exists = (file) => fs.existsSync(file);

// ---------------------------------------------------------------- relay targets (pure parsers)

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

// dc_smarthost='smtp.example.org::587' (Exim4 on Debian; "::" separates the port) -> { host, port }
function parseEximSmarthost(text) {
    const m = /^\s*dc_smarthost\s*=\s*['"]?([^'"\s]*)['"]?/m.exec(String(text || ''));
    if (!m || !m[1]) return null;
    const first = m[1].split(':')[0].split(';')[0];
    const port = /::(\d+)/.exec(m[1]);
    if (!first || v.validateHostname(first)) return null;
    return { host: first, port: port ? port[1] : '25' };
}

// msmtprc: host, port, auth, user, tls, tls_starttls. Password lines are never looked at.
function parseMsmtp(text) {
    const o = {};
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = /^\s*(host|port|auth|user|tls|tls_starttls)\s+(\S+)/i.exec(line);
        if (m && !(m[1].toLowerCase() in o)) o[m[1].toLowerCase()] = m[2];
    }
    if (!o.host || v.validateHostname(o.host)) return null;
    const tls = /^(on|yes|true)$/i.test(o.tls || '');
    const starttls = o.tls_starttls === undefined ? true : /^(on|yes|true)$/i.test(o.tls_starttls);
    const port = o.port || (tls && !starttls ? '465' : '587');
    return {
        host: o.host, port,
        connection: tls && !starttls ? 'ssl' : (port === '25' && !tls ? 'plain' : 'starttls'),
        auth: o.auth && !/^off$/i.test(o.auth) ? 'yes' : (o.auth ? 'no' : undefined),
        user: o.user
    };
}

// ssmtp.conf: mailhub=host:port, AuthUser, UseTLS, UseSTARTTLS. AuthPass is never looked at.
function parseSsmtp(text) {
    const o = {};
    for (const line of String(text || '').split(/\r?\n/)) {
        const m = /^\s*(mailhub|authuser|usetls|usestarttls)\s*=\s*(\S+)/i.exec(line);
        if (m) o[m[1].toLowerCase()] = m[2];
    }
    const hub = o.mailhub && /^([^:\s]+)(?::(\d+))?$/.exec(o.mailhub);
    if (!hub || v.validateHostname(hub[1])) return null;
    const tls = /^yes$/i.test(o.usetls || '');
    const starttls = /^yes$/i.test(o.usestarttls || '');
    const port = hub[2] || '25';
    return {
        host: hub[1], port,
        connection: tls && !starttls ? 'ssl' : (starttls || port === '587' ? 'starttls' : 'plain'),
        auth: o.authuser ? 'yes' : undefined,
        user: o.authuser
    };
}

// nullmailer "remotes": "host smtp --port=587 --starttls --user=u --pass=..." (the pass is never kept)
function parseNullmailer(text) {
    for (const line of String(text || '').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const parts = t.split(/\s+/);
        const host = parts[0];
        if (v.validateHostname(host)) return null;
        const port = (parts.find((p) => p.startsWith('--port=')) || '').slice(7) || (parts.includes('--ssl') ? '465' : '25');
        const user = (parts.find((p) => p.startsWith('--user=')) || '').slice(7);
        return {
            host, port,
            connection: parts.includes('--ssl') ? 'ssl' : (parts.includes('--starttls') ? 'starttls' : 'plain'),
            auth: user ? 'yes' : undefined,
            user: user || undefined
        };
    }
    return null;
}

const connectionForPort = (port) => (port === '465' ? 'ssl' : (port === '25' ? 'plain' : 'starttls'));

function relayOf(id, text) {
    switch (id) {
    case 'postfix': {
        const r = parsePostfixRelay(text);
        return r && { host: r.host, port: r.port, connection: connectionForPort(r.port) };
    }
    case 'exim': {
        const r = parseEximSmarthost(text);
        return r && { host: r.host, port: r.port, connection: connectionForPort(r.port) };
    }
    case 'msmtp': return parseMsmtp(text);
    case 'ssmtp': return parseSsmtp(text);
    case 'nullmailer': return parseNullmailer(text);
    default: return null;
    }
}

// ---------------------------------------------------------------- detection

function isActive(run, unit) {
    if (!unit) return false;
    const r = run('systemctl', ['is-active', unit]);
    return Boolean(r && r.status === 0 && String(r.stdout).trim() === 'active');
}

const relayText = (r) => `${r.host}:${r.port}`;

function describe(services, listeners, suggestion) {
    const names = SERVICES.map((s) => s.name);
    if (!services.length && !listeners.length) {
        return `No mail service was found on this server (checked for ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}, and for anything listening on ports 25, 465 or 587), so there is nothing to suggest. Type the address of your SMTP server, or answer no to email for now and run the installer again later. The installer does not install a mail service.`;
    }
    const parts = [];
    if (services.length) {
        parts.push(`installed: ${services.map((s) => `${s.name}${s.running ? ' (running)' : ''}${s.relay ? `, relays through ${relayText(s.relay)}` : ''}`).join('; ')}`);
    }
    if (listeners.length) {
        parts.push(`listening here: ${listeners.map((l) => `port ${l.port}${l.process ? ` (${l.process})` : ''}`).join(', ')}`);
    }
    const tail = suggestion
        ? ` The suggestion below is based on this: ${suggestion.why}.`
        : ' None of it names a server to relay through, so nothing is suggested - type the address of your SMTP server, or answer no to email for now.';
    return `Mail services found on this server - ${parts.join('; ')}.${tail}`;
}

// -> { services, listeners, suggestion, summary, notes }
//   services:   [{ id, name, running, relay }]  installed mail services
//   listeners:  [{ port, process }]             something listening on 25 / 465 / 587
//   suggestion: { host, port, connection, auth, user, rejectUnauthorized, why } | null
//   summary:    plain-English sentence(s) of what was found (or that nothing was)
function detectMail({ scanRoot = '/', run } = {}) {
    const runner = run || ((cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }));
    const notes = [];

    const services = [];
    for (const s of SERVICES) {
        const installed = s.bins.some((b) => exists(etcPath(scanRoot, b))) || exists(etcPath(scanRoot, s.conf));
        if (!installed) continue;
        services.push({ id: s.id, name: s.name, running: isActive(runner, s.unit), relay: relayOf(s.id, readText(etcPath(scanRoot, s.conf))) || null });
    }

    const all = listeningPorts(runner);
    if (all === null) notes.push('Could not run "ss", so the mail ports that are listening right now were not checked.');
    // One entry per port (the same port is usually listed once for IPv4 and once for IPv6).
    const listeners = (all || []).filter((l, i, arr) => MAIL_PORTS.includes(l.port) && arr.findIndex((x) => x.port === l.port) === i);

    let suggestion = null;
    const local = MAIL_PORTS.map((p) => listeners.find((l) => l.port === p)).find(Boolean);
    if (local) {
        // Something is listening locally on a mail port: talk to it on this machine. A mail server on
        // the same machine usually has a self-signed certificate, and nothing leaves the machine.
        const who = local.process ? ` ("${local.process}")` : '';
        suggestion = {
            host: 'localhost', port: String(local.port), connection: local.port === 465 ? 'ssl' : (local.port === 25 ? 'plain' : 'starttls'),
            auth: local.port === 25 ? 'no' : 'yes', rejectUnauthorized: 'false',
            why: `a mail server on this machine is listening on port ${local.port}${who}`
        };
    } else {
        // An installed service that is configured to relay through another server.
        const relaying = services.find((s) => s.relay);
        if (relaying) {
            const r = relaying.relay;
            suggestion = {
                host: r.host, port: r.port, connection: r.connection, auth: r.auth, user: r.user,
                why: `${relaying.name} on this machine is set to relay mail through ${relayText(r)}${relaying.running ? '' : ' (it is installed but not running)'}`
            };
        }
    }

    return { services, listeners, suggestion, summary: describe(services, listeners, suggestion), notes };
}

// The suggested value for a question key, in the form the questions use (undefined when none).
// This installation's own existing mail settings always win, so then nothing is suggested.
function suggested(a, ctx, key) {
    if (ctx.existing && ctx.existing.SMTP_HOST && ctx.existing.SMTP_HOST !== 'smtp.example.com') return undefined;
    const s = ctx.mail && ctx.mail.suggestion;
    if (!s) return undefined;
    switch (key) {
    case 'SMTP_HOST': return s.host;
    case 'SMTP_CONNECTION': return s.connection;
    case 'SMTP_PORT': return s.port;
    case 'SMTP_AUTH': return s.auth;
    case 'SMTP_USER': return s.user;
    case 'SMTP_REJECT_UNAUTHORIZED': return s.rejectUnauthorized;
    default: return undefined;
    }
}

// One sentence telling where the suggestion for `key` came from ('' when there is none).
function sourceNote(a, ctx, key) {
    if (suggested(a, ctx, key) === undefined) return '';
    return `Suggested because ${ctx.mail.suggestion.why}.`;
}

module.exports = {
    detectMail, describe, parsePostfixRelay, parseEximSmarthost, parseMsmtp, parseSsmtp, parseNullmailer,
    suggested, sourceNote, SERVICES, MAIL_PORTS
};
