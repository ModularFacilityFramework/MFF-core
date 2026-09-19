require('dotenv').config();

function requireSecret(name) {
    const value = process.env[name];
    if (!value) {
        throw new Error(`${name} must be set in .env`);
    }
    return value;
}

function normalizeBasePath(p) {
    if (!p) return '/api';
    // ensure leading slash
    if (!p.startsWith('/')) p = '/' + p;
    // remove trailing slash
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
    return p;
}

// Decided ONCE at install time (see install/setup-database.js and
// docs/MFF-Core_predetermined-mode.md) - never meant to change on a running
// deployment. This value alone is never trusted: index.js checks it against
// what's actually recorded in the core_deployment_mode table at every
// startup and refuses to run on a mismatch.
function resolveDeploymentMode() {
    const mode = process.env.DEPLOYMENT_MODE || 'standard';
    if (!['standard', 'predetermined'].includes(mode)) {
        throw new Error(`DEPLOYMENT_MODE must be "standard" or "predetermined" (got "${mode}")`);
    }
    return mode;
}

// Application configuration with sane defaults and light validation
const config = {
    // Server configuration
    port: Number(process.env.BACKEND_PORT || process.env.PORT) || 3000,
    apiBasePath: normalizeBasePath(process.env.API_BASE_PATH),

    // Application branding
    appName: process.env.APP_NAME || null,
    bannerTitle: process.env.APP_BANNER_TITLE || null,
    version: '0.1',

    // Upload configuration
    uploadDirName: process.env.UPLOAD_DIR_NAME || 'uploads',

    // Frontend URL for links in emails
    frontendUrl: process.env.FRONTEND_URL || '',

    // Email configuration
    mailAdminEmail: process.env.MAIL_ADMIN_EMAIL || '',
    systemEmail: process.env.SYSTEM_EMAIL || 'system@example.com',
    fromEmail: process.env.FROM_EMAIL || '',

    // Environment
    nodeEnv: process.env.NODE_ENV || 'development',

    // Security
    saltRounds: 10, // For bcrypt password hashing

    // JWT configuration
    jwtAccessSecret: requireSecret('JWT_ACCESS_SECRET'),
    jwtRefreshSecret: requireSecret('JWT_REFRESH_SECRET'),
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',

    // Role name that bypasses checkRole permission checks (break-glass superuser). Empty/unset disables the bypass.
    superuserRole: process.env.SUPERUSER_ROLE || '',

    // 'standard' (default) or 'predetermined' - see resolveDeploymentMode() above.
    deploymentMode: resolveDeploymentMode(),

    // Name of this deployment's own backend systemd unit - shown back to the admin
    // in the Install/Update "restart the backend" command (modulesManagementRoutes.js).
    // There is no way to detect this reliably (the unit name is whatever the admin
    // chose when copying services/mff-backend-prod.service.example - see the root
    // README), so it has to be told, not guessed. Defaults to the documented example
    // name, correct for the common single-deployment-per-host case; a host running
    // more than one mff-core deployment (each with its own systemd unit) must set
    // this per deployment or the shown command restarts the wrong one.
    systemdServiceName: process.env.SYSTEMD_SERVICE_NAME || 'mff-core-backend.service'
};

module.exports = config;
