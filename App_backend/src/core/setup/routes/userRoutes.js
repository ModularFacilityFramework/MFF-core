const express = require('express');
const router = express.Router();
const pool = require('../../config/database');
const { authenticateToken, checkRole, USER_LIST_ROLES } = require('../../middleware/auth');
const { sendEmail } = require('../../services/emailService');
const cache = require('../../services/cache');
const { ensureDefaultRole, setUserRole } = require('../../services/rolesService');
const { loginUrl, escapeHtml, linkHtml, resetUrl } = require('../../utils/emailLinks');
const { listJobPositions } = require('../../services/jobPositionsService');
const { ACCOUNT_TYPES, STATUSES, NO_LOGIN_HASH, PASSWORD_RULE, normalizeNoLoginInput, NO_LOGIN_OPTIONAL_FIELDS } = require('../../services/accountsService');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const appConfig = require('../../config/app');
const accountMerge = require('../../services/accountMergeService');
const signOutEvents = require('../../services/signOutEvents');
const { guardDeveloperAccount } = require('../../services/developerAccounts');
const { lookupLinuxAccount } = require('../../services/linuxAccountService');
const reservedNames = require('../../services/reservedNames');
const usernameChange = require('../../services/usernameChange');

// Every route here that changes the account named by ":id". Only a developer passes for a developer's account.
// (Approve & merge makes the same refusal in accountMergeService, where it knows both accounts.)
const changesAccount = [authenticateToken, checkRole(['developer', 'administrator']), guardDeveloperAccount(pool)];

// GET /users - Get all users (admin/developer) with optional pagination, sorting, filtering
router.get('/', authenticateToken, checkRole(USER_LIST_ROLES), async (req, res) => {
    const page = parseInt(req.query.page, 10) || null;
    const limit = parseInt(req.query.limit, 10) || 25;
    const offset = page ? (page - 1) * limit : 0;
    // Default order: by name (first name, last name, username), like every list of people. 'id' etc. stay available.
    const sortBy = (req.query.sortBy || 'name').toLowerCase();
    const sortDir = (req.query.sortDir || 'asc').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
    const search = (req.query.search || '').trim();

    // Whitelist columns for ORDER BY
    const sortable = new Set(['name','id','username','email','status','created_at','last_login','first_name','last_name']);
    const orderColumn = sortable.has(sortBy) ? sortBy : 'name';

    // Cache only for the default unpaginated, no-search request sorted by id ASC
    const cacheKey = !page && !search && orderColumn === 'name' && sortDir === 'ASC' ? 'users:all:default' : null;
    if (cacheKey) {
        const cached = cache.get(cacheKey);
        if (cached) return res.json(cached);
    }

    let conn;
    try {
        conn = await pool.getConnection();

        // Build WHERE for search
        const whereClauses = [];
        const params = [];
        if (search) {
            whereClauses.push(`(u.username LIKE ? OR u.email LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ?)`);
            const q = `%${search}%`;
            params.push(q, q, q, q);
        }
        const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

        // If paginated, get total first
        let total = null;
        if (page) {
            const totalRows = await conn.query(`SELECT COUNT(*) as cnt FROM setup_users u ${whereSql}`, params);
            total = Number(totalRows[0].cnt);
        }

        // Fetch users list
        const usersSql = `
            SELECT u.id, u.username, u.first_name, u.last_name, u.email,
                   u.university, u.company, u.faculty, u.institute,
                   u.building, u.room, u.phone_number, u.profile_link,
                   u.photo_link, u.linkedin_link, u.group_website,
                   u.status, u.account_type, u.registration_pending, u.created_at, u.last_login, u.notes, u.group_id,
                   u.workspace_storage_enabled, u.job_position_id,
                   g.group_name, jp.name AS job_position,
                   c.requested_username, c.requested_email, c.target_user_id AS merge_target_id, t.username AS merge_target_username
            FROM setup_users u
            LEFT JOIN setup_groups g ON u.group_id = g.id
            LEFT JOIN setup_job_positions jp ON u.job_position_id = jp.id
            LEFT JOIN setup_registration_claims c ON c.user_id = u.id
            LEFT JOIN setup_users t ON t.id = c.target_user_id
            ${whereSql}
            ORDER BY ${orderColumn === 'name'
                ? `u.first_name ${sortDir}, u.last_name ${sortDir}, u.username ${sortDir}`
                : `u.${orderColumn} ${sortDir}`}
            ${page ? 'LIMIT ? OFFSET ?' : ''}
        `;
        const usersParams = page ? [...params, limit, offset] : params;
        const users = await conn.query(usersSql, usersParams);

        // Fetch all roles in a single query to avoid N+1
        let rolesByUser = {};
        if (users.length) {
            const ids = users.map(u => u.id);
            const placeholders = ids.map(() => '?').join(',');
            const roleRows = await conn.query(
                `SELECT ur.user_id, r.role FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id WHERE ur.user_id IN (${placeholders})`,
                ids
            );
            rolesByUser = roleRows.reduce((acc, r) => {
                if (!acc[r.user_id]) acc[r.user_id] = [];
                acc[r.user_id].push({ role: r.role });
                return acc;
            }, {});
        }

        for (const user of users) {
            user.roles = rolesByUser[user.id] || [];
        }

        if (page) {
            const pages = Math.ceil(total / limit) || 1;
            return res.json({ success: true, items: users, total, page, pages, limit });
        }

        // Legacy response shape when not paginated
        const payload = { success: true, users };
        if (cacheKey) try { cache.set(cacheKey, payload, 30000); } catch (_) {}
        res.json(payload);
    } catch (err) {
        console.error('Error fetching users:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch users', error: err.message });
    } finally {
        if (conn) conn.release();
    }
});

// GET /users/job-positions - the job positions a user can hold (the select in the Users form). Registered
// before /:id so "job-positions" is never read as a user id.
router.get('/job-positions', authenticateToken, async (req, res) => {
    try {
        res.json({ success: true, jobPositions: await listJobPositions(pool) });
    } catch (err) {
        console.error('Error fetching job positions:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch job positions' });
    }
});

// ── approve & merge ────────────────────────────────────────────────────────
// A registration is merged INTO an existing no-login record: preview first (everything that will change, plus a
// fingerprint), then apply with that fingerprint. See services/accountMergeService.js.
const mergeAdmins = [authenticateToken, checkRole(['developer', 'administrator'])];

// The facility's own list of user names to refuse, on top of the server's system accounts (services/reservedNames.js).
const blockedNames = (what, fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (err) {
        console.error(`Blocked user names: ${what} failed:`, err);
        res.status(500).json({ message: `Could not ${what}` });
    }
};
router.get('/blocked-names', ...mergeAdmins, blockedNames('load the blocked names', async (req, res) => {
    res.json({ names: await reservedNames.listBlocked(pool) });
}));
router.post('/blocked-names', ...mergeAdmins, blockedNames('block the name', async (req, res) => {
    const result = await reservedNames.addBlocked(pool, req.body && req.body.username, req.user.username);
    if (result.error) return res.status(result.status).json({ message: result.error });
    res.status(201).json({ username: result.username });
}));
router.delete('/blocked-names/:name', ...mergeAdmins, blockedNames('remove the name', async (req, res) => {
    if (!await reservedNames.removeBlocked(pool, req.params.name)) return res.status(404).json({ message: 'That name is not on the list' });
    res.json({ success: true });
}));

// For whoever approves registrations: does the server have a Linux account with each of these people's user names?
// Asked by MFF user id only (?ids=3,4), never by a name of the caller's choosing. A registration that matched a record
// is looked up under the user name it asked for. -> { accounts: { <id>: { username, status, account?, full_name?, system?, refused? } } }
const MAX_LINUX_LOOKUPS = 500;
router.get('/linux-accounts', ...mergeAdmins, async (req, res) => {
    const ids = [...new Set(String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        .slice(0, MAX_LINUX_LOOKUPS);
    if (!ids.length) return res.json({ accounts: {} });
    try {
        const rows = await pool.query(
            `SELECT u.id, COALESCE(c.requested_username, u.username) AS username
               FROM setup_users u LEFT JOIN setup_registration_claims c ON c.user_id = u.id
              WHERE u.id IN (${ids.map(() => '?').join(',')})`, ids);
        const accounts = {};
        for (let i = 0; i < rows.length; i += 8) {   // a few at a time
            await Promise.all(rows.slice(i, i + 8).map(async (row) => {
                const entry = { username: row.username, ...await lookupLinuxAccount(row.username) };
                // why this name would be refused, if it would ('unchecked' is what status 'unknown' already says)
                const refused = await reservedNames.refusedName(pool, row.username);
                if (refused && refused.reason !== 'unchecked') entry.refused = refused.reason;
                accounts[row.id] = entry;
            }));
        }
        res.json({ accounts });
    } catch (err) {
        console.error('Linux account lookup failed:', err);
        res.status(500).json({ message: 'Could not check the Linux accounts' });
    }
});

async function workspaceHasFiles(userId) {
    if (!process.env.WORKSPACE_BASE_DIR) return false;
    try {
        return (await fs.promises.readdir(path.join(process.env.WORKSPACE_BASE_DIR, String(userId)))).length > 0;
    } catch (_) {
        return false;
    }
}

const mergeRoute = (what, fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (err) {
        if (err instanceof accountMerge.MergeError) {
            return res.status(err.status).json({ success: false, message: err.message, blockers: err.blockers, stale: err.stale });
        }
        console.error(`Error: ${what}:`, err);
        res.status(500).json({ success: false, message: `Failed to ${what}. Nothing was changed.` });
    }
};

const mergeOptions = (req) => ({
    sourceId: Number(req.params.id),
    targetId: Number(req.body && req.body.target_id),
    choices: (req.body && req.body.choices) || {},
    fingerprint: req.body && req.body.fingerprint,
    admin: { id: req.user.id, username: req.user.username, roles: req.user.roles || [] },
    workspaceHasFiles
});

router.get('/merge-log', ...mergeAdmins, mergeRoute('read the merge log', async (req, res) => {
    res.json({ success: true, entries: await accountMerge.listMergeLog(pool) });
}));

router.get('/:id/merge-candidates', ...mergeAdmins, mergeRoute('look for matching records', async (req, res) => {
    res.json({ success: true, ...(await accountMerge.mergeCandidates(pool, Number(req.params.id))) });
}));

router.post('/:id/merge-preview', ...mergeAdmins, mergeRoute('preview the merge', async (req, res) => {
    res.json({ success: true, plan: await accountMerge.previewMerge(pool, mergeOptions(req)) });
}));

router.post('/:id/merge', ...mergeAdmins, mergeRoute('merge the accounts', async (req, res) => {
    const done = await accountMerge.applyMerge(pool, mergeOptions(req));
    try { cache.del('users:all:default'); cache.del('groups:all'); } catch (_) {}
    // Sent only to the address the record now has (the one the administrator chose to keep).
    let emailed = true;
    try {
        await sendEmail({
            to: done.email,
            subject: 'Account Activated - User Management System',
            html: `
                <p>Hello ${escapeHtml(done.first_name)} ${escapeHtml(done.last_name)},</p>
                <p>Your registration has been approved. Log in with the username <strong>${escapeHtml(done.username)}</strong>
                   and the password you chose when you registered.</p>
                ${linkHtml('Log in', loginUrl())}
            `
        });
    } catch (emailErr) {
        emailed = false;
        console.error('Merged, but the approval e-mail failed:', emailErr.message);
    }
    res.json({ success: true, id: done.targetId, username: done.username, emailed, message: `Approved: ${done.username} can now log in.` });
}));

// GET /users/:id - Get user by ID (admin or self)
router.get('/:id', authenticateToken, async (req, res) => {
    const userId = parseInt(req.params.id);
    
    // Check if user is requesting their own info or is admin/developer - same
    // two roles every other action in this file (PUT/DELETE) already allows.
    if (req.user.id !== userId) {
        const roles = req.user.roles || [];
        const isAdminOrDeveloper = roles.includes('administrator') || roles.includes('developer');
        if (!isAdminOrDeveloper) {
            return res.status(403).json({
                success: false,
                message: 'Unauthorized to access this user information'
            });
        }
    }

    let conn;
    try {
        conn = await pool.getConnection();
        const users = await conn.query(`
            SELECT u.id, u.username, u.first_name, u.last_name, u.email,
                   u.university, u.company, u.faculty, u.institute,
                   u.building, u.room, u.phone_number, u.profile_link,
                   u.photo_link, u.linkedin_link, u.group_website,
                   u.status, u.account_type, u.registration_pending, u.created_at, u.last_login, u.notes, u.group_id,
                   u.workspace_storage_enabled,
                   g.group_name
            FROM setup_users u
            LEFT JOIN setup_groups g ON u.group_id = g.id
            WHERE u.id = ?
        `, [userId]);

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'User not found'
            });
        }

        const user = users[0];

        // Get roles for the user
        const roles = await conn.query(`
            SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON ur.role_id = r.id WHERE ur.user_id = ?
        `, [userId]);

        user.roles = roles.map(r => r.role);

        res.json({
            success: true,
            user
        });
    } catch (err) {
        console.error(`Error fetching user ${userId}:`, err);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch user',
            error: err.message
        });
    } finally {
        if (conn) conn.release();
    }
});

// PUT /users/:id - Update user information
// POST /users/no-login - create a record-only person (PhD student, supervisor, PI ...): a name, an email and
// optionally a group, who has no password, cannot sign in or reset a password, and is NEVER emailed (nothing is
// sent here). Stored exactly like the migrated no-login users: account_type 'no_login', password_hash
// '!no_login', registration_pending 0, no MFA, the default role row, status active unless an admin says otherwise.
// Later turned into a login user from the edit form (Account type -> Standard + a password) - see PUT /:id.
router.post('/no-login', authenticateToken, checkRole(['developer', 'administrator']), async (req, res) => {
    const { error, value } = normalizeNoLoginInput(req.body);
    if (error) return res.status(400).json({ success: false, message: error });

    let conn;
    try {
        const refused = await reservedNames.refusedName(pool, value.username);
        if (refused) return res.status(refused.status).json({ success: false, message: refused.message });
        conn = await pool.getConnection();
        if ((await conn.query('SELECT id FROM setup_users WHERE username = ?', [value.username])).length > 0) {
            return res.status(409).json({ success: false, message: 'Username already exists' });
        }
        if ((await conn.query('SELECT id FROM setup_users WHERE email = ?', [value.email])).length > 0) {
            return res.status(409).json({ success: false, message: 'A user with this email already exists' });
        }
        if (value.group_id !== null && (await conn.query('SELECT id FROM setup_groups WHERE id = ?', [value.group_id])).length === 0) {
            return res.status(400).json({ success: false, message: 'Unknown group' });
        }
        if (value.job_position_id !== null && (await conn.query('SELECT id FROM setup_job_positions WHERE id = ?', [value.job_position_id])).length === 0) {
            return res.status(400).json({ success: false, message: 'Unknown job position' });
        }

        const cols = ['username', 'first_name', 'last_name', 'email', 'status', 'group_id', 'job_position_id', ...NO_LOGIN_OPTIONAL_FIELDS];
        const result = await conn.query(
            `INSERT INTO setup_users (${cols.join(', ')}, password_hash, account_type, registration_pending, totp_enabled)
             VALUES (${cols.map(() => '?').join(', ')}, ?, 'no_login', 0, 0)`,
            [...cols.map((c) => value[c]), NO_LOGIN_HASH]
        );
        const id = Number(result.insertId);
        await ensureDefaultRole(conn, id);
        try { cache.del('users:all:default'); } catch (_) {}
        res.status(201).json({ success: true, id, message: 'No-login user created' });
    } catch (err) {
        if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
            return res.status(409).json({ success: false, message: 'Username or email already exists' });
        }
        console.error('Error creating no-login user:', err);
        res.status(500).json({ success: false, message: 'Failed to create the user' });
    } finally {
        if (conn) conn.release();
    }
});

router.put('/:id', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);
    const { first_name, last_name, email, university, company, faculty, institute,
            building, room, phone_number, profile_link, photo_link, linkedin_link,
            group_website, group_id, job_position_id, status, role, account_type, password, username } = req.body;

    if (username !== undefined && (typeof username !== 'string' || !username.trim())) {
        return res.status(400).json({ success: false, message: usernameChange.RULE_MESSAGE });
    }
    if (status !== undefined && !STATUSES.includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid status. Must be "active" or "inactive"' });
    }
    if (account_type !== undefined && !ACCOUNT_TYPES.includes(account_type)) {
        return res.status(400).json({ success: false, message: 'Invalid account type. Must be "standard" or "no_login"' });
    }

    let conn;
    try {
        conn = await pool.getConnection();

        // A new user name (the form always sends one: only a different one is a rename). Everything that could refuse
        // it is asked before anything is written; the name itself is changed last.
        let rename = null;
        if (username !== undefined) {
            const [stored] = await conn.query('SELECT username FROM setup_users WHERE id = ?', [userId]);
            if (!stored) return res.status(404).json({ success: false, message: 'User not found' });
            if (username !== stored.username && username.trim() !== stored.username) {
                rename = { userId, from: stored.username, to: username.trim(), by: { id: req.user.id, username: req.user.username } };
                const refused = await usernameChange.problem(conn, rename);
                if (refused) return res.status(refused.status).json({ success: false, message: refused.message });
            }
        }

        // A system or blocked name never becomes a usable login account. Other changes to such an account still save.
        // (a new name has just been checked: the old one no longer matters)
        if (!rename && (status === 'active' || account_type === 'standard')) {
            const now = (await conn.query('SELECT account_type, status, registration_pending FROM setup_users WHERE id = ?', [userId]))[0];
            const type = account_type || (now && now.account_type);
            const becomesLogin = !!now && type === 'standard'
                && (now.account_type !== 'standard' || (status === 'active' && (now.status !== 'active' || !!now.registration_pending)));
            const refused = becomesLogin && await reservedNames.refusedAccount(conn, userId);
            if (refused) return res.status(refused.status).json({ success: false, message: refused.message });
        }

        // A registration matched to a record cannot become an account of its own (see POST /:id/merge).
        if (status === 'active' || account_type === 'no_login') await accountMerge.releaseClaim(conn, userId);

        // Account type: standard (can log in) or no_login (a contact that never logs in). Status is independent.
        // no_login -> standard needs a password set right now (the account has none); standard -> no_login makes
        // the password unusable and signs the account out everywhere.
        let accountUpdate = null;
        if (account_type !== undefined) {
            const current = await conn.query('SELECT account_type FROM setup_users WHERE id = ?', [userId]);
            if (current.length === 0) return res.status(404).json({ success: false, message: 'User not found' });
            if (current[0].account_type !== account_type) {
                if (account_type === 'standard') {
                    if (typeof password !== 'string' || !PASSWORD_RULE.test(password)) {
                        return res.status(400).json({
                            success: false,
                            message: 'Turning a no-login account into a login account needs a password (at least 8 characters with an uppercase letter, a lowercase letter and a digit).'
                        });
                    }
                    accountUpdate = { type: 'standard', hash: await bcrypt.hash(password, appConfig.saltRounds) };
                } else {
                    accountUpdate = { type: 'no_login', hash: NO_LOGIN_HASH };
                }
            }
        }

        // "role" is only written when the form actually sends one (it sends it only when the admin changed the
        // select), and never lets someone hand out or take away more than they hold: only a developer may grant
        // the developer role or change a developer's roles.
        if (role !== undefined && role !== null && role !== '') {
            const callerRoles = req.user.roles || [];
            const callerIsDeveloper = callerRoles.includes('developer');
            const targetRoles = (await conn.query(
                'SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ?', [userId]
            )).map((r) => r.role);
            if (!callerIsDeveloper && (role === 'developer' || targetRoles.includes('developer'))) {
                return res.status(403).json({ success: false, message: 'Only a developer can grant or change the developer role' });
            }
            try {
                await setUserRole(conn, userId, String(role));
            } catch (roleErr) {
                if (roleErr.code === 'UNKNOWN_ROLE') return res.status(400).json({ success: false, message: roleErr.message });
                throw roleErr;
            }
        }

        // A job position must be one that exists (empty clears it); a bad id is a 400, never a stray FK error.
        let jobPositionValue;
        if (job_position_id !== undefined) {
            if (job_position_id === null || job_position_id === '') {
                jobPositionValue = null;
            } else {
                const id = Number(job_position_id);
                const found = Number.isInteger(id) ? await conn.query('SELECT id FROM setup_job_positions WHERE id = ?', [id]) : [];
                if (found.length === 0) return res.status(400).json({ success: false, message: 'Unknown job position' });
                jobPositionValue = id;
            }
        }

        // Build update query dynamically based on provided fields
        const updates = [];
        const params = [];

        if (first_name !== undefined) { updates.push('first_name = ?'); params.push(first_name); }
        if (last_name !== undefined) { updates.push('last_name = ?'); params.push(last_name); }
        // (a form loaded before releaseClaim gave the address back still holds the placeholder)
        if (email !== undefined && !String(email).startsWith('~reg-')) { updates.push('email = ?'); params.push(email); }
        if (university !== undefined) { updates.push('university = ?'); params.push(university); }
        if (company !== undefined) { updates.push('company = ?'); params.push(company); }
        if (faculty !== undefined) { updates.push('faculty = ?'); params.push(faculty); }
        if (institute !== undefined) { updates.push('institute = ?'); params.push(institute); }
        if (building !== undefined) { updates.push('building = ?'); params.push(building); }
        if (room !== undefined) { updates.push('room = ?'); params.push(room); }
        if (phone_number !== undefined) { updates.push('phone_number = ?'); params.push(phone_number); }
        if (profile_link !== undefined) { updates.push('profile_link = ?'); params.push(profile_link); }
        if (photo_link !== undefined) { updates.push('photo_link = ?'); params.push(photo_link); }
        if (linkedin_link !== undefined) { updates.push('linkedin_link = ?'); params.push(linkedin_link); }
        if (group_website !== undefined) { updates.push('group_website = ?'); params.push(group_website); }
        if (group_id !== undefined) { updates.push('group_id = ?'); params.push(group_id || null); }
        if (job_position_id !== undefined) { updates.push('job_position_id = ?'); params.push(jobPositionValue); }
        if (status !== undefined) {
            updates.push('status = ?'); params.push(status);
            if (status === 'active') updates.push('registration_pending = 0');   // an admin decision settles a pending registration
        }
        if (accountUpdate) {
            updates.push('account_type = ?', 'password_hash = ?'); params.push(accountUpdate.type, accountUpdate.hash);
            if (accountUpdate.type === 'no_login') updates.push('registration_pending = 0', 'totp_enabled = 0', 'totp_secret = NULL');
        }

        if (updates.length === 0 && !rename && (role === undefined || role === null || role === '')) {
            return res.status(400).json({ success: false, message: 'No fields to update' });
        }

        if (updates.length > 0) {
            params.push(userId);
            await conn.query(`UPDATE setup_users SET ${updates.join(', ')} WHERE id = ?`, params);
        }
        // Activating a user (also from the edit form) always leaves them with a stored role.
        if (status === 'active') await ensureDefaultRole(conn, userId);
        // Signed out everywhere when the account can no longer log in.
        if (accountUpdate && accountUpdate.type === 'no_login') {
            await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE user_id = ?', [userId]);
        }
        if ((status !== undefined && status !== 'active') || (accountUpdate && accountUpdate.type === 'no_login')) {
            signOutEvents.emit(userId, 'deactivated');
        }

        cache.del('users:all:default');
        if (!rename) return res.json({ success: true, message: 'User updated successfully' });

        const failed = await usernameChange.rename(conn, rename);
        cache.del('users:all:default');
        if (failed) {
            const saved = updates.length > 0 || role ? ' Your other changes were saved.' : '';
            return res.status(failed.status).json({ success: false, message: `${failed.message}${saved}` });
        }
        const account = await lookupLinuxAccount(rename.to);
        const here = account.status === 'found'
            ? ` This server has an account of that name${account.full_name ? ` (${account.full_name})` : ''}.`
            : account.status === 'none' ? ' This server has no account of that name.' : '';
        res.json({
            success: true,
            renamed: { from: rename.from, to: rename.to },
            message: `User name changed from ${rename.from} to ${rename.to}. They sign in with the new name from now on.${here}`
        });
    } catch (err) {
        if (err instanceof accountMerge.MergeError) {
            return res.status(err.status).json({ success: false, message: err.message, mergeRequired: err.mergeRequired });
        }
        console.error('Error updating user:', err);
        if (err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY')) {
            return res.status(409).json({ success: false, message: 'Another account already uses this e-mail address or user name.' });
        }
        // The database's own error code, never its SQL: enough to find the cause, nothing private.
        const code = err && typeof err.code === 'string' ? ` (${err.code})` : '';
        res.status(500).json({ success: false, message: `Failed to update user${code}. Reload the list to see what was saved.` });
    } finally {
        if (conn) conn.release();
    }
});

// Shared by PUT /:id/status and the POST /:id/approve, /:id/activate aliases
// below - the frontend (UsersManagement.js) calls three different URLs for
// what is, in the database, the exact same two-value status update. Found
// live: /approve and /activate were called by the frontend but never existed
// as backend routes at all - every click 404'd, unconditionally, regardless
// of role - no amount of permission-check fixing could ever have helped.
async function updateUserStatus(userId, status, res, opts = {}) {
    if (!status || !['active', 'inactive'].includes(status)) {
        return res.status(400).json({
            success: false,
            message: 'Invalid status. Must be "active" or "inactive"'
        });
    }

    let conn;
    try {
        conn = await pool.getConnection();

        // Get user info for email notification
        const users = await conn.query(
            'SELECT email, first_name, last_name, account_type, registration_pending FROM setup_users WHERE id = ?',
            [userId]
        );

        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'User not found'
            });
        }

        let user = users[0];

        // Approving a registration is for a login account; a no-login account is simply active/inactive.
        if (opts.requireRegistration && !user.registration_pending) {
            return res.status(400).json({ success: false, message: 'This account is not a registration awaiting approval' });
        }

        if (status === 'active') {
            if (user.account_type !== 'no_login') {
                const refused = await reservedNames.refusedAccount(conn, userId);
                if (refused) return res.status(refused.status).json({ success: false, message: refused.message });
            }
            if (await accountMerge.releaseClaim(conn, userId)) {
                user = (await conn.query('SELECT email, first_name, last_name, account_type, registration_pending FROM setup_users WHERE id = ?', [userId]))[0];
            }
        } else if (user.registration_pending) {
            // Rejecting a registration that was waiting for a record removes only the request (logged).
            const rejected = await accountMerge.rejectClaimedRegistration(pool, userId, opts.admin);
            if (rejected) {
                try {
                    await sendEmail({
                        to: rejected.email,
                        subject: 'Registration Not Approved - User Management System',
                        html: `<p>Hello ${escapeHtml(rejected.first_name)} ${escapeHtml(rejected.last_name)},</p>
                            <p>Your registration was not approved. If you have any questions, please contact support.</p>`
                    });
                } catch (emailErr) {
                    console.error('Failed to send the rejection email:', emailErr.message);
                }
                try { cache.del('users:all:default'); } catch (_) {}
                return res.json({ success: true, removed: true, message: 'Registration rejected. The existing record is unchanged.' });
            }
        }

        // Update user status. Any admin decision (approve, activate, deactivate, reject) settles a pending registration.
        await conn.query(
            'UPDATE setup_users SET status = ?, registration_pending = 0 WHERE id = ?',
            [status, userId]
        );
        if (status !== 'active') signOutEvents.emit(userId, 'deactivated');
        // An approved/activated user holds a real stored role (the default one unless an admin set another).
        if (status === 'active') await ensureDefaultRole(conn, userId);

        // Send email notification to user (a no-login account has no one to tell)
        try {
            if (user.account_type !== 'standard') throw Object.assign(new Error('no-login account'), { skipMail: true });
            await sendEmail({
                to: user.email,
                subject: `Account ${status === 'active' ? 'Activated' : 'Deactivated'} - User Management System`,
                html: `
                    <p>Hello ${escapeHtml(user.first_name)} ${escapeHtml(user.last_name)},</p>
                    <p>Your account has been ${status === 'active' ? 'activated' : 'deactivated'} by an administrator.</p>
                    ${status === 'active'
                        ? `<p>You can now log in to the system using your credentials.</p>${linkHtml('Log in', loginUrl())}`
                        : `<p>You will not be able to log in until your account is reactivated.</p>`}
                    <p>If you have any questions, please contact support.</p>
                `
            });
        } catch (emailErr) {
            if (!emailErr.skipMail) console.error('Failed to send status update email:', emailErr);
            // Continue with the response even if email fails
        }

        // Invalidate users cache (default list)
        try { cache.del('users:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: `User status updated to ${status}`
        });
    } catch (err) {
        if (err instanceof accountMerge.MergeError) {
            return res.status(err.status).json({ success: false, message: err.message, mergeRequired: err.mergeRequired, targetId: err.targetId });
        }
        console.error(`Error updating user ${userId} status:`, err);
        res.status(500).json({
            success: false,
            message: 'Failed to update user status',
            error: err.message
        });
    } finally {
        if (conn) conn.release();
    }
}

// PUT /users/:id/status - the original, explicit form: pass {status: 'active'|'inactive'}.
router.put('/:id/status', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);
    await updateUserStatus(userId, req.body.status, res, { admin: req.user });
});

// POST /users/:id/approve - what UsersManagement.js's "Approve" button on a pending
// registration actually calls. Same action as PUT /:id/status {status:'active'}.
router.post('/:id/approve', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);
    await updateUserStatus(userId, 'active', res, { requireRegistration: true, admin: req.user });
});

// POST /users/:id/reject - decline a pending registration: the account stays, inactive, and leaves the approval list.
router.post('/:id/reject', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);
    await updateUserStatus(userId, 'inactive', res, { requireRegistration: true, admin: req.user });
});

// POST /users/:id/activate - what UsersManagement.js's "Activate" button calls
// (e.g. re-enabling a deactivated user). Same action as /approve - both just set
// status to 'active' - kept as a separate route only because the frontend calls
// a separate URL for it, not because the backend treats them differently.
router.post('/:id/activate', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);
    await updateUserStatus(userId, 'active', res, { admin: req.user });
});

// ── a project at approval ──────────────────────────────────────────────────
// Whoever approves a registration can, in the same step, create a project for the person or give them read or write
// access to existing ones. The module that owns projects does the work (services/projectsService.js). The screen asks
// for the options before approving and applies them right after the approval (two databases cannot share one
// transaction), so a failed project step can simply be tried again.
const projectAdmins = [authenticateToken, checkRole(['developer', 'administrator'])];
const projectStep = (what, fn) => async (req, res) => {
    const userId = Number(req.params.id);
    const service = req.app.projectsService;
    try {
        if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ success: false, message: 'Invalid user id' });
        let conn;
        let rows;
        try {
            conn = await pool.getConnection();
            rows = await conn.query('SELECT id, status, registration_pending FROM setup_users WHERE id = ?', [userId]);
        } finally {
            if (conn) conn.release();
        }
        if (!rows.length) return res.status(404).json({ success: false, message: 'User not found' });
        if (!service) return res.status(404).json({ success: false, message: 'Projects are not available' });
        return await fn(req, res, service, rows[0], userId);
    } catch (err) {
        if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
            return res.status(err.status).json({ success: false, message: err.message });
        }
        console.error(`Error: ${what} for user ${userId}:`, err);
        return res.status(500).json({ success: false, message: `Failed to ${what}` });
    }
};

router.get('/:id/project-options', ...projectAdmins, projectStep('load the projects', async (req, res, service, user, userId) => {
    res.json({ success: true, ...(await service.assignmentOptions(req.user, userId)) });
}));

router.post('/:id/project-assignment', ...projectAdmins, projectStep('give the project', async (req, res, service, user, userId) => {
    if (user.registration_pending || user.status !== 'active') {
        return res.status(409).json({ success: false, message: 'Approve the account first, then give it a project' });
    }
    return res.json({ success: true, ...(await service.applyAssignment(req.user, userId, req.body || {})) });
}));

// PUT /users/:id/login { enabled } - may this person sign in to the app? (Users & Groups -> Resources)
// On: an account that can sign in, with no password yet, and an e-mail with a link to set one. Off: the password and
// two-factor sign-in are removed and they are signed out everywhere. Never one's own account.
const SET_PASSWORD_DAYS = 7;
router.put('/:id/login', changesAccount, async (req, res) => {
    const userId = Number(req.params.id);
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') return res.status(400).json({ success: false, message: '"enabled" must be a boolean' });
    if (userId === Number(req.user.id)) return res.status(400).json({ success: false, message: 'You cannot change your own sign-in.' });

    let conn;
    try {
        conn = await pool.getConnection();
        const [user] = await conn.query('SELECT account_type, status, registration_pending, email, first_name, last_name, username FROM setup_users WHERE id = ?', [userId]);
        if (!user) return res.status(404).json({ success: false, message: 'User not found' });
        if (user.registration_pending) return res.status(409).json({ success: false, message: 'This registration is waiting for approval: approve or reject it in the Users list.' });
        if (enabled === (user.account_type === 'standard')) return res.json({ success: true, changed: false, message: 'Nothing to change.' });

        if (!enabled) {
            await conn.query("UPDATE setup_users SET account_type = 'no_login', password_hash = ?, totp_enabled = 0, totp_secret = NULL WHERE id = ?", [NO_LOGIN_HASH, userId]);
            await conn.query('UPDATE setup_password_resets SET used = 1 WHERE user_id = ?', [userId]);
            await conn.query('UPDATE core_refresh_tokens SET revoked = 1 WHERE user_id = ?', [userId]);
            signOutEvents.emit(userId, 'deactivated');
            cache.del('users:all:default');
            require('../../services/linuxRegisterService').passwordChanged(userId);
            return res.json({ success: true, changed: true, message: `${user.username} can no longer sign in.` });
        }

        const refused = await reservedNames.refusedAccount(conn, userId);
        if (refused) return res.status(refused.status).json({ success: false, message: refused.message });
        if (!String(user.email || '').includes('@') || String(user.email).startsWith('~reg-')) {
            return res.status(400).json({ success: false, message: 'This person has no e-mail address to send the link to. Add one first.' });
        }
        await accountMerge.releaseClaim(conn, userId);
        await conn.query("UPDATE setup_users SET account_type = 'standard', password_hash = ? WHERE id = ?", [NO_LOGIN_HASH, userId]);
        const token = crypto.randomBytes(32).toString('hex');
        await conn.query('INSERT INTO setup_password_resets (user_id, token_hash, expires_at, used) VALUES (?, ?, ?, 0)',
            [userId, crypto.createHash('sha256').update(token).digest('hex'), new Date(Date.now() + SET_PASSWORD_DAYS * 24 * 3600 * 1000)]);
        cache.del('users:all:default');
        let mailed = true;
        try {
            await sendEmail({
                to: user.email,
                subject: 'Set your password',
                html: `<p>Hello ${escapeHtml(user.first_name)} ${escapeHtml(user.last_name)},</p>
                    <p>You can now sign in. Your user name is <strong>${escapeHtml(user.username)}</strong>. Set your password with this link; it works for ${SET_PASSWORD_DAYS} days.</p>
                    ${linkHtml('Set your password', resetUrl(token))}`
            });
        } catch (emailErr) {
            mailed = false;
            console.error('Could not send the set-your-password e-mail:', emailErr.message);
        }
        const inactive = user.status === 'active' ? '' : ' The account is inactive: activate it before they can sign in.';
        res.json({
            success: true, changed: true,
            message: (mailed
                ? `${user.username} can sign in. An e-mail with a link to set the password was sent.`
                : `${user.username} can sign in, but the e-mail could not be sent: they can use "Forgot password" on the sign-in page.`) + inactive
        });
    } catch (err) {
        if (err instanceof accountMerge.MergeError) {
            return res.status(err.status).json({ success: false, message: err.message, mergeRequired: err.mergeRequired });
        }
        console.error(`Error changing sign-in of user ${userId}:`, err.message);
        res.status(500).json({ success: false, message: 'Could not change the sign-in. Reload the list to see what was saved.' });
    } finally {
        if (conn) conn.release();
    }
});

// DELETE /users/:id - Delete user (admin, developer, administrator only)
router.delete('/:id', changesAccount, async (req, res) => {
    const userId = parseInt(req.params.id);

    let conn;
    try {
        conn = await pool.getConnection();

        // Check if user exists
        const users = await conn.query('SELECT id FROM setup_users WHERE id = ?', [userId]);
        if (users.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'User not found'
            });
        }

        // Delete user (cascade will delete roles and other related data)
        await conn.query('DELETE FROM setup_users WHERE id = ?', [userId]);
        signOutEvents.emit(userId, 'deleted');
        // Deleting a group's primary PI promotes another PI of that group (and refreshes the derived copy)
        try { await require('../../services/groupPisService').normalizePrimaries(conn); } catch (e) { console.error('PI primary repair failed:', e.message); }
        try { cache.del('groups:all'); } catch (_) {}

        // Invalidate users cache
        try { cache.del('users:all:default'); } catch (_) {}

        res.json({
            success: true,
            message: 'User deleted successfully'
        });
    } catch (err) {
        console.error(`Error deleting user ${userId}:`, err);
        res.status(500).json({
            success: false,
            message: 'Failed to delete user',
            error: err.message
        });
    } finally {
        if (conn) conn.release();
    }
});

module.exports = router;