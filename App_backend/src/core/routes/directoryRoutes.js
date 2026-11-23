// Who can be picked as a share target: GET /directory?search=&limit= -> { users: [{id, username, label}], groups: [{id, label}] }
// For any logged-in user (a project owner who is not an administrator still has to share with colleagues), so it returns
// only what a picker needs: no email, no roles, no status. Active standard accounts only (no_login contacts, inactive
// and pending registrations never appear), non-archived groups only.
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const MAX_LIMIT = 100;

function escapeLike(s) { return s.replace(/[\\%_]/g, (c) => `\\${c}`); }

async function searchDirectory(db, { search = '', limit = 50 } = {}) {
    const n = Math.min(Math.max(parseInt(limit, 10) || 50, 1), MAX_LIMIT);
    const term = String(search || '').trim().slice(0, 100);
    const like = `%${escapeLike(term)}%`;
    const userWhere = term
        ? "AND (u.username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR CONCAT(u.first_name,' ',u.last_name) LIKE ?)"
        : '';
    const users = await db.query(
        `SELECT u.id, u.username, u.first_name, u.last_name FROM setup_users u
         WHERE u.status = 'active' AND u.account_type = 'standard' AND u.registration_pending = 0 ${userWhere}
         ORDER BY u.first_name, u.last_name, u.username, u.id LIMIT ${n}`,
        term ? [like, like, like, like] : []
    );
    const groups = await db.query(
        `SELECT g.id, g.group_name FROM setup_groups g WHERE g.archived_at IS NULL ${term ? 'AND g.group_name LIKE ?' : ''}
         ORDER BY g.group_name, g.id LIMIT ${n}`,
        term ? [like] : []
    );
    return {
        users: users.map((u) => ({
            id: Number(u.id), username: u.username,
            label: `${[u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.username} (${u.username})`
        })),
        groups: groups.map((g) => ({ id: Number(g.id), label: g.group_name }))
    };
}

router.get('/', authenticateToken, async (req, res) => {
    try {
        res.json({ success: true, ...(await searchDirectory(pool, { search: req.query.search, limit: req.query.limit })) });
    } catch (err) {
        console.error('Error searching the directory:', err);
        res.status(500).json({ success: false, message: 'Failed to search users and groups' });
    }
});

module.exports = router;
module.exports.searchDirectory = searchDirectory;
