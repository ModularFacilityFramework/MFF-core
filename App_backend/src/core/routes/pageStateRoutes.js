// Per-user page state: GET /page-state, PUT /page-state/:key, DELETE /page-state/:key. Always about the logged-in
// user only (req.user.id) - there is no way to read or write another user's state.
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticateToken } = require('../middleware/auth');
const { listState, setState, deleteState, PageStateError } = require('../services/pageStateService');

router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

// GET /page-state[?prefix=finance.] -> { state: { key: value } }
router.get('/', authenticateToken, async (req, res) => {
    try {
        res.json({ success: true, state: await listState(pool, req.user.id, req.query.prefix ? String(req.query.prefix) : '') });
    } catch (err) {
        console.error('Error reading page state:', err);
        res.status(500).json({ success: false, message: 'Failed to read page state' });
    }
});

// PUT /page-state/:key  body { value }  (any JSON, up to 64 KB)
router.put('/:key', authenticateToken, async (req, res) => {
    try {
        if (!req.body || !Object.prototype.hasOwnProperty.call(req.body, 'value')) {
            return res.status(400).json({ success: false, message: 'Body must be { "value": <json> }' });
        }
        await setState(pool, req.user.id, req.params.key, req.body.value);
        res.json({ success: true });
    } catch (err) {
        if (err instanceof PageStateError) return res.status(err.status).json({ success: false, message: err.message });
        console.error('Error saving page state:', err);
        res.status(500).json({ success: false, message: 'Failed to save page state' });
    }
});

router.delete('/:key', authenticateToken, async (req, res) => {
    try {
        await deleteState(pool, req.user.id, req.params.key);
        res.json({ success: true });
    } catch (err) {
        if (err instanceof PageStateError) return res.status(err.status).json({ success: false, message: err.message });
        console.error('Error deleting page state:', err);
        res.status(500).json({ success: false, message: 'Failed to delete page state' });
    }
});

module.exports = router;
