const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { body, param, validationResult } = require('express-validator');
const pool = require('../../config/database');
const { sendEmail, sendLocalMail } = require('../../services/emailService');
const config = require('../../config/app');
const { resetUrl, escapeHtml, linkHtml } = require('../../utils/emailLinks');
const signOutEvents = require('../../services/signOutEvents');

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// POST /auth/reset-password-request
router.post(
  '/reset-password-request',
  body('username').trim().isLength({ min: 1 }).withMessage('username required'),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });

    const { username } = req.body;
    let conn;
    try {
      conn = await pool.getConnection();
      const users = await conn.query('SELECT id, email, first_name, last_name, account_type FROM setup_users WHERE username = ?', [username]);
      // A no-login account has no password to reset: same generic answer (no enumeration), no token, no email.
      if (users.length === 0 || users[0].account_type !== 'standard') {
        // Respond generically to avoid enumeration
        return res.json({ success: true, message: 'If the account exists, a reset link has been sent.' });
      }
      const user = users[0];

      // Create token
      const token = crypto.randomBytes(32).toString('hex');
      const tokenHash = hashToken(token);
      const expiresAt = new Date(Date.now() + 1000 * 60 * 30); // 30 minutes

      await conn.query(
        'INSERT INTO setup_password_resets (user_id, token_hash, expires_at, used) VALUES (?, ?, ?, 0)',
        [user.id, tokenHash, expiresAt]
      );

      const link = resetUrl(token);

      // Try SMTP first, fallback to local mail
      try {
        await sendEmail({
          to: user.email,
          subject: 'Password Reset Request',
          html: `<p>Hello ${escapeHtml(user.first_name)} ${escapeHtml(user.last_name)},</p><p>Use the following link to reset your password. It expires in 30 minutes.</p>${linkHtml('Reset your password', link)}`
        });
      } catch (_) {
        try {
          await sendLocalMail(config.mailAdminEmail, 'Password Reset Request (user copy suppressed)', `User ${username} requested password reset.`);
        } catch (_) {}
      }

      return res.json({ success: true, message: 'If the account exists, a reset link has been sent.' });
    } catch (err) {
      console.error('reset-password-request error:', err);
      return res.json({ success: true, message: 'If the account exists, a reset link has been sent.' });
    } finally {
      if (conn) conn.release();
    }
  }
);

// GET /auth/verify-reset-token/:token
router.get(
  '/verify-reset-token/:token',
  param('token').isLength({ min: 64 }).withMessage('invalid token'),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ valid: false });

    const token = req.params.token;
    const tokenHash = hashToken(token);
    let conn;
    try {
      conn = await pool.getConnection();
      const rows = await conn.query(
        'SELECT id, user_id, expires_at, used FROM setup_password_resets WHERE token_hash = ? ORDER BY id DESC LIMIT 1',
        [tokenHash]
      );
      if (!rows.length) return res.json({ valid: false });
      const rec = rows[0];
      if (rec.used || new Date(rec.expires_at) < new Date()) return res.json({ valid: false });
      return res.json({ valid: true });
    } catch (err) {
      console.error('verify-reset-token error:', err);
      return res.json({ valid: false });
    } finally {
      if (conn) conn.release();
    }
  }
);

// POST /auth/reset-password
router.post(
  '/reset-password',
  body('token').isString().isLength({ min: 64 }),
  body('password').isString().isLength({ min: 8 }).matches(/[A-Z]/).matches(/[a-z]/).matches(/[0-9]/).withMessage('Weak password'),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array(), message: 'Invalid input' });

    const { token, password } = req.body;
    const tokenHash = hashToken(token);
    let conn;
    try {
      conn = await pool.getConnection();
      const rows = await conn.query(
        'SELECT id, user_id, expires_at, used FROM setup_password_resets WHERE token_hash = ? ORDER BY id DESC LIMIT 1',
        [tokenHash]
      );
      if (!rows.length) return res.status(400).json({ success: false, message: 'Invalid token' });
      const rec = rows[0];
      if (rec.used || new Date(rec.expires_at) < new Date()) return res.status(400).json({ success: false, message: 'Token expired or used' });
      // A token issued before the account became no-login must not set a password on it.
      const owner = await conn.query('SELECT account_type FROM setup_users WHERE id = ?', [rec.user_id]);
      if (!owner.length || owner[0].account_type !== 'standard') return res.status(400).json({ success: false, message: 'This account cannot log in, so its password cannot be reset' });

      // Mark used
      await conn.query('UPDATE setup_password_resets SET used = 1 WHERE id = ?', [rec.id]);

      // Update password
      const bcrypt = require('bcrypt');
      const { saltRounds } = require('../../config/app');
      const hashed = await bcrypt.hash(password, saltRounds);
      await conn.query('UPDATE setup_users SET password_hash = ? WHERE id = ?', [hashed, rec.user_id]);
      require('../../services/linuxRegisterService').passwordChanged(rec.user_id);

      // Revoke all refresh tokens for user
      await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE user_id = ?', [rec.user_id]);
      signOutEvents.emit(rec.user_id, 'password_changed');

      return res.json({ success: true, message: 'Password has been reset' });
    } catch (err) {
      console.error('reset-password error:', err);
      return res.status(500).json({ success: false, message: 'Failed to reset password' });
    } finally {
      if (conn) conn.release();
    }
  }
);

module.exports = router;
