// Shared dummy environment for tests that load the Express app or the DB pool.
// config/app.js throws at require time if JWT secrets or the encryption key are
// missing, so these must be set before anything under src/core is required.
// Only fills in values that aren't already set, so a real .env (or CI-provided
// env vars) always takes precedence.
function ensureTestEnv() {
  process.env.NODE_ENV = process.env.NODE_ENV || 'test';
  process.env.API_BASE_PATH = process.env.API_BASE_PATH || '/api';
  process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET || 'test-access-secret-not-real';
  process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret-not-real';
  process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || require('crypto').randomBytes(32).toString('base64');
  process.env.DB_HOST = process.env.DB_HOST || '127.0.0.1';
  process.env.DB_USER = process.env.DB_USER || 'root';
  process.env.DB_PASSWORD = process.env.DB_PASSWORD || '';
  process.env.DB_NAME = process.env.DB_NAME || 'mff_core_test';
  process.env.SUPERUSER_ROLE = process.env.SUPERUSER_ROLE || '';
  process.env.UPLOAD_DIR_NAME = process.env.UPLOAD_DIR_NAME || 'uploads';
  process.env.PUBLIC_UPLOAD_DIR_NAME = process.env.PUBLIC_UPLOAD_DIR_NAME || 'public-uploads';
}

module.exports = { ensureTestEnv };
