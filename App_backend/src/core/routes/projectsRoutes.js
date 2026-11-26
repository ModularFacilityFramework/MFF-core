// /api/projects - what core's shared ProjectPicker reads (services/projectsService.js). For EVERY signed-in user:
// this is deliberately not behind the owner module's access gate. The provider decides, per user, which projects
// exist for them, so a user who is not a member of a project gets nothing about it (404 for a single one).
const express = require('express');
const { ProjectsError } = require('../services/projectsService');

function createProjectsRouter({ service, authenticateToken, logger = console }) {
    const router = express.Router();
    router.use(authenticateToken);

    const handle = (fn) => async (req, res) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof ProjectsError) return res.status(err.status).json({ error: err.message, message: err.message });
            // A provider may refuse a create with its own status and message (e.g. "That title is taken").
            if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
                return res.status(err.status).json({ error: err.message, message: err.message });
            }
            logger.error(`projects route failed: ${err.message}`);
            return res.status(500).json({ error: 'The projects request failed', message: 'The projects request failed' });
        }
    };

    router.get('/provider', handle(async (req, res) => res.json(await service.status(req.user))));

    router.get('/', handle(async (req, res) => {
        const text = (v) => (typeof v === 'string' ? v : undefined);
        res.json(await service.list(req.user, {
            scope: text(req.query.scope) || 'mine',
            search: text(req.query.search) || '',
            includeArchived: ['1', 'true'].includes(text(req.query.archived) || '')
        }));
    }));

    router.get('/:id', handle(async (req, res) => {
        const project = await service.get(req.user, req.params.id);
        if (!project) return res.status(404).json({ error: 'Not found' });
        return res.json(project);
    }));

    router.post('/', handle(async (req, res) => {
        const { title, description } = req.body || {};
        res.status(201).json(await service.create(req.user, { title, description }));
    }));

    return router;
}

module.exports = { createProjectsRouter };
