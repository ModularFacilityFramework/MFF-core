// /api/user-help: the user help of core and of the modules this user has (services/helpService.js). Not /api/help: a
// module may be mounted there.
//   GET /                         { modules: [ids with help this user may read] }
//   GET /:module                  { module, pages, tips, staff }
//   GET /:module/page/:page       { module, page, title, updated, markdown }
//   GET /:module/search?q=        { results }
// Signed-in users only. "core" is for everyone; a module's help needs access to the module. A help page (or tips
// group) named after one of the module's manifest "pages" needs access to that page too. Staff text is only sent to
// staff.
const express = require('express');
const { isStaff } = require('../services/helpService');

function createHelpRouter({ service, authenticate, getModules, canAccess, getPageKeys = () => [], canAccessPage, logger = console }) {
    const router = express.Router();

    const allowed = async (user, moduleId) => moduleId === 'core'
        || (getModules().some((m) => m.id === moduleId) && !!(await canAccess(user, moduleId)));
    // who is asking about this module: { staff, closed: the module's page keys they do not have }
    const viewer = async (user, moduleId) => {
        const closed = new Set();
        if (moduleId && moduleId !== 'core' && canAccessPage) {
            for (const key of getPageKeys(moduleId)) {
                if (!(await canAccessPage(user, moduleId, key))) closed.add(String(key).toLowerCase());
            }
        }
        return { staff: isStaff(user), closed };
    };
    const notFound = (res) => res.status(404).json({ error: 'There is no help here' });
    const route = (handler) => async (req, res) => {
        try {
            if (req.params.module && !(await allowed(req.user, req.params.module))) return notFound(res);
            res.set('Cache-Control', 'private, no-cache');
            return await handler(req, res, await viewer(req.user, req.params.module));
        } catch (err) {
            logger.error(`help: ${err.message}`);
            return res.status(500).json({ error: 'The help could not be read just now' });
        }
    };

    router.get('/', authenticate, route(async (req, res) => {
        const found = await service.listModules();
        const modules = [];
        for (const id of found) {
            // a module with nothing this person may read (staff pages only) is not listed
            if ((await allowed(req.user, id)) && (await service.getModule(id, await viewer(req.user, id)))) modules.push(id);
        }
        return res.json({ modules });
    }));

    router.get('/:module', authenticate, route(async (req, res, who) => {
        const data = await service.getModule(req.params.module, who);
        return data ? res.json({ ...data, staff: who.staff }) : notFound(res);
    }));

    router.get('/:module/page/:page', authenticate, route(async (req, res, who) => {
        const data = await service.getPage(req.params.module, req.params.page, who);
        return data ? res.json(data) : notFound(res);
    }));

    router.get('/:module/search', authenticate, route(async (req, res, who) => (
        res.json({ results: await service.search(req.params.module, String(req.query.q || '').slice(0, 200), who) })
    )));

    return router;
}

module.exports = { createHelpRouter };
