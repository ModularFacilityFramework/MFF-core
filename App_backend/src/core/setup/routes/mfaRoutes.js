const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const jwt = require('jsonwebtoken');
const { body, validationResult } = require('express-validator');
const pool = require('../../config/database');
const { authenticateToken } = require('../../middleware/auth');
const { encrypt, safeDecrypt } = require('../../services/cryptoService');
const { sendEmail, sendLocalMail } = require('../../services/emailService');
const { signAccessToken, signRefreshToken, verifyRefreshToken } = require('../../services/jwtService');
const config = require('../../config/app');

// ─── helpers ─────────────────────────────────────────────────────────────────

// Identifies which deployment this is in an authenticator app (e.g. "MFF-core @
// facility.example.org") — bare app name alone doesn't distinguish between a facility's
// dev/prod instances, or between different facilities running MFF-core, if someone
// has more than one enrolled. Derived from FRONTEND_URL rather than the request's
// Host header, since that depends on Apache being configured with
// ProxyPreserveHost On, which isn't guaranteed.
function totpIssuer() {
  const appName = config.appName || 'App';
  try {
    const host = new URL(config.frontendUrl).hostname;
    return host ? `${appName} @ ${host}` : appName;
  } catch (_) {
    return appName;
  }
}

// Builds a proper otpauth:// URL with issuer and account name as distinct fields,
// same pattern as the other MFF apps' MFA: generateSecret() only for the secret
// itself (its own otpauth_url generation doesn't support a separate issuer at
// all), then otpauthURL() directly with issuer passed separately so authenticator
// apps render a clean bold issuer + account split instead of one combined string.
function buildOtpauthUrl(secretBase32, username) {
  return speakeasy.otpauthURL({
    secret: secretBase32,
    encoding: 'base32',
    label: username,
    issuer: totpIssuer(),
  });
}

// Counterpart of verifyMfaSessionToken below. Not called today: login signs
// its MFA session token inline in routes/authRoutes.js.
// eslint-disable-next-line no-unused-vars
function signMfaSessionToken(userId, username) {
  return jwt.sign(
    { sub: Number(userId), username, mfa_pending: true },
    config.jwtAccessSecret,
    { algorithm: 'HS256', expiresIn: '10m' }
  );
}

function verifyMfaSessionToken(token) {
  const payload = jwt.verify(token, config.jwtAccessSecret, { algorithms: ['HS256'] });
  if (!payload.mfa_pending) throw new Error('Not an MFA session token');
  return payload;
}

function signMfaSetupToken(userId) {
  return jwt.sign(
    { sub: Number(userId), mfa_setup: true },
    config.jwtAccessSecret,
    { algorithm: 'HS256', expiresIn: '30m' }
  );
}

function verifyMfaSetupToken(token) {
  const payload = jwt.verify(token, config.jwtAccessSecret, { algorithms: ['HS256'] });
  if (!payload.mfa_setup) throw new Error('Not an MFA setup token');
  return payload;
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function generateRecoveryCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return [0, 1, 2].map(() =>
    Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
  ).join('-');
}

async function issueTokens(conn, userId, username) {
  const accessToken = signAccessToken({ sub: Number(userId), username });
  const refreshToken = signRefreshToken({ sub: Number(userId), username });
  const decoded = verifyRefreshToken(refreshToken);
  const expiresAt = new Date(decoded.exp * 1000);
  await conn.query(
    'INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)',
    [Number(userId), refreshToken, expiresAt]
  );
  await conn.query('UPDATE setup_users SET last_login = NOW() WHERE id = ?', [Number(userId)]);
  return { accessToken, refreshToken };
}

async function storeRecoveryCodes(conn, userId, codes) {
  await conn.query('DELETE FROM setup_mfa_recovery_codes WHERE user_id = ?', [Number(userId)]);
  for (const code of codes) {
    await conn.query(
      'INSERT INTO setup_mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)',
      [Number(userId), sha256(code)]
    );
  }
}

// ─── Login MFA verification endpoints ────────────────────────────────────────

// POST /auth/mfa/verify-totp
router.post('/mfa/verify-totp',
  body('mfa_session_token').isString().notEmpty(),
  body('code').isString().isLength({ min: 6, max: 8 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    const { mfa_session_token, code } = req.body;
    let conn;
    try {
      const payload = verifyMfaSessionToken(mfa_session_token);
      conn = await pool.getConnection();
      const users = await conn.query(
        'SELECT id, username, totp_secret, totp_enabled FROM setup_users WHERE id = ? AND status = "active" AND account_type = "standard"',
        [payload.sub]
      );
      if (!users.length || !users[0].totp_enabled) {
        conn.release();
        return res.status(400).json({ success: false, message: 'MFA not enabled' });
      }
      const secret = safeDecrypt(users[0].totp_secret);
      const verified = speakeasy.totp.verify({ secret, encoding: 'base32', token: code, window: 1 });
      if (!verified) {
        conn.release();
        return res.status(401).json({ success: false, message: 'Invalid code' });
      }
      const tokens = await issueTokens(conn, users[0].id, users[0].username);
      conn.release();
      res.json({ success: true, ...tokens, user: { id: Number(users[0].id), username: users[0].username } });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA verify-totp error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired session' });
    }
  }
);

// POST /auth/mfa/verify-recovery
router.post('/mfa/verify-recovery',
  body('mfa_session_token').isString().notEmpty(),
  body('code').isString().notEmpty(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    const { mfa_session_token, code } = req.body;
    let conn;
    try {
      const payload = verifyMfaSessionToken(mfa_session_token);
      conn = await pool.getConnection();
      const users = await conn.query(
        'SELECT id, username FROM setup_users WHERE id = ? AND status = "active" AND account_type = "standard"',
        [payload.sub]
      );
      if (!users.length) { conn.release(); return res.status(401).json({ success: false, message: 'Invalid session' }); }
      const codeHash = sha256(code.toUpperCase().replace(/\s/g, ''));
      const rows = await conn.query(
        'SELECT id FROM setup_mfa_recovery_codes WHERE user_id = ? AND code_hash = ? AND used = 0',
        [payload.sub, codeHash]
      );
      if (!rows.length) {
        conn.release();
        return res.status(401).json({ success: false, message: 'Invalid or already used recovery code' });
      }
      await conn.query('UPDATE setup_mfa_recovery_codes SET used = 1 WHERE id = ?', [Number(rows[0].id)]);
      const tokens = await issueTokens(conn, users[0].id, users[0].username);
      conn.release();
      res.json({ success: true, ...tokens, user: { id: Number(users[0].id), username: users[0].username } });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA verify-recovery error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired session' });
    }
  }
);

// POST /auth/mfa/request-email
router.post('/mfa/request-email',
  body('mfa_session_token').isString().notEmpty(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    const { mfa_session_token } = req.body;
    let conn;
    try {
      const payload = verifyMfaSessionToken(mfa_session_token);
      conn = await pool.getConnection();
      const users = await conn.query(
        'SELECT id, username, email, first_name FROM setup_users WHERE id = ? AND status = "active" AND account_type = "standard"',
        [payload.sub]
      );
      if (!users.length) { conn.release(); return res.status(401).json({ success: false, message: 'Invalid session' }); }
      const user = users[0];
      const otp = String(Math.floor(100000 + Math.random() * 900000));
      const codeHash = sha256(otp);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await conn.query('DELETE FROM setup_mfa_email_otp WHERE user_id = ?', [Number(user.id)]);
      await conn.query(
        'INSERT INTO setup_mfa_email_otp (user_id, code_hash, expires_at) VALUES (?, ?, ?)',
        [Number(user.id), codeHash, expiresAt]
      );
      conn.release();
      try {
        await sendEmail({
          to: user.email,
          subject: 'Your login verification code',
          html: `<p>Hello ${user.first_name || user.username},</p><p>Your verification code is: <strong style="font-size:24px;letter-spacing:4px">${otp}</strong></p><p>This code expires in 10 minutes.</p><p>If you did not request this, please contact support immediately.</p>`
        });
      } catch (emailErr) {
        console.error('Failed to send MFA email via SMTP, trying local mail:', emailErr.message);
        try {
          await sendLocalMail(user.email, 'Your login verification code', `Hello ${user.first_name || user.username},\n\nYour verification code is: ${otp}\n\nThis code expires in 10 minutes.\n\nIf you did not request this, please contact support immediately.`);
        } catch (localErr) {
          console.error('Failed to send MFA email via local mail:', localErr.message);
          return res.status(500).json({ success: false, message: 'Failed to send verification email' });
        }
      }
      res.json({ success: true, message: 'Verification code sent to your email' });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA request-email error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired session' });
    }
  }
);

// POST /auth/mfa/verify-email
router.post('/mfa/verify-email',
  body('mfa_session_token').isString().notEmpty(),
  body('code').isString().isLength({ min: 6, max: 6 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    const { mfa_session_token, code } = req.body;
    let conn;
    try {
      const payload = verifyMfaSessionToken(mfa_session_token);
      conn = await pool.getConnection();
      const users = await conn.query(
        'SELECT id, username FROM setup_users WHERE id = ? AND status = "active" AND account_type = "standard"',
        [payload.sub]
      );
      if (!users.length) { conn.release(); return res.status(401).json({ success: false, message: 'Invalid session' }); }
      const codeHash = sha256(code.trim());
      const rows = await conn.query(
        'SELECT id FROM setup_mfa_email_otp WHERE user_id = ? AND code_hash = ? AND used = 0 AND expires_at > NOW()',
        [payload.sub, codeHash]
      );
      if (!rows.length) {
        conn.release();
        return res.status(401).json({ success: false, message: 'Invalid or expired code' });
      }
      await conn.query('UPDATE setup_mfa_email_otp SET used = 1 WHERE id = ?', [Number(rows[0].id)]);
      const tokens = await issueTokens(conn, users[0].id, users[0].username);
      conn.release();
      res.json({ success: true, ...tokens, user: { id: Number(users[0].id), username: users[0].username } });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA verify-email error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired session' });
    }
  }
);

// ─── TOTP enrollment (authenticated users) ───────────────────────────────────

// POST /auth/mfa/setup/init — generate secret, return QR
router.post('/mfa/setup/init', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    const secret = speakeasy.generateSecret({ length: 20, otpauth_url: false });
    secret.otpauth_url = buildOtpauthUrl(secret.base32, req.user.username);
    const secretEnc = encrypt(secret.base32);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await conn.query(
      `INSERT INTO setup_mfa_setup_pending (user_id, secret_enc, expires_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE secret_enc = VALUES(secret_enc), expires_at = VALUES(expires_at)`,
      [req.user.id, secretEnc, expiresAt]
    );
    const qr = await QRCode.toDataURL(secret.otpauth_url);
    conn.release();
    res.json({ success: true, secret: secret.base32, otpauth: secret.otpauth_url, qr });
  } catch (err) {
    if (conn) conn.release();
    console.error('MFA setup/init error:', err);
    res.status(500).json({ success: false, message: 'Failed to initialise MFA setup' });
  }
});

// POST /auth/mfa/setup/confirm — verify code, enable TOTP, return recovery codes
router.post('/mfa/setup/confirm', authenticateToken,
  body('code').isString().isLength({ min: 6, max: 8 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid code format' });
    let conn;
    try {
      conn = await pool.getConnection();
      const rows = await conn.query(
        'SELECT secret_enc FROM setup_mfa_setup_pending WHERE user_id = ? AND expires_at > NOW()',
        [req.user.id]
      );
      if (!rows.length) {
        conn.release();
        return res.status(400).json({ success: false, message: 'No pending MFA setup or session expired. Please restart setup.' });
      }
      const secret = safeDecrypt(rows[0].secret_enc);
      const verified = speakeasy.totp.verify({ secret, encoding: 'base32', token: req.body.code, window: 1 });
      if (!verified) {
        conn.release();
        return res.status(400).json({ success: false, message: 'Invalid code — please check your authenticator app and try again' });
      }
      const secretEnc = encrypt(secret);
      await conn.query('UPDATE setup_users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?', [secretEnc, req.user.id]);
      await conn.query('DELETE FROM setup_mfa_setup_pending WHERE user_id = ?', [req.user.id]);
      const codes = Array.from({ length: 10 }, generateRecoveryCode);
      await storeRecoveryCodes(conn, req.user.id, codes);
      conn.release();
      res.json({ success: true, message: 'MFA enabled', recoveryCodes: codes });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA setup/confirm error:', err);
      res.status(500).json({ success: false, message: 'Failed to confirm MFA setup' });
    }
  }
);

// GET /auth/mfa/setup/status — return current MFA status for the authenticated user
router.get('/mfa/setup/status', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    const users = await conn.query('SELECT totp_enabled FROM setup_users WHERE id = ?', [req.user.id]);
    if (!users.length) { conn.release(); return res.status(404).json({ success: false, message: 'User not found' }); }
    const unusedCodes = await conn.query(
      'SELECT COUNT(*) AS cnt FROM setup_mfa_recovery_codes WHERE user_id = ? AND used = 0',
      [req.user.id]
    );
    conn.release();
    res.json({
      success: true,
      totp_enabled: !!users[0].totp_enabled,
      recovery_codes_remaining: Number(unusedCodes[0].cnt)
    });
  } catch (err) {
    if (conn) conn.release();
    console.error('MFA status error:', err);
    res.status(500).json({ success: false, message: 'Failed to get MFA status' });
  }
});

// POST /auth/mfa/setup/regenerate-recovery — regenerate 10 new recovery codes
router.post('/mfa/setup/regenerate-recovery', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    const users = await conn.query('SELECT totp_enabled FROM setup_users WHERE id = ?', [req.user.id]);
    if (!users.length || !users[0].totp_enabled) {
      conn.release();
      return res.status(400).json({ success: false, message: 'MFA is not enabled' });
    }
    const codes = Array.from({ length: 10 }, generateRecoveryCode);
    await storeRecoveryCodes(conn, req.user.id, codes);
    conn.release();
    res.json({ success: true, recoveryCodes: codes });
  } catch (err) {
    if (conn) conn.release();
    console.error('MFA regenerate-recovery error:', err);
    res.status(500).json({ success: false, message: 'Failed to regenerate recovery codes' });
  }
});

// POST /auth/mfa/disable — disable MFA for the authenticated user
router.post('/mfa/disable', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    await conn.query('UPDATE setup_users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?', [req.user.id]);
    await conn.query('DELETE FROM setup_mfa_recovery_codes WHERE user_id = ?', [req.user.id]);
    conn.release();
    res.json({ success: true, message: 'MFA disabled' });
  } catch (err) {
    if (conn) conn.release();
    console.error('MFA disable error:', err);
    res.status(500).json({ success: false, message: 'Failed to disable MFA' });
  }
});

// ─── Registration-time TOTP setup (no auth — uses mfa_setup_token) ──────────

// POST /auth/mfa/setup/register-init
router.post('/mfa/setup/register-init',
  body('mfa_setup_token').isString().notEmpty(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    let conn;
    try {
      const payload = verifyMfaSetupToken(req.body.mfa_setup_token);
      conn = await pool.getConnection();
      const users = await conn.query('SELECT id, username FROM setup_users WHERE id = ?', [payload.sub]);
      if (!users.length) { conn.release(); return res.status(400).json({ success: false, message: 'User not found' }); }
      // A registration waiting to be merged into a record holds a placeholder: the authenticator shows the real name.
      const claim = await conn.query('SELECT requested_username FROM setup_registration_claims WHERE user_id = ?', [payload.sub]).catch(() => []);
      const user = { id: users[0].id, username: claim.length ? claim[0].requested_username : users[0].username };
      const secret = speakeasy.generateSecret({ length: 20, otpauth_url: false });
      secret.otpauth_url = buildOtpauthUrl(secret.base32, user.username);
      const secretEnc = encrypt(secret.base32);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);
      await conn.query(
        `INSERT INTO setup_mfa_setup_pending (user_id, secret_enc, expires_at)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE secret_enc = VALUES(secret_enc), expires_at = VALUES(expires_at)`,
        [Number(user.id), secretEnc, expiresAt]
      );
      const qr = await QRCode.toDataURL(secret.otpauth_url);
      conn.release();
      res.json({ success: true, secret: secret.base32, otpauth: secret.otpauth_url, qr });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA register-init error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired setup session' });
    }
  }
);

// POST /auth/mfa/setup/register-confirm
router.post('/mfa/setup/register-confirm',
  body('mfa_setup_token').isString().notEmpty(),
  body('code').isString().isLength({ min: 6, max: 8 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, message: 'Invalid input' });
    let conn;
    try {
      const payload = verifyMfaSetupToken(req.body.mfa_setup_token);
      conn = await pool.getConnection();
      const rows = await conn.query(
        'SELECT secret_enc FROM setup_mfa_setup_pending WHERE user_id = ? AND expires_at > NOW()',
        [payload.sub]
      );
      if (!rows.length) {
        conn.release();
        return res.status(400).json({ success: false, message: 'Setup session expired — please restart registration' });
      }
      const secret = safeDecrypt(rows[0].secret_enc);
      const verified = speakeasy.totp.verify({ secret, encoding: 'base32', token: req.body.code, window: 1 });
      if (!verified) {
        conn.release();
        return res.status(400).json({ success: false, message: 'Invalid code — check your authenticator app' });
      }
      const secretEnc = encrypt(secret);
      await conn.query('UPDATE setup_users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?', [secretEnc, payload.sub]);
      await conn.query('DELETE FROM setup_mfa_setup_pending WHERE user_id = ?', [payload.sub]);
      const codes = Array.from({ length: 10 }, generateRecoveryCode);
      await storeRecoveryCodes(conn, payload.sub, codes);
      conn.release();
      res.json({ success: true, message: 'MFA enabled', recoveryCodes: codes });
    } catch (err) {
      if (conn) conn.release();
      console.error('MFA register-confirm error:', err.message);
      res.status(401).json({ success: false, message: 'Invalid or expired setup session' });
    }
  }
);

module.exports = router;
module.exports.signMfaSetupToken = signMfaSetupToken;
