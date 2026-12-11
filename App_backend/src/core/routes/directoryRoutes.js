// Who/what can be picked in the shared pickers (coreApi.ui.UserPicker, GroupPicker, JobPositionPicker, ShareDialog).
// Any logged-in user may call these (a project owner or a facility applicant who is not an administrator still has to pick
// colleagues), so they return only what a picker needs: no email, no roles, no group/PI details.
//   GET /directory?search=&limit=&includeNoLogin=1&forMail=1&type=users&ids=1,2
//        -> { users: [{ id, username, first_name, last_name, account_type, inactive, label }], groups: [{ id, label }] }
//     Default: active accounts that can log in (account_type 'standard'), non-archived groups. includeNoLogin=1 also
//     offers active no-login contacts (PIs, students who never log in). Self-registrations awaiting approval are never
//     offered. type=users leaves the groups out. ids=... looks those users up whatever their status/type (so a stored
//     value that was disabled since can still be shown; `inactive: true`), still never a pending registration.
//     forMail=1 is for a picker of people to E-MAIL or notify: every active account that has an e-mail address, whatever
//     its account_type (no-login contacts included, found by first name, last name or username), and nobody without an
//     address; it overrides includeNoLogin. (coreApi.notify() e-mails them the same way.)
//     No row cap: with no `limit` every matching user/group is returned (A to Z); `limit=N` is honoured only if asked.
//   GET /directory/groups          -> { groups: [{ id, label }] }                non-archived groups
//   GET /directory/job-positions   -> { jobPositions: [{ id, name }] }
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { listJobPositions } = require('../services/jobPositionsService');

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// No cap: a picker must offer EVERY person, A to Z. A caller may still ask for a smaller `limit` (a positive number);
// with none given, everything is returned.
const parseLimit = (v) => { const n = parseInt(v, 10); return Number.isInteger(n) && n > 0 ? n : null; };
const limitSql = (n) => (n ? ` LIMIT ${n}` : '');

function escapeLike(s) { return s.replace(/[\\%_]/g, (c) => `\\${c}`); }

const userRow = (u) => ({
    id: Number(u.id), username: u.username, first_name: u.first_name, last_name: u.last_name,
    account_type: u.account_type, inactive: u.status !== 'active',
    label: `${[u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username} (${u.username})`
});

async function searchDirectory(db, { search = '', limit = null, includeNoLogin = false, forMail = false, ids = null, groups = true } = {}) {
    const n = parseLimit(limit);
    const term = String(search || '').trim().slice(0, 100);
    const like = `%${escapeLike(term)}%`;
    let users;
    if (Array.isArray(ids)) {
        const clean = [...new Set(ids.map((i) => parseInt(i, 10)).filter((i) => Number.isInteger(i) && i > 0))];
        users = clean.length === 0 ? [] : await db.query(
            `SELECT u.id, u.username, u.first_name, u.last_name, u.status, u.account_type FROM setup_users u
             WHERE u.registration_pending = 0 AND u.id IN (${clean.map(() => '?').join(',')})
             ORDER BY u.first_name, u.last_name, u.username, u.id`, clean);
    } else {
        const userWhere = term
            ? "AND (u.username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR CONCAT(u.first_name,' ',u.last_name) LIKE ?)"
            : '';
        users = await db.query(
            `SELECT u.id, u.username, u.first_name, u.last_name, u.status, u.account_type FROM setup_users u
             WHERE u.status = 'active' AND ${includeNoLogin || forMail ? "u.account_type IN ('standard','no_login')" : "u.account_type = 'standard'"}
               AND u.registration_pending = 0 ${forMail ? "AND u.email IS NOT NULL AND TRIM(u.email) <> ''" : ''} ${userWhere}
             ORDER BY u.first_name, u.last_name, u.username, u.id${limitSql(n)}`,
            term ? [like, like, like, like] : []
        );
    }
    const out = { users: users.map(userRow) };
    if (groups && !Array.isArray(ids)) out.groups = await listGroupChoices(db, { search: term, limit: n });
    return out;
}

async function listGroupChoices(db, { search = '', limit = null } = {}) {
    const term = String(search || '').trim();
    const rows = await db.query(
        `SELECT g.id, g.group_name FROM setup_groups g WHERE g.archived_at IS NULL ${term ? 'AND g.group_name LIKE ?' : ''}
         ORDER BY g.group_name, g.id${limitSql(parseLimit(limit))}`,
        term ? [`%${escapeLike(term)}%`] : []
    );
    return rows.map((g) => ({ id: Number(g.id), label: g.group_name }));
}

router.get('/', authenticateToken, async (req, res) => {
    try {
        const ids = req.query.ids !== undefined ? String(req.query.ids).split(',').filter(Boolean) : null;
        res.json({
            success: true,
            ...(await searchDirectory(pool, {
                search: req.query.search, limit: req.query.limit, ids,
                includeNoLogin: req.query.includeNoLogin === '1' || req.query.includeNoLogin === 'true',
                forMail: req.query.forMail === '1' || req.query.forMail === 'true',
                groups: req.query.type !== 'users'
            }))
        });
    } catch (err) {
        console.error('Error searching the directory:', err);
        res.status(500).json({ success: false, message: 'Failed to search users and groups' });
    }
});

router.get('/groups', authenticateToken, async (req, res) => {
    try {
        res.json({ success: true, groups: await listGroupChoices(pool) });
    } catch (err) {
        console.error('Error listing groups for a picker:', err);
        res.status(500).json({ success: false, message: 'Failed to list groups' });
    }
});

router.get('/job-positions', authenticateToken, async (req, res) => {
    try {
        res.json({ success: true, jobPositions: await listJobPositions(pool) });
    } catch (err) {
        console.error('Error listing job positions for a picker:', err);
        res.status(500).json({ success: false, message: 'Failed to list job positions' });
    }
});

module.exports = router;
module.exports.searchDirectory = searchDirectory;
