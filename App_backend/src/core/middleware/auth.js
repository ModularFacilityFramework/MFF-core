const pool = require('../config/database');
const { verifyAccessToken } = require('../services/jwtService');
const config = require('../config/app');

/**
 * Verifies an access token and attaches req.user = { id, username, roles }.
 * `roles` is the single source of truth for the requesting user's roles for the
 * rest of the request — no other code should re-query user_roles for req.user.id.
 */
async function authenticateWithToken(token, req, res, next) {
    if (!token) {
        return res.status(401).json({ error: 'Authentication required' });
    }

    try {
        const payload = verifyAccessToken(token);
        let conn;
        try {
            conn = await pool.getConnection();
            const roles = await conn.query(
                'SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id WHERE ur.user_id = ?',
                [payload.sub]
            );
            req.user = { id: payload.sub, username: payload.username, roles: roles.map(r => r.role) };
        } finally {
            if (conn) conn.release();
        }
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid or expired token' });
    }
}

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
    checkRole
};