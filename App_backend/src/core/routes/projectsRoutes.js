// /api/projects - what core's shared ProjectTabs and ProjectPicker read (services/projectsService.js). For EVERY
// signed-in user: this is deliberately not behind the owner module's access gate. The provider decides, per user,
// which projects exist for them, so a user who is not a member of a project gets nothing about it (404 for a single
// one), and it is how a person with no project and no grant on the owner module can still request one.
const express = require('express');
const { ProjectsError } = require('../services/projectsService');

const ADMIN_ROLES = ['administrator', 'developer'];

function createProjectsRouter({ service, settings, authenticateToken, logger = console }) {
    const router = express.Router();
    router.use(authenticateToken);

    const handle = (fn) => async (req, res) => {
        try {
            await fn(req, res);
        } catch (err) {
            if (err instanceof ProjectsError) return res.status(err.status).json({ error: err.message, message: err.message });
            // A provider may refuse with its own status and message (e.g. "That title is taken").
            if (err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
                return res.status(err.status).json({ error: err.message, message: err.message });
            }
            logger.error(`projects route failed: ${err.message}`);
            return res.status(500).json({ error: 'The projects request failed', message: 'The projects request failed' });
        }
    };
    const notFound = (res) => res.status(404).json({ error: 'Not found' });
    const text = (v) => (typeof v === 'string' ? v : undefined);

    router.get('/provider', handle(async (req, res) => res.json(await service.providerInfo(req.user))));
    router.get('/status', handle(async (req, res) => res.json(await service.status(req.user))));

    // The facility setting "people who have a project may create more".
    router.get('/settings', handle(async (req, res) => res.json({ members_may_create: await settings.getMembersMayCreate() })));
    router.put('/settings', handle(async (req, res) => {
        if (!(req.user.roles || []).some((r) => ADMIN_ROLES.includes(r))) {
            throw new ProjectsError(403, 'Only administrators and developers can change this');
        }
        const value = (req.body || {}).members_may_create;
        if (typeof value !== 'boolean') throw new ProjectsError(400, 'members_may_create must be true or false');
        res.json({ members_may_create: await settings.setMembersMayCreate(value, req.user.id) });
    }));

    router.get('/requests', handle(async (req, res) => res.json(await service.myRequests(req.user))));
    router.post('/requests', handle(async (req, res) => res.status(201).json(await service.createRequest(req.user, req.body || {}))));
    router.post('/requests/:id/cancel', handle(async (req, res) => res.json(await service.cancelRequest(req.user, req.params.id))));

    router.get('/', handle(async (req, res) => {
        res.json(await service.list(req.user, {
            scope: text(req.query.scope) || 'mine',
            search: text(req.query.search) || '',
            includeArchived: ['1', 'true'].includes(text(req.query.archived) || '')
        }));
    }));

    router.get('/:id', handle(async (req, res) => {
        const project = await service.get(req.user, req.params.id);
        return project ? res.json(project) : notFound(res);
    }));

    router.get('/:id/items', handle(async (req, res) => {
        const rows = await service.items(req.user, req.params.id, { moduleId: text(req.query.module_id) });
        return rows ? res.json(rows) : notFound(res);
    }));

    router.post('/', handle(async (req, res) => {
        const { title, description } = req.body || {};
        res.status(201).json(await service.create(req.user, { title, description }));
    }));

    return router;
}

module.exports = { createProjectsRouter };
