// A module may call a module it DECLARES in module.manifest.json "requires" (or "optionalCalls": same, without
// needing it installed) on behalf of the user it is serving,
// even when that user has no grant on the called module. The user's access to a module decides what the user can
// OPEN; it never decides what another module may use. Example: a user allowed to use abcfold must still get
// abcfold's calls to slurm answered, while that user cannot open slurm's own pages.
//
// How it is made safe: coreApi.callModule (bound to the calling module's id by moduleLoader.js) attaches a short
// lived signed header to the loopback request. The signature binds the calling module, the target module, the
// user's own bearer token (by hash) and an expiry, using a key derived from the server's JWT secret, so a browser
// cannot forge or replay it for another token, another module or later. moduleAccessGate accepts it only when the
// caller really declares the target in `requires` AND the user may use the caller, and then marks the request
// (req.delegatedFrom) so the target's own requirePage page checks stand aside. The target's authenticateToken,
// checkRole and per-user ownership checks still apply to the user, exactly as before.
const crypto = require('crypto');
const config = require('../config/app');

const HEADER = 'x-mff-delegation';
const TTL_MS = 60 * 1000;

const key = () => crypto.createHmac('sha256', String(config.jwtAccessSecret)).update('mff-module-delegation').digest();
const bearerOf = (authorization) => String(authorization || '').replace(/^Bearer\s+/i, '');
const tokenHash = (authorization) => crypto.createHash('sha256').update(bearerOf(authorization)).digest('hex');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const sign = (body) => crypto.createHmac('sha256', key()).update(body).digest('base64url');

function createDelegation({ caller, target, authorization, now = Date.now }) {
    const body = b64(JSON.stringify({ c: caller, t: target, h: tokenHash(authorization), e: now() + TTL_MS }));
    return `${body}.${sign(body)}`;
}

// Returns { caller } when the header is genuine for THIS target and THIS request's own bearer token; else null.
function verifyDelegation(headerValue, { target, authorization, now = Date.now }) {
    if (typeof headerValue !== 'string') return null;
    const [body, sig, extra] = headerValue.split('.');
    if (!body || !sig || extra !== undefined) return null;
    const expected = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
    let p;
    try { p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { return null; }
    if (!p || p.t !== target || typeof p.c !== 'string' || p.e < now() || p.h !== tokenHash(authorization)) return null;
    return { caller: p.c };
}

module.exports = { HEADER, createDelegation, verifyDelegation, TTL_MS };
