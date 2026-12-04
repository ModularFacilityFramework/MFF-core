// /api/tags: the shared tag list. Every signed-in user reads and adds; a tag is changed or deleted by the person who
// made it or by the facility staff (services/tagsService.js).
const express = require('express');
const { handled } = require('../services/serviceError');

function createTagsRouter({ service, authenticate, logger = console }) {
    const router = express.Router();
    router.use(authenticate);
    const route = (handler) => handled('tags', handler, logger);
    const shown = (tag, user) => ({ ...tag, can_change: service.canChange(tag, user) });

    router.get('/', route(async (req, res) => res.json((await service.list()).map((t) => shown(t, req.user)))));
    router.post('/', route(async (req, res) => res.status(201).json(shown(await service.create(req.body?.name, req.user.id), req.user))));
    router.put('/:id', route(async (req, res) => res.json(shown(await service.rename(req.params.id, req.body?.name, req.user), req.user))));
    router.delete('/:id', route(async (req, res) => {
        await service.remove(req.params.id, req.user);
        res.json({ success: true });
    }));
    return router;
}

module.exports = { createTagsRouter };
