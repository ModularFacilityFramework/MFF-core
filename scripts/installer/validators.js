'use strict';
// Pure validation/normalisation helpers for scripts/install.sh's interview.
// Every validator returns null when the value is acceptable, or a plain-English
// sentence saying what is wrong. No I/O here, so it can be unit-tested directly
// (App_backend/tests/installer.test.js).

const ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser', 'facility_user'];

const HOST_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?';
const HOSTNAME_RE = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*$`);
const IPV6_RE = /^\[[0-9A-Fa-f:]+\]$/;
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const WEB_PATH_RE = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*)?$/;

function validateHostname(v) {
    if (!v) return 'This cannot be empty.';
    if (v.length > 253) return 'That host name is too long.';
    if (!HOSTNAME_RE.test(v)) return 'Use only letters, digits, dots and hyphens (for example mail.example.org).';
    return null;
}

// "https://facility.example.org" or "http://10.1.2.3:8080" - scheme + host + optional port, nothing else.
function validateOrigin(v) {
    const m = /^(https?):\/\/([^/?#]+)$/i.exec(v || '');
    if (!m) return 'Use the form https://host or http://host:port - with no path, no trailing slash, nothing after the host.';
    let host = m[2];
    const port = /:(\d+)$/.exec(host);
    if (port) {
        if (Number(port[1]) < 1 || Number(port[1]) > 65535) return 'The port number must be between 1 and 65535.';
        host = host.slice(0, -port[0].length);
    }
    if (!IPV6_RE.test(host) && !HOSTNAME_RE.test(host)) return 'The host part is not a valid host name or IP address.';
    return null;
}

function normalizeOrigin(v) {
    const m = /^(https?):\/\/(.*)$/i.exec(v.trim());
    return m ? `${m[1].toLowerCase()}://${m[2].toLowerCase()}` : v.trim();
}

function originHost(origin) {
    const m = /^https?:\/\/([^/:]+|\[[^\]]+\])/i.exec(origin || '');
    return m ? m[1] : '';
}

function validateOriginList(v) {
    if (!v) return null;
    for (const part of v.split(',').map((s) => s.trim()).filter(Boolean)) {
        const err = validateOrigin(part);
        if (err) return `"${part}": ${err}`;
    }
    return null;
}

function normalizeOriginList(v) {
    return (v || '').split(',').map((s) => s.trim()).filter(Boolean).map(normalizeOrigin);
}

function normalizeWebPath(v) {
    let p = (v || '').trim();
    if (!p) return p;
    if (!p.startsWith('/')) p = `/${p}`;
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return p || '/';
}

function validateWebPath(v, { allowRoot }) {
    if (!v) return 'This cannot be empty.';
    if (v === '/') return allowRoot ? null : 'This cannot be just "/" - it needs a name such as /api.';
    if (!WEB_PATH_RE.test(v)) return 'Use a path such as /MFF-cloud: letters, digits, dots, hyphens and underscores only, no spaces, no trailing slash.';
    return null;
}

function validatePort(v) {
    if (!/^\d+$/.test(v || '')) return 'Type a number, for example 5000.';
    const n = Number(v);
    if (n < 1024 || n > 65535) return 'Choose a port between 1024 and 65535.';
    return null;
}

function validateEmail(v) {
    if (!EMAIL_RE.test(v || '')) return 'That does not look like an email address (for example name@example.org).';
    return null;
}

// Free text that ends up on one line of App_backend/.env. Quotes and backslashes are rejected
// because dotenv does not un-escape them, so what you typed would not be what the app reads.
function validateText(v, { required = true, max = 200 } = {}) {
    if (!v) return required ? 'This cannot be empty.' : null;
    if (v.length > max) return `Keep it under ${max} characters.`;
    if (/[\r\n\t\0]/.test(v)) return 'Use a single line.';
    if (/["\\`]/.test(v)) return 'Please avoid double quotes, backticks and backslashes here.';
    return null;
}

// A typed password/secret destined for .env (SMTP password, typed database password...).
function validateSecretText(v, { required = true, min = 1 } = {}) {
    if (!v) return required ? 'This cannot be empty.' : null;
    if (v.length < min) return `Use at least ${min} characters.`;
    if (/[\r\n\0"\\`]/.test(v)) return 'A password cannot contain a double quote, a backtick, a backslash or a line break.';
    return null;
}

// Passwords that are also pasted into SQL by setup-database.js / setup-provisioner.js.
function validateSqlPassword(v) {
    if (!v || v.length < 12) return 'Use at least 12 characters.';
    if (!/^[A-Za-z0-9+/=_.@%^*()!~-]+$/.test(v)) return 'Use only letters, digits and these symbols: + / = _ . @ % ^ * ( ) ! ~ -';
    return null;
}

function validateIdentifier(v) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(v || '')) {
        return 'Start with a letter, then use only letters, digits and underscores (32 characters at most) - no hyphens or spaces.';
    }
    return null;
}

function validateUnitName(v) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$/.test(v || '')) {
        return 'Use letters, digits, hyphens and underscores only (no spaces, no ".service" - it is added for you).';
    }
    return null;
}

function validateAbsolutePath(v, { required = false } = {}) {
    if (!v) return required ? 'This cannot be empty.' : null;
    if (!/^\/[A-Za-z0-9._/@+-]*$/.test(v) || v.includes('//') || v.includes('..')) {
        return 'Type a full path starting with / (letters, digits and . _ - only, no spaces).';
    }
    return null;
}

// Existing/typed DATA_ENCRYPTION_KEY: must decode to exactly 32 bytes as base64 or hex,
// the same rule cryptoService.js enforces at startup.
function validate32ByteKey(v) {
    if (!v) return 'This cannot be empty.';
    if (Buffer.from(v, 'base64').length === 32) return null;
    if (/^[0-9a-fA-F]{64}$/.test(v)) return null;
    return 'The key must be exactly 32 bytes, written as base64 or hex.';
}

function validateGithubToken(v) {
    if (!v) return null;
    if (!/^[A-Za-z0-9_-]{20,255}$/.test(v)) return 'That does not look like a GitHub token (letters, digits, _ and - only, at least 20 characters).';
    return null;
}

function validateRole(v) {
    return ROLES.includes(v) ? null : `Choose one of: ${ROLES.join(', ')}.`;
}

function validateDuration(v) {
    return /^\d+(s|m|h|d)$/.test(v || '') ? null : 'Use a number followed by s, m, h or d - for example 15m or 7d.';
}

function validateLogLevel(v) {
    return ['trace', 'debug', 'info', 'warn', 'error', 'fatal'].includes(v) ? null : 'Choose one of: trace, debug, info, warn, error, fatal.';
}

function validateDirName(v) {
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(v || '') ? null : 'Use letters, digits, hyphens and underscores only.';
}

function validateUsername(v) {
    return /^[A-Za-z0-9._-]{3,64}$/.test(v || '') ? null : 'Use 3-64 letters, digits, dots, hyphens or underscores.';
}

// The rule the app itself enforces when someone registers or resets a password (authRoutes.js, passwordRoutes.js):
// at least 8 characters with an upper-case letter, a lower-case letter and a digit - nothing stricter.
function validateAdminPassword(v) {
    if (!v || v.length < 8 || !/[A-Z]/.test(v) || !/[a-z]/.test(v) || !/[0-9]/.test(v)) return 'Use at least 8 characters, with an upper-case letter, a lower-case letter and a digit.';
    if (/[\r\n\0]/.test(v)) return 'A password cannot contain a line break.';
    return null;
}

// y/yes/n/no (any case) -> true/false, or null when unrecognised.
function parseYesNo(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (['y', 'yes', 'true', '1'].includes(s)) return true;
    if (['n', 'no', 'false', '0'].includes(s)) return false;
    return null;
}

module.exports = {
    ROLES,
    validateHostname, validateOrigin, normalizeOrigin, originHost, validateOriginList, normalizeOriginList,
    normalizeWebPath, validateWebPath, validatePort, validateEmail, validateText, validateSecretText,
    validateSqlPassword, validateIdentifier, validateUnitName, validateAbsolutePath, validate32ByteKey,
    validateGithubToken, validateRole, validateDuration, validateLogLevel, validateDirName,
    validateUsername, validateAdminPassword, parseYesNo
};
