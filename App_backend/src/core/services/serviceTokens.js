// Service tokens: how another program (not a person) calls one module's internal routes, with a token this core issues
// (install/service-token.js, run on the server by whoever administers it).
//
// A token is one service name + one module. It works only on the paths that module lists in its manifest
// "serviceRoutes" for that service, and on those paths nothing else works: a user's access token is refused there.
// There is no user in such a request (req.user stays unset); core sets req.service = { name, tokenId }.
// The database holds only the token's SHA-256 hash. The token is 32 random bytes, so the hash cannot be guessed back
// and needs no slow password hashing. It is checked on every request, so revoking it takes effect at once.
//
// The token is checked BEFORE the request body is read: core's global JSON parser skips these paths (index.js), and
// the body is parsed here, up to the module's own limit, only for an accepted token.
const crypto = require('crypto');
const net = require('net');
const express = require('express');
const { isUnsafePath } = require('./moduleIdentify');

const PREFIX = 'mffsvc_';
const TOKEN_SHAPE = /^mffsvc_[A-Za-z0-9_-]{43}$/;
const NAME = /^[a-z][a-z0-9_-]{0,63}$/;
// Fixed segments only: no ":name", no "*". Everything under the path is covered, and at least one segment is named.
const ROUTE = /^(?:\/[A-Za-z0-9._~-]+)+$/;
const MAX_BODY_MB = 100;
const DEFAULT_DAYS = 365;
const MAX_DAYS = 3650;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const newToken = () => PREFIX + crypto.randomBytes(32).toString('base64url');
const trimSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Case-insensitive, like Express's own routing: every spelling a module's router would take for this route is
// treated as the service route, never as a user's.
const under = (prefix) => new RegExp(`^${escapeRegex(prefix)}(?=/|$)`, 'i');

// module.manifest.json "serviceRoutes": [{ "path": "/internal", "service": "nucleo", "maxBodyMb": 32 }]. A bad entry
// is dropped (logged): its path then needs a user's sign-in like any other, and no token opens it.
function normalizeServiceRoutes(list, moduleId) {
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
        console.warn(`Module '${moduleId}': manifest "serviceRoutes" is present but not an array - ignoring it`);
        return [];
    }
    const out = [];
    for (const entry of list) {
        const path = entry && typeof entry.path === 'string' ? trimSlash(entry.path) : '';
        const maxBodyMb = entry && entry.maxBodyMb !== undefined ? entry.maxBodyMb : 1;
        const ok = ROUTE.test(path) && !path.split('/').some((s) => s === '.' || s === '..')
            && typeof entry.service === 'string' && NAME.test(entry.service)
            && Number.isInteger(maxBodyMb) && maxBodyMb >= 1 && maxBodyMb <= MAX_BODY_MB
            && !out.some((r) => r.path.toLowerCase() === path.toLowerCase());
        if (!ok) {
            console.warn(`Module '${moduleId}': dropped an invalid "serviceRoutes" entry ({ "path" with fixed segments only, "service", optional "maxBodyMb" 1-${MAX_BODY_MB} }, one entry per path) - ${JSON.stringify(entry)}`);
            continue;
        }
        out.push({ path, service: entry.service, maxBodyMb });
    }
    return out;
}

// ── Where a token may be used from ─────────────────────────────────────────
const plainAddress = (a) => String(a || '').trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '').toLowerCase();
const isLoopback = (a) => a === '::1' || /^127\./.test(a);
const FORWARDING_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-server', 'x-real-ip', 'forwarded', 'via'];

// "local" (the default), "any", or exact IP addresses separated by commas. Throws on anything else.
function normalizeAllowedFrom(value) {
    const text = String(value === undefined || value === null || value === '' ? 'local' : value).trim().toLowerCase();
    if (text === 'local' || text === 'any') return text;
    const list = text.split(',').map(plainAddress).filter(Boolean);
    if (!list.length || list.some((a) => !net.isIP(a))) throw new Error('--from must be "local", "any", or IP addresses separated by commas');
    return [...new Set(list)].join(',');
}

// "local": a connection from this machine straight to the backend - one that came through a web server proxy carries
// a forwarding header and is not local. For an address list, the caller is the connection's own address, except when
// a proxy on this machine forwarded it: then the address that proxy added last (earlier ones are the caller's claim).
function allowedFromHere(allowedFrom, req) {
    if (allowedFrom === 'any') return true;
    const peer = plainAddress(req.socket && req.socket.remoteAddress);
    const forwarded = FORWARDING_HEADERS.some((h) => req.headers[h] !== undefined);
    if (allowedFrom === 'local') return isLoopback(peer) && !forwarded;
    let caller = peer;
    if (isLoopback(peer) && forwarded) {
        const chain = String(req.headers['x-forwarded-for'] || '').split(',');
        caller = plainAddress(chain[chain.length - 1]);
    }
    return String(allowedFrom).split(',').includes(caller);
}

// ── Stored tokens ──────────────────────────────────────────────────────────
const TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS core_service_tokens (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        service VARCHAR(64) NOT NULL,
        module_id VARCHAR(64) NOT NULL,
        token_hash CHAR(64) NOT NULL,
        allowed_from VARCHAR(255) NOT NULL DEFAULT 'local',
        created_at DATETIME NOT NULL,
        expires_at DATETIME NULL,
        revoked_at DATETIME NULL,
        last_used_at DATETIME NULL,
        UNIQUE KEY uq_service_token_hash (token_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`;

// schema.sql is the source of truth for new installs; this gives a deployment that predates the table the same one.
async function ensureServiceTokenSchema(run) {
    await run(TABLE_SQL);
}

// Returns the token once; only its hash is stored. days 0 = no expiry.
async function issueToken(run, { service, moduleId, days = DEFAULT_DAYS, allowedFrom = 'local' }) {
    if (!NAME.test(String(service || ''))) throw new Error('The service name must be lower-case letters, digits, "-" or "_", starting with a letter');
    if (!NAME.test(String(moduleId || ''))) throw new Error('The module id is not valid');
    if (!Number.isInteger(days) || days < 0 || days > MAX_DAYS) throw new Error(`--days must be a whole number from 0 (never expires) to ${MAX_DAYS}`);
    const from = normalizeAllowedFrom(allowedFrom);
    const token = newToken();
    const result = await run(
        `INSERT INTO core_service_tokens (service, module_id, token_hash, allowed_from, created_at, expires_at)
         VALUES (?, ?, ?, ?, UTC_TIMESTAMP(), IF(? = 0, NULL, UTC_TIMESTAMP() + INTERVAL ? DAY))`,
        [service, moduleId, hashToken(token), from, days, days]
    );
    return { id: Number(result.insertId), token, allowedFrom: from, days };
}

// Never the hash. Times are UTC text.
async function listTokens(run) {
    const rows = await run(
        `SELECT id, service, module_id, allowed_from,
                CAST(created_at AS CHAR) AS created_at, CAST(expires_at AS CHAR) AS expires_at,
                CAST(revoked_at AS CHAR) AS revoked_at, CAST(last_used_at AS CHAR) AS last_used_at,
                (expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()) AS expired
         FROM core_service_tokens ORDER BY id`
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), expired: Number(r.expired) === 1 }));
}

// true = revoked now; false = no such token, or it was revoked already.
async function revokeToken(run, id) {
    const result = await run('UPDATE core_service_tokens SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND revoked_at IS NULL', [id]);
    return Number(result.affectedRows) === 1;
}

// ── Serving the routes ─────────────────────────────────────────────────────
// run(sql, params); loadActiveUser(id) and canAccess(user, moduleId) are core's own (for findUser).
function createServiceTokenService({ run, loadActiveUser, canAccess, apiBasePath = '', logger = console }) {
    const routes = new Map();            // moduleId -> [{ path, service, maxBodyMb, inModule, inApp }], longest first
    const accepted = new WeakMap();      // req -> moduleId: set here only, so only core can say "this is a service call"

    function declare(moduleId, mountPath, declared) {
        if (!declared || !declared.length) { routes.delete(moduleId); return; }
        const list = declared.map((r) => ({
            ...r,
            inModule: under(r.path),
            inApp: under(`${apiBasePath}${trimSlash(String(mountPath || ''))}${r.path}`.replace(/\/{2,}/g, '/'))
        }));
        list.sort((a, b) => b.path.split('/').length - a.path.split('/').length);
        routes.set(moduleId, list);
    }

    const unregisterModule = (moduleId) => { routes.delete(moduleId); };

    // For the app's global body parser: is this one of the service paths (whose body must stay unread until the token
    // has been checked)? req.path here is the whole path.
    const isServicePath = (req) => [...routes.values()].some((list) => list.some((r) => r.inApp.test(req.path)));

    const refuse = (res, status, code, message, details) => res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });

    function serve(moduleId, route) {
        const parseJson = express.json({ limit: route.maxBodyMb * 1024 * 1024 });
        return async (req, res, next) => {
            // An early refusal leaves the body unread: do not reuse the connection.
            const deny = (status, code, message, details) => { res.setHeader('Connection', 'close'); return refuse(res, status, code, message, details); };
            if (isUnsafePath(req.url)) return deny(400, 'bad_request', 'Bad request path');
            const match = /^Bearer +(\S+) *$/i.exec(String(req.headers.authorization || ''));
            const token = match && TOKEN_SHAPE.test(match[1]) ? match[1] : null;
            const reject = (reason, tokenId) => {
                logger.warn({ module: moduleId, route: route.path, service: route.service, reason, ...(tokenId ? { tokenId } : {}) }, 'service request refused');
                res.setHeader('WWW-Authenticate', 'Bearer');
                return deny(401, 'unauthorized', 'A valid service token is required');
            };
            if (!token) return reject(match ? 'not a service token' : 'no token');
            let row;
            try {
                const rows = await run(
                    `SELECT id, service, module_id, allowed_from, revoked_at IS NOT NULL AS revoked,
                            (expires_at IS NOT NULL AND expires_at <= UTC_TIMESTAMP()) AS expired
                     FROM core_service_tokens WHERE token_hash = ?`,
                    [hashToken(token)]
                );
                row = rows[0];
            } catch (err) {
                logger.warn({ module: moduleId, error: err && err.message }, 'could not check a service token');
                return deny(503, 'unavailable', 'The token could not be checked. Try again shortly.');
            }
            if (!row) return reject('unknown token');
            const id = Number(row.id);
            if (Number(row.revoked)) return reject('revoked', id);
            if (Number(row.expired)) return reject('expired', id);
            if (row.module_id !== moduleId || row.service !== route.service) return reject('issued for another service or module', id);
            if (!allowedFromHere(row.allowed_from, req)) return reject(`not allowed from here (the token allows: ${row.allowed_from})`, id);
            // At most one write a minute, and a failure to record the use never fails the call.
            Promise.resolve()
                .then(() => run('UPDATE core_service_tokens SET last_used_at = UTC_TIMESTAMP() WHERE id = ? AND (last_used_at IS NULL OR last_used_at < UTC_TIMESTAMP() - INTERVAL 1 MINUTE)', [id]))
                .catch(() => {});
            accepted.set(req, moduleId);
            req.service = Object.freeze({ name: route.service, tokenId: id });
            // The parser's errors are answered here, never passed on: they carry the request body, which core's error
            // handler would log.
            return parseJson(req, res, (err) => {
                if (!err) return next();
                if (err.type === 'entity.too.large') return deny(413, 'too_large', 'The request body is too large', { limit: route.maxBodyMb * 1024 * 1024 });
                return deny(err.status >= 400 && err.status < 500 ? err.status : 400, 'bad_request', 'The request body could not be read as JSON');
            });
        };
    }

    // In front of a module's own access gate: a service path is answered by the token check alone; every other path
    // goes to the gate as before. req.path is relative to the module's mount path.
    function gate(moduleId, userGate) {
        return (req, res, next) => {
            const route = (routes.get(moduleId) || []).find((r) => r.inModule.test(req.path));
            if (!route) return userGate(req, res, next);
            return serve(moduleId, route)(req, res, next);
        };
    }

    // coreApi.findServiceUser: the account a service call names, only if it may sign in and may use this module.
    // { moduleAccess: false } drops the second condition, for a module that answers about people who hold no grant to it
    // (what they may see is then the module's own rule). Nothing else drops it, and an account that may not sign in is
    // never returned.
    // The name is the calling service's claim: core cannot tell that this person asked for anything.
    async function findUser(moduleId, req, who, options = {}) {
        if (accepted.get(req) !== moduleId) throw new Error('findServiceUser works only inside one of this module\'s service requests');
        let id = null;
        if (who && typeof who.username === 'string' && who.username.length > 0 && who.id === undefined) {
            const rows = await run('SELECT id, username FROM setup_users WHERE username = ?', [who.username]);
            // The database compares names without regard to case or trailing spaces; only an exact name (in any case) counts.
            const exact = rows.find((r) => String(r.username).toLowerCase() === who.username.toLowerCase());
            if (exact) id = Number(exact.id);
        } else if (who && Number.isSafeInteger(who.id) && who.username === undefined) {
            id = who.id;
        } else {
            throw new Error('findServiceUser needs { id: <number> } or { username: <text> }');
        }
        if (id === null) return null;
        const user = await loadActiveUser(id);
        if (!user) return null;
        if (!(options && options.moduleAccess === false) && !(await canAccess(user, moduleId))) return null;
        return user;
    }

    return { declare, unregisterModule, isServicePath, gate, findUser };
}

module.exports = {
    createServiceTokenService, normalizeServiceRoutes, normalizeAllowedFrom, allowedFromHere,
    ensureServiceTokenSchema, issueToken, listTokens, revokeToken, hashToken,
    TABLE_SQL, DEFAULT_DAYS, MAX_BODY_MB, NAME
};
