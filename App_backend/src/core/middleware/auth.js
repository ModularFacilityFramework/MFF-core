const pool = require('../config/database');
const { verifyAccessToken } = require('../services/jwtService');
const config = require('../config/app');
const { getModules } = require('../services/moduleRegistry');
const { canLogin } = require('../services/accountsService');
const { trustedOrigins, crossSiteRefusal } = require('../services/crossSite');

// "View as" (developer tool): a developer can ask POST /auth/view-as for an access token that
// carries a `viewAs` claim ({userId} or {role}). Verifying such a token yields the identity of
// that user (or of the real developer holding only that role), so EVERY check downstream -
// GET /api/modules filtering, moduleAccessGate, requirePage, checkRole, page access, and a
// token forwarded by coreApi.callModule - answers exactly as it does for that user's real login.
// The real developer is still the token's `sub`; the claim only counts while that user holds the
// developer role right now. A viewing identity is read-only (see SAFE_METHODS below).
const VIEW_AS_REAL_ROLE = 'developer';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// "The token itself is no good", as opposed to "it could not be checked" (the database is down): the errors
// jsonwebtoken throws, plus the token rules below.
const JWT_ERRORS = ['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError'];
const tokenRefused = (message) => Object.assign(new Error(message), { tokenRefused: true });
const isTokenRefused = (err) => !!err && (err.tokenRefused === true || JWT_ERRORS.includes(err.name));

async function queryIdentity(conn, userId) {
    const rows = await conn.query(
        `SELECT u.username, u.email, u.group_id, u.status, u.account_type, u.totp_enabled, r.role
         FROM setup_users u
         LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
         LEFT JOIN setup_roles r ON r.id = ur.role_id
         WHERE u.id = ?`,
        [userId]
    );
    return rows;
}

const identityFrom = (id, username, rows) => ({
    id,
    username,
    email: rows[0] ? rows[0].email : null,
    // The user's single group (setup_users.group_id) - what per-group module
    // access (moduleAccessService.js) is checked against.
    group_id: rows[0] ? rows[0].group_id : null,
    roles: rows.filter(r => r.role).map(r => r.role)
});

// Two-factor sign-in is required (except in predetermined-mode deployments). Until it is set up, a sign-in can do no
// more than say who it is, set it up, and keep the page state.
const SETUP_REQUIRED = 'MFA_SETUP_REQUIRED';
const OPEN_BEFORE_SETUP = ['/auth/me', '/auth/mfa/setup/', '/page-state'];

const openBeforeSetup = (req) => {
    const path = String(req.originalUrl || req.url || '').split('?')[0];
    return OPEN_BEFORE_SETUP.some((open) => {
        const full = `${config.apiBasePath}${open}`;
        return open.endsWith('/') ? path.startsWith(full) : path === full || path.startsWith(`${full}/`);
    });
};

// The account behind the token, as it is now. A column that was not read says nothing.
function accountProblem(row) {
    if (!row) return 'gone';
    if ((row.status !== undefined && row.status !== 'active') || row.account_type === 'no_login') return 'closed';
    if (config.deploymentMode !== 'predetermined' && row.totp_enabled !== undefined && !Number(row.totp_enabled)) return SETUP_REQUIRED;
    return null;
}

/**
 * Verifies an access token and returns req.user = { id, username, email, group_id, roles }.
 * This is the single source of truth for the requesting user's identity/roles for
 * the rest of the request - no other code should re-query setup_users/user_roles
 * for req.user.id. Every module gets this for free via coreApi.authenticateToken,
 * so a module never needs its own lookup just to know who's calling.
 */
async function loadUserFromToken(token, req, { beforeSetup = false } = {}) {
    const payload = verifyAccessToken(token);
    if (payload.bg) {
        // A background token (services/moduleBackground.js: a module acting for a user with no live request) is only
        // valid on the one module it was minted for. Anywhere else it is as good as no token.
        const target = getModules().find((m) => m.id === payload.bg.target);
        const prefix = target && target.mountPath ? `${config.apiBasePath}${target.mountPath}` : null;
        const url = req ? String(req.originalUrl || req.url || '').split('?')[0] : '';
        if (!prefix || !(url === prefix || url.startsWith(`${prefix}/`)) || payload.viewAs) throw tokenRefused('background token used outside its module');
    }
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await queryIdentity(conn, payload.sub);
        const problem = accountProblem(rows[0]);
        // A background token carries on a request that was already checked when core made it.
        if (problem === SETUP_REQUIRED && !payload.bg && !beforeSetup) {
            throw Object.assign(tokenRefused('two-factor sign-in is not set up'), { code: SETUP_REQUIRED });
        }
        if (problem && problem !== SETUP_REQUIRED) throw tokenRefused('the account can no longer sign in');
        // The name as stored now, not as it was when the token was made: an account can be renamed.
        const real = identityFrom(payload.sub, (rows[0] && rows[0].username) || payload.username, rows);
        if (payload.bg) real.backgroundBy = payload.bg.by;
        const claim = payload.viewAs;
        if (!claim) return real;

        // View-as token: only ever honoured for someone who is a developer right now.
        if (!real.roles.includes(VIEW_AS_REAL_ROLE)) throw tokenRefused('view-as not permitted');
        const viewAs = { realUserId: real.id, realUsername: real.username };
        if (claim.userId !== undefined && claim.userId !== null) {
            const viewedRows = await queryIdentity(conn, claim.userId);
            if (!viewedRows.length) throw tokenRefused('view-as user no longer exists');
            const viewed = identityFrom(Number(claim.userId), viewedRows[0].username, viewedRows);
            return { ...viewed, viewAs: { ...viewAs, mode: 'user' } };
        }
        if (typeof claim.role === 'string' && claim.role) {
            // A role has no user behind it: keep the developer's own id (data routes need one)
            // but nothing granted to that user or their group may count, only the role itself.
            return { ...real, group_id: null, roles: [claim.role], viewAsRoleOnly: true, viewAs: { ...viewAs, mode: 'role', role: claim.role } };
        }
        throw tokenRefused('invalid view-as claim');
    } finally {
        if (conn) conn.release();
    }
}

// The real (never view-as) identity of a user id, same shape as loadUserFromToken: { id, username, email, group_id, roles },
// or null when no such user. For a module that has verified who someone is by its own credential (coreApi upgrade handler
// { identify }); core still applies every access check to the returned identity.
async function loadUserById(userId) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await queryIdentity(conn, id);
        return rows.length ? identityFrom(id, rows[0].username, rows) : null;
    } finally {
        if (conn) conn.release();
    }
}

// For a MODULE's own sign-in (a cookie or ticket it checks itself, which can outlive the user's account): the same
// identity, but only while the account could still sign in - null for a deactivated, no-login or pending one.
async function loadActiveUserById(userId) {
    // Only a number or a string of digits: a module that answered `true` or ['1'] must not turn into user 1.
    if (!['number', 'bigint'].includes(typeof userId) && !(typeof userId === 'string' && /^[0-9]+$/.test(userId))) return null;
    const id = Number(userId);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT u.username, u.email, u.group_id, u.status, u.account_type, u.registration_pending, r.role
             FROM setup_users u
             LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
             LEFT JOIN setup_roles r ON r.id = ur.role_id
             WHERE u.id = ?`,
            [id]
        );
        if (!rows.length || !canLogin(rows[0]) || Number(rows[0].registration_pending) === 1) return null;
        return identityFrom(id, rows[0].username, rows);
    } finally {
        if (conn) conn.release();
    }
}

async function authenticateWithToken(token, req, res, next) {
    if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
    }

    let user;
    try {
        user = await loadUserFromToken(token, req, { beforeSetup: openBeforeSetup(req) });
    } catch (err) {
        if (err.code === SETUP_REQUIRED) {
            const message = 'Set up two-factor sign-in before carrying on.';
            return res.status(403).json({ success: false, code: SETUP_REQUIRED, message, error: message });
        }
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
    // Viewing as someone else is for looking, never for changing their data.
    if (user.viewAs && !SAFE_METHODS.has(req.method)) {
        const message = 'Read-only while viewing as another user or role. Reset the view to make changes.';
        return res.status(403).json({ success: false, message, error: message });
    }
    req.user = user;
    next();
}

/**
 * For GET /api/modules, which serves both logged-out and logged-in callers. With no Bearer token the request carries
 * on without req.user. A Bearer token that is refused (expired, forged, not allowed here) answers 401, never "logged
 * out": the logged-out answer names every module, and a signed-in caller whose token expired must renew it and ask
 * again (api/client.js does that on a 401). A token that cannot be checked right now (database down) answers 503.
 */
const authenticateTokenOptional = async (req, res, next) => {
    // Any other scheme (e.g. a web server's own Basic login in front of the app) is not a login to this app.
    const [scheme, token] = String(req.headers['authorization'] || '').split(' ');
    if (!/^bearer$/i.test(scheme) || !token) return next();
    try {
        req.user = await loadUserFromToken(token, req, { beforeSetup: true });
    } catch (err) {
        if (isTokenRefused(err)) return res.status(401).json({ error: 'Invalid or expired token' });
        console.error('Could not check an access token:', err.message);
        return res.status(503).json({ error: 'Your sign-in could not be checked. Try again shortly.' });
    }
    next();
};

/**
 * Authenticate requests using a JWT access token in the Authorization header.
 * Expected header format: `Authorization: Bearer <accessToken>`.
 *
 * @param {import('express').Request} req - Express request
 * @param {import('express').Response} res - Express response
 * @param {import('express').NextFunction} next - Next middleware
 * @returns {Promise<void>}
 */
const authenticateToken = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    return authenticateWithToken(token, req, res, next);
};

// A token in a URL signs in whoever opens the link, so it counts only when this app's own pages ask for it. Where the
// browser says who is asking (Sec-Fetch-Site: HTTPS and localhost), a link followed from an e-mail, a chat or another
// site is refused. Where it says nothing (plain HTTP, a program) only a foreign Origin can be refused. Core cannot
// know who holds the browser, so this does not replace the check that the token's user may have the file.
const foreignUseOfQueryToken = (req) => crossSiteRefusal(
    req, trustedOrigins({ frontendUrl: config.frontendUrl, corsOrigins: process.env.CORS_ORIGINS }),
    { safe: req.headers['sec-fetch-site'] === undefined });

/**
 * Same as authenticateToken, but also accepts the access token as a `?token=` query
 * parameter. Only for routes loaded via plain <img>/<a> tags, which cannot send an
 * Authorization header (e.g. file downloads) — do not use for regular API routes.
 */
const authenticateTokenFromHeaderOrQuery = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const bearer = authHeader && authHeader.split(' ')[1];
    if (!bearer && req.query.token && foreignUseOfQueryToken(req)) {
        const message = 'This link works only from inside MFF. Open the file from its page in MFF.';
        return res.status(403).json({ success: false, message, error: message });
    }
    return authenticateWithToken(bearer || req.query.token, req, res, next);
};

// The one rule behind checkRole, for code that needs the answer without refusing the request: does a user with these
// roles pass a route open to `allowedRoles`?
const rolesAllow = (userRoles, allowedRoles) => (userRoles || []).some(role => {
    if (config.superuserRole && role === config.superuserRole) return true;
    return allowedRoles.includes(role);
});

// Who may read the full list of accounts (GET /users). /auth/me tells the frontend, so it only asks when it may.
const USER_LIST_ROLES = ['developer', 'administrator'];

/**
 * Middleware to check if user has required roles (centralized RBAC).
 * Reads roles from req.user.roles, populated by authenticateToken — must run after it.
 * @param {Array} allowedRoles - Array of role names that are allowed
 * @returns {Function} - Express middleware function
 */
const checkRole = (allowedRoles) => {
    return (req, res, next) => {
        if (!req.user) {
            return res.status(401).json({ error: 'Not authenticated' });
        }

        const roles = req.user.roles || [];

        if (!rolesAllow(roles, allowedRoles)) {
            return res.status(403).json({ error: 'Insufficient permissions' });
        }

        req.userRoles = roles;
        next();
    };
};

module.exports = {
    VIEW_AS_REAL_ROLE,
    loadUserFromToken,
    loadUserById,
    loadActiveUserById,
    authenticateToken,
    authenticateTokenFromHeaderOrQuery,
    authenticateTokenOptional,
    checkRole,
    rolesAllow,
    USER_LIST_ROLES
};