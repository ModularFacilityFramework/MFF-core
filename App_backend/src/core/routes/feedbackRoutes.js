// /api/feedback: every signed-in user sends feedback and reads what they sent under their own name; the support staff
// read and answer all of it; administrators and developers delete (services/feedbackService.js).
const express = require('express');
const { handled } = require('../services/serviceError');
const { SUPPORT_STAFF_ROLES, isSupportStaff } = require('../services/supportStaff');

const LIMIT = 20;
const WINDOW_MS = 10 * 60 * 1000;

function createFeedbackRouter({ service, authenticate, checkRole, logger = console }) {
    const router = express.Router();
    router.use(authenticate);
    const route = (handler) => handled('feedback', handler, logger);
    const sent = new Map();   // user id -> times of what they sent (kept in memory only)

    router.get('/', route(async (req, res) => res.json({ staff: isSupportStaff(req.user), items: await service.list(req.user) })));

    router.post('/', route(async (req, res) => {
        const now = Date.now();
        const recent = (sent.get(req.user.id) || []).filter((t) => now - t < WINDOW_MS);
        if (recent.length >= LIMIT) return res.status(429).json({ error: 'You have sent many messages; try again in a few minutes' });
        const { item } = await service.create(req.body, req.user);
        sent.set(req.user.id, [...recent, now]);
        return res.status(201).json({ success: true, id: item.id });
    }));

    router.put('/:id', checkRole(SUPPORT_STAFF_ROLES), route(async (req, res) => res.json((await service.answer(req.params.id, req.body, req.user)).item)));

    router.delete('/:id', checkRole(['administrator', 'developer']), route(async (req, res) => {
        await service.remove(req.params.id);
        res.json({ success: true });
    }));
    return router;
}

module.exports = { createFeedbackRouter };
