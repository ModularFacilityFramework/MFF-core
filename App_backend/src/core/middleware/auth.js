const pool = require('../config/database');
const { verifyAccessToken } = require('../services/jwtService');
const config = require('../config/app');

/**
 * Verifies an access token and attaches req.user = { id, username, email, roles }.
 * This is the single source of truth for the requesting user's identity/roles for
 * the rest of the request — no other code should re-query setup_users/user_roles
 * for req.user.id. Every module gets this for free via coreApi.authenticateToken,
 * so a module never needs its own lookup just to know who's calling.
 */
async function loadUserFromToken(token) {
    const payload = verifyAccessToken(token);
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await conn.query(
            `SELECT u.email, u.group_id, r.role
             FROM setup_users u
             LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
             LEFT JOIN setup_roles r ON r.id = ur.role_id
             WHERE u.id = ?`,
            [payload.sub]
        );
        return {
            id: payload.sub,
            username: payload.username,
            email: rows[0] ? rows[0].email : null,
            // The user's single group (setup_users.group_id) - what per-group module
            // access (moduleAccessService.js) is checked against.
            group_id: rows[0] ? rows[0].group_id : null,
            roles: rows.filter(r => r.role).map(r => r.role)
        };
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
        user = await loadUserFromToken(token);
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
}

/**
 * Like authenticateToken, but never rejects: attaches req.user when a valid token is
 * present and otherwise just carries on without one. For routes that serve both
 * logged-out and logged-in callers (GET /api/modules).
 */
const authenticateTokenOptional = async (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (token) {
        try {
            req.user = await loadUserFromToken(token);
        } catch (_) {
            // invalid/expired token: treated as logged out
        }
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

/**
 * Same as authenticateToken, but also accepts the access token as a `?token=` query
 * parameter. Only for routes loaded via plain <img>/<a> tags, which cannot send an
 * Authorization header (e.g. file downloads) — do not use for regular API routes.
 */
const authenticateTokenFromHeaderOrQuery = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = (authHeader && authHeader.split(' ')[1]) || req.query.token;
    return authenticateWithToken(token, req, res, next);
};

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
        const hasPermission = roles.some(role => {
            if (config.superuserRole && role === config.superuserRole) return true;
            return allowedRoles.includes(role);
        });

        if (!hasPermission) {
            return res.status(403).json({ error: 'Insufficient permissions' });
        }

        req.userRoles = roles;
        next();
    };
};

module.exports = {
    authenticateToken,
    authenticateTokenFromHeaderOrQuery,
    authenticateTokenOptional,
    checkRole
};