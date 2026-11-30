const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const { body } = require('express-validator');
const pool = require('../config/database');
const { sendEmail, sendLocalMail } = require('../services/emailService');
const config = require('../config/app');
const { signAccessToken, signRefreshToken, verifyRefreshToken } = require('../services/jwtService');
const { authenticateToken, VIEW_AS_REAL_ROLE, rolesAllow, USER_LIST_ROLES } = require('../middleware/auth');
const { signMfaSetupToken } = require('../setup/routes/mfaRoutes');
const { canLogin, PASSWORD_RULE } = require('../services/accountsService');
const enforceValidation = require('../middleware/enforceValidation');
const signOutEvents = require('../services/signOutEvents');
const { createRegistration, MergeError } = require('../services/accountMergeService');
const { loginUrl, usersAdminUrl, escapeHtml: esc, linkHtml, linkText } = require('../utils/emailLinks');

// Self-registration doesn't exist in predetermined-mode deployments - accounts
// there come only from install/generate-predetermined-users.js. Checked first,
// before any validation/DB work, on both registration routes below. See
// docs/MFF-Core_predetermined-mode.md.
function blockRegistrationIfPredetermined(req, res, next) {
    if (config.deploymentMode === 'predetermined') {
        return res.status(403).json({ success: false, message: 'Self-registration is disabled on this deployment.' });
    }
    next();
}

// What both registration routes require. The rules only record what is wrong: enforceValidation, last, refuses.
const registrationRules = [
    body('username').isString().trim().isLength({ min: 3, max: 50 }),
    body('password').isString().matches(PASSWORD_RULE),
    body('first_name').isString().trim().notEmpty(),
    body('last_name').isString().trim().notEmpty(),
    body('email').isString().trim().isEmail(),
    enforceValidation({
        username: 'The username must be 3 to 50 characters.',
        password: 'The password needs at least 8 characters with an uppercase letter, a lowercase letter and a digit.',
        first_name: 'Enter your first name.',
        last_name: 'Enter your last name.',
        email: 'Enter a valid email address.'
    })
];

const matchNote = (record) => `This registration matches the existing no-login record #${record.id} (${record.username}). `
    + 'Use "Approve & merge" so that record becomes the login account.';

/**
 * @route POST /register-smtp
 * @desc Register a new user with SMTP email notification
 * @access Public
 */
router.post('/register-smtp',
    blockRegistrationIfPredetermined,
    registrationRules,
    async (req, res) => {
    const {
        username, password, first_name, last_name, email,
        university, company, faculty, institute, building, room,
        phone_number, profile_link, photo_link, linkedin_link,
        group_website
    } = req.body;

    // Validate required fields
    if (!username || !password || !first_name || !last_name || !email) {
        return res.status(400).json({
            success: false,
            message: 'Required fields are missing'
        });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, config.saltRounds);
        // Refuses a username / email of a login account. One held by a no-login record is accepted: the registration
        // waits, linked to that record, for an administrator to approve and merge it (accountMergeService.js).
        const { userId, matched } = await createRegistration(pool, req.body, hashedPassword);
        const mfaSetupToken = signMfaSetupToken(userId);

        // The registration is saved from here on, so a mail problem must not report a failure (a second try would be
        // refused as already waiting).
        let conn;
        try {
            conn = await pool.getConnection();

            // Send confirmation email to the user via SMTP
            await sendEmail({
                to: email,
                subject: 'Registration Received - User Management System',
                html: `
                <p>Hello ${esc(first_name)} ${esc(last_name)},</p>
                <p>Thank you for registering with the User Management System. Your registration has been received and is pending approval by an administrator.</p>
                <p>Registration details:</p>
                <ul>
                    <li><strong>Username:</strong> ${esc(username)}</li>
                </ul>
                <p>You will receive another email once your registration has been approved and a role has been assigned.</p>
                <p>If you have any questions, please contact support.</p>
                ${linkHtml('Go to the login page', loginUrl())}
            `
            });

            // Get user management recipients from preferences
            const prefs = await conn.query(`
            SELECT user_management_user_ids FROM setup_user_preferences LIMIT 1
        `);

            if (prefs.length > 0 && prefs[0].user_management_user_ids) {
                const userIds = prefs[0].user_management_user_ids.split(',').filter(id => id);
                if (userIds.length > 0) {
                    // Get emails of user management recipients
                    const recipients = await conn.query(`
                    SELECT email, first_name, last_name FROM setup_users WHERE id IN (${userIds.map(() => '?').join(',')})
                `, userIds);

                    // Send notification to each recipient
                    for (const recipient of recipients) {
                        await sendEmail({
                            to: recipient.email,
                            subject: 'New User Registration - Action Required',
                            html: `
                            <p>Hello ${esc(recipient.first_name)} ${esc(recipient.last_name)},</p>
                            <p>A new user has registered and is awaiting approval:</p>
                            <ul>
                                <li><strong>Name:</strong> ${esc(first_name)} ${esc(last_name)}</li>
                                <li><strong>Username:</strong> ${esc(username)}</li>
                                <li><strong>Email:</strong> ${esc(email)}</li>
                                <li><strong>University:</strong> ${esc(university || 'N/A')}</li>
                                <li><strong>Company:</strong> ${esc(company || 'N/A')}</li>
                                <li><strong>Faculty:</strong> ${esc(faculty || 'N/A')}</li>
                            </ul>
                            ${matched ? `<p><strong>${esc(matchNote(matched))}</strong></p>` : ''}
                            <p>Please log in to the system to review, assign a role, and approve/reject this registration.</p>
                            ${linkHtml('Review pending registrations', usersAdminUrl())}
                        `
                        });
                    }
                }
            }
        } catch (mailErr) {
            console.error('Registration saved, but a notification e-mail failed:', mailErr.message);
        } finally {
            if (conn) conn.release();
        }
        res.json({
            success: true,
            message: 'Registration successful. Your account will be reviewed by an administrator.',
            mfaSetupToken
        });
    } catch (err) {
        if (err instanceof MergeError) return res.status(err.status).json({ success: false, message: err.message });
        console.error('Registration error:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to register. Please try again.'
        });
    }
});

/**
 * @route POST /register-mail
 * @desc Register a new user with local mail notification
 * @access Public
 */
router.post('/register-mail',
    blockRegistrationIfPredetermined,
    registrationRules,
    async (req, res) => {
    const {
        username, password, first_name, last_name, email,
        university, company, faculty, institute, building, room,
        phone_number, profile_link, photo_link, linkedin_link,
        group_website
    } = req.body;

    // Validate required fields
    if (!username || !password || !first_name || !last_name || !email) {
        return res.status(400).json({
            success: false,
            message: 'Required fields are missing'
        });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, config.saltRounds);
        // Refuses a username / email of a login account. One held by a no-login record is accepted: the registration
        // waits, linked to that record, for an administrator to approve and merge it (accountMergeService.js).
        const { userId, matched } = await createRegistration(pool, req.body, hashedPassword);
        const mfaSetupToken = signMfaSetupToken(userId);

        // The registration is saved from here on, so a mail problem must not report a failure (a second try would be
        // refused as already waiting).
        let conn;
        try {
            conn = await pool.getConnection();

            // Send confirmation email to the user
            const userEmailBody = `Hello ${first_name} ${last_name},

Thank you for registering with the User Management System. Your registration has been received and is pending approval by an administrator.

Registration details:
- Username: ${username}

You will receive another email once your registration has been approved and a role has been assigned.

If you have any questions, please contact support.
${linkText('Login page', loginUrl())}`;

            await sendLocalMail(email, 'Registration Received - User Management System', userEmailBody);

            // Get user management recipients from preferences
            const prefs = await conn.query(`
            SELECT user_management_user_ids FROM setup_user_preferences LIMIT 1
        `);

            let adminEmails = [config.mailAdminEmail]; // Default fallback

            if (prefs.length > 0 && prefs[0].user_management_user_ids) {
                const userIds = prefs[0].user_management_user_ids.split(',').filter(id => id);
                if (userIds.length > 0) {
                    // Get emails of user management recipients
                    const recipients = await conn.query(`
                    SELECT email FROM setup_users WHERE id IN (${userIds.map(() => '?').join(',')})
                `, userIds);
                    adminEmails = recipients.map(r => r.email);
                }
            }

            // Send notification via local mail to all user management recipients
            const emailBody = `New user registration received:

Username: ${username}
Name: ${first_name} ${last_name}
Email: ${email}
University: ${university || 'Not provided'}
User ID: ${userId}
${matched ? `\n${matchNote(matched)}\n` : ''}
Please log in to the system to review, assign a role, and approve/reject this registration.
${linkText('Review pending registrations', usersAdminUrl())}`;

            for (const adminEmail of adminEmails) {
                await sendLocalMail(adminEmail, 'New User Registration - Action Required', emailBody);
            }
        } catch (mailErr) {
            console.error('Registration saved, but a notification e-mail failed:', mailErr.message);
        } finally {
            if (conn) conn.release();
        }
        res.json({
            success: true,
            message: 'Registration successful. Your account will be reviewed by an administrator.',
            mfaSetupToken
        });
    } catch (err) {
        if (err instanceof MergeError) return res.status(err.status).json({ success: false, message: err.message });
        console.error('Registration error:', err);
        res.status(500).json({
            success: false,
            message: 'Failed to register. Please try again.'
        });
    }
});

/**
 * @route POST /login
 * @desc Authenticate user and get JWT access + refresh tokens
 * @access Public
 */
router.post('/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({
            success: false,
            message: 'Username and password are required'
        });
    }

    try {
        const conn = await pool.getConnection();
        const users = await conn.query(
            'SELECT id, username, password_hash, status, account_type, totp_enabled FROM setup_users WHERE username = ?',
            [username]
        );

        if (users.length === 0) {
            conn.release();
            return res.status(401).json({ success: false, message: 'Invalid credentials' });
        }

        const user = users[0];

        if (user.account_type !== 'standard') {
            // Someone who registered with this record's username and is waiting for approval gets the usual "not
            // active" answer, like any other registration that is waiting.
            const waiting = await conn.query('SELECT 1 FROM setup_registration_claims WHERE requested_username = ?', [username])
                .catch(() => []);
            conn.release();
            return res.status(401).json({ success: false, message: waiting.length
                ? 'Account is not active. Please contact an administrator.'
                : 'This account cannot be used to log in. Please contact an administrator.' });
        }
        if (user.status !== 'active') {
            conn.release();
            return res.status(401).json({ success: false, message: 'Account is not active. Please contact an administrator.' });
        }

        const isMatch = await bcrypt.compare(password, user.password_hash);
        if (!isMatch) {
            conn.release();
            return res.status(401).json({ success: false, message: 'Invalid credentials' });
        }

        // If TOTP is enabled, return an MFA challenge instead of tokens
        if (user.totp_enabled) {
            conn.release();
            const jwt = require('jsonwebtoken');
            const mfaSessionToken = jwt.sign(
                { sub: Number(user.id), username: user.username, mfa_pending: true },
                config.jwtAccessSecret,
                { algorithm: 'HS256', expiresIn: '10m' }
            );
            return res.json({ success: true, mfa_required: true, mfa_session_token: mfaSessionToken });
        }

        // Create tokens
        const accessToken = signAccessToken({ sub: user.id, username: user.username });
        const refreshToken = signRefreshToken({ sub: user.id, username: user.username });

        // Store refresh token
        const decoded = verifyRefreshToken(refreshToken);
        const expiresAt = new Date(decoded.exp * 1000);
        await conn.query(
            'INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)',
            [user.id, refreshToken, expiresAt]
        );

        // Update last login timestamp
        await conn.query('UPDATE setup_users SET last_login = NOW() WHERE id = ?', [user.id]);

        conn.release();
        res.json({
            success: true,
            accessToken,
            refreshToken,
            user: { id: user.id, username: user.username }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ success: false, message: 'Server error during login' });
    }
});

// A refresh token that has expired: if core issued it and nothing had ended it yet, it is ended now (once).
async function endExpiredSignIn(refreshToken) {
    let conn;
    try {
        conn = await pool.getConnection();
        const rows = await conn.query('SELECT id, user_id, revoked FROM core_refresh_tokens WHERE token = ? LIMIT 1', [refreshToken]);
        if (!rows.length || rows[0].revoked) return;
        await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE id = ?', [rows[0].id]);
        signOutEvents.emit(rows[0].user_id, 'expired');
    } catch (err) {
        console.error('Could not end an expired sign-in:', err.message);
    } finally {
        if (conn) conn.release();
    }
}

/**
 * @route POST /refresh
 * @desc Refresh access token using refresh token (rotation supported)
 * @access Public
 */
router.post('/refresh', async (req, res) => {
    const { refreshToken } = req.body;
    if (!refreshToken) {
        return res.status(400).json({ success: false, message: 'refreshToken is required' });
    }

    try {
        const payload = verifyRefreshToken(refreshToken);
        const conn = await pool.getConnection();

        // Ensure token exists and not revoked/expired
        const rows = await conn.query(
            'SELECT id, user_id, revoked, expires_at FROM core_refresh_tokens WHERE token = ? LIMIT 1',
            [refreshToken]
        );
        if (rows.length === 0) {
            conn.release();
            return res.status(401).json({ success: false, message: 'Invalid refresh token' });
        }
        const record = rows[0];
        if (record.revoked || new Date(record.expires_at) < new Date()) {
            // A sign-in that ran out. (A revoked one was reported when it was revoked, or was simply replaced by a renewal.)
            if (!record.revoked) {
                await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE id = ?', [record.id]);
                signOutEvents.emit(record.user_id, 'expired');
            }
            conn.release();
            return res.status(401).json({ success: false, message: 'Refresh token expired or revoked' });
        }

        // The account must still be allowed to log in (an admin may have deactivated it or made it no-login since)
        const accounts = await conn.query('SELECT status, account_type FROM setup_users WHERE id = ?', [record.user_id]);
        if (!accounts.length || !canLogin(accounts[0])) {
            await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE id = ?', [record.id]);
            conn.release();
            signOutEvents.emit(record.user_id, 'deactivated');
            return res.status(401).json({ success: false, message: 'Account is not allowed to log in' });
        }

        // Rotate: revoke old token
        await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE id = ?', [record.id]);

        // Issue new pair
        const accessToken = signAccessToken({ sub: record.user_id, username: payload.username });
        const newRefreshToken = signRefreshToken({ sub: record.user_id, username: payload.username });
        const decodedNew = verifyRefreshToken(newRefreshToken);
        const expiresAt = new Date(decodedNew.exp * 1000);
        await conn.query(
            'INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)',
            [record.user_id, newRefreshToken, expiresAt]
        );

        conn.release();
        res.json({ success: true, accessToken, refreshToken: newRefreshToken });
    } catch (err) {
        // An expired token never gets past verifyRefreshToken: it is still a sign-in that has ended.
        if (err && err.name === 'TokenExpiredError') await endExpiredSignIn(refreshToken);
        console.error('Refresh error:', err);
        return res.status(401).json({ success: false, message: 'Invalid or expired refresh token' });
    }
});

/**
 * @route POST /logout
 * @desc Revoke the provided refresh token (logout)
 * @access Public
 */
router.post('/logout', async (req, res) => {
    const { refreshToken } = req.body;
    if (!refreshToken) {
        return res.status(400).json({ success: false, message: 'refreshToken is required' });
    }
    try {
        const conn = await pool.getConnection();
        // Who is signing out comes from the stored refresh token itself, so it works after the access token has expired.
        const owner = await conn.query('SELECT user_id FROM core_refresh_tokens WHERE token = ? LIMIT 1', [refreshToken]);
        await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE token = ?', [refreshToken]);
        conn.release();
        if (owner && owner.length) signOutEvents.emit(owner[0].user_id, 'logout');
        res.json({ success: true, message: 'Logged out' });
    } catch (err) {
        console.error('Logout error:', err);
        res.status(500).json({ success: false, message: 'Server error during logout' });
    }
});

/**
 * @route GET /auth/me
 * @desc Return current user info and roles based on access token
 * @access Protected
 */
router.get('/me', authenticateToken, async (req, res) => {
  let conn;
  try {
    conn = await pool.getConnection();
    // Select only columns guaranteed by baseline schema to avoid 500s on older DBs
    const users = await conn.query(
      'SELECT id, username, first_name, last_name, email, status, totp_enabled FROM setup_users WHERE id = ? LIMIT 1',
      [req.user.id]
    );
    if (!users.length) {
      conn.release();
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    conn.release();
    // can_list_users sits on `user` so it travels wherever the frontend keeps the signed-in (or viewed) user.
    const user = { ...users[0], can_list_users: rolesAllow(req.user.roles, USER_LIST_ROLES) };
    res.json({ success: true, user, roles: (req.user.roles || []).map(role => ({ role })) });
  } catch (err) {
    if (conn) try { conn.release(); } catch (_) {}
    // eslint-disable-next-line no-console
    console.error('auth/me error:', err && err.message ? err.message : err);
    res.status(500).json({ success: false, message: 'Failed to load profile' });
  }
});

/**
 * @route POST /view-as
 * @desc Developer tool: mint a short-lived access token that makes every API call behave exactly
 *       as if the chosen user (body.userId) or role (body.role) had logged in. The token is used in
 *       place of the developer's own for the length of the preview; see middleware/auth.js. Read-only.
 * @access Developers only (the real developer role, never the superuser bypass)
 */
router.post('/view-as', authenticateToken, async (req, res) => {
  if (req.user.viewAs || !(req.user.roles || []).includes(VIEW_AS_REAL_ROLE)) {
    return res.status(403).json({ success: false, message: 'Only a developer can view as another user or role' });
  }
  const { userId, role } = req.body || {};
  const hasUser = userId !== undefined && userId !== null && userId !== '';
  const hasRole = typeof role === 'string' && role !== '';
  if (hasUser === hasRole) {
    return res.status(400).json({ success: false, message: 'Send exactly one of userId or role' });
  }
  let conn;
  try {
    conn = await pool.getConnection();
    let claim;
    if (hasUser) {
      const id = Number(userId);
      const rows = Number.isInteger(id) ? await conn.query('SELECT id FROM setup_users WHERE id = ? LIMIT 1', [id]) : [];
      if (!rows.length) return res.status(404).json({ success: false, message: 'User not found' });
      claim = { userId: id };
    } else {
      const rows = await conn.query('SELECT id FROM setup_roles WHERE role = ? LIMIT 1', [role]);
      if (!rows.length) return res.status(404).json({ success: false, message: 'Role not found' });
      claim = { role };
    }
    const accessToken = signAccessToken({ sub: req.user.id, username: req.user.username, viewAs: claim });
    res.json({ success: true, accessToken });
  } catch (err) {
    console.error('auth/view-as error:', err && err.message ? err.message : err);
    res.status(500).json({ success: false, message: 'Failed to start view-as' });
  } finally {
    if (conn) { try { conn.release(); } catch (_) {} }
  }
});

module.exports = router;
