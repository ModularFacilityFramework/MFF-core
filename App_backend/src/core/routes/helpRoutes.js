// /api/user-help: the user help of core and of the modules this user has (services/helpService.js), with the articles
// of the module `help` (services/helpProvider.js). Not /api/help: a module may be mounted there.
//   GET  /                         { modules: [ids with help this user may read], feedback }
//   GET  /_search?q=               { results }   across all of them ("_search" can be no module's id)
//   GET  /:module                  { module, pages, tips, staff }
//   GET  /:module/page/:page       { module, page, title, updated, markdown }
//   GET  /:module/search?q=        { results }
//   POST /:module/page/:page/feedback   { useful: true|false } or { problem: "..." }   -> { success }
// Signed-in users only. "core" is for everyone; a module's help needs access to the module. A help page (or tips
// group) named after one of the module's manifest "pages" needs access to that page too. Staff text is only sent to
// staff.
const express = require('express');
const { isStaff } = require('../services/helpService');

const NO_PROVIDER = { articles: async () => [], hasFeedback: () => false };
const MAX_PROBLEM = 2000;
const FEEDBACK_LIMIT = 20;
const FEEDBACK_WINDOW_MS = 10 * 60 * 1000;

function createHelpRouter({ service, authenticate, getModules, canAccess, getPageKeys = () => [], canAccessPage, provider = NO_PROVIDER, logger = console }) {
    const router = express.Router();
    const sent = new Map();   // user id -> times of what they sent

    const allowed = async (user, moduleId) => moduleId === 'core'
        || (getModules().some((m) => m.id === moduleId) && !!(await canAccess(user, moduleId)));
    // who is asking about this module: { staff, closed: the module's page keys they do not have, articles: its own }
    const viewer = async (user, moduleId, articles) => {
        const closed = new Set();
        if (moduleId && moduleId !== 'core' && canAccessPage) {
            for (const key of getPageKeys(moduleId)) {
                if (!(await canAccessPage(user, moduleId, key))) closed.add(String(key).toLowerCase());
            }
        }
        return { staff: isStaff(user), closed, articles: articles.filter((a) => a.modules.includes(moduleId)) };
    };
    const notFound = (res) => res.status(404).json({ error: 'There is no help here' });
    const route = (handler) => async (req, res) => {
        try {
            if (req.params.module && !(await allowed(req.user, req.params.module))) return notFound(res);
            res.set('Cache-Control', 'private, no-cache');
            const articles = await provider.articles(req.user);
            const who = req.params.module ? await viewer(req.user, req.params.module, articles) : null;
            return await handler(req, res, who, articles);
        } catch (err) {
            logger.error(`help: ${err.message}`);
            return res.status(500).json({ error: 'The help could not be read just now' });
        }
    };
    // the modules with something this person may read: [{ id, who }]
    const readable = async (user, articles) => {
        const found = new Set([...(await service.listModules()), ...articles.flatMap((a) => a.modules)]);
        const out = [];
        for (const id of [...found].sort((a, b) => (b === 'core' ? 1 : 0) - (a === 'core' ? 1 : 0) || a.localeCompare(b))) {
            if (!(await allowed(user, id))) continue;
            const who = await viewer(user, id, articles);
            // a module with nothing this person may read (staff pages only) is not listed
            if (await service.getModule(id, who)) out.push({ id, who });
        }
        return out;
    };
    const asked = (req) => String(req.query.q || '').slice(0, 200);

    router.get('/', authenticate, route(async (req, res, _who, articles) => res.json({
        modules: (await readable(req.user, articles)).map((m) => m.id).sort(),
        feedback: provider.hasFeedback()
    })));

    router.get('/_search', authenticate, route(async (req, res, _who, articles) => {
        const results = [];
        const seen = new Set();
        if (asked(req).trim()) {
            for (const { id, who } of await readable(req.user, articles)) {
                const own = new Set(who.articles.map((a) => a.page));
                const here = new Set();
                for (const hit of await service.search(id, asked(req), who)) {
                    // an article tagged with several modules is listed once, under the first
                    if (own.has(hit.page)) {
                        const key = `${hit.page}#${hit.anchor}#${hit.heading}`;
                        if (seen.has(key) && !here.has(key)) continue;
                        seen.add(key);
                        here.add(key);
                    }
                    results.push({ module: id, ...hit });
                }
                if (results.length >= 50) break;
            }
        }
        return res.json({ results: results.slice(0, 50) });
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
        res.json({ results: await service.search(req.params.module, asked(req), who) })
    )));

    router.post('/:module/page/:page/feedback', authenticate, express.json({ limit: '20kb' }), route(async (req, res, who) => {
        if (!provider.hasFeedback()) return notFound(res);
        // only about a page this person can read
        const page = await service.getPage(req.params.module, req.params.page, who);
        if (!page) return notFound(res);
        const body = req.body || {};
        const problem = typeof body.problem === 'string' ? body.problem.trim() : '';
        const useful = typeof body.useful === 'boolean' ? body.useful : null;
        if ((useful === null) === !problem || problem.length > MAX_PROBLEM) {
            return res.status(400).json({ error: `Say whether the page was useful, or describe the problem (at most ${MAX_PROBLEM} characters)` });
        }
        const now = Date.now();
        const recent = (sent.get(req.user.id) || []).filter((t) => now - t < FEEDBACK_WINDOW_MS);
        if (recent.length >= FEEDBACK_LIMIT) return res.status(429).json({ error: 'You have sent many messages; try again in a few minutes' });
        sent.set(req.user.id, [...recent, now]);
        try {
            await provider.feedback(
                { id: req.user.id, username: req.user.username, roles: [...(req.user.roles || [])] },
                { module: page.module, page: page.page, ...(problem ? { problem } : { useful }) }
            );
        } catch (err) {
            logger.error(`help: the help module did not take a message: ${err.message}`);
            return res.status(500).json({ error: 'Your message could not be sent just now' });
        }
        return res.json({ success: true });
    }));

    return router;
}

module.exports = { createHelpRouter };
