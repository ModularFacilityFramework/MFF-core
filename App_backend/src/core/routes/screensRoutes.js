// /api/screens/:module/:app/...: the browser's only door to a program's generated screens (services/screensService.js).
//   (screen, quick and file also take "top": the window that includes the screen, which Nucleo is told)
//   GET  screen/:screen   the description + bindings (+ the formats this core draws, and a notice if they do not fit)
//   POST quick            one quick request the screen's bindings offer: { screen, name, args, project? }
//   GET  file             a picture or PDF of a file root the screen names: ?screen=&root=&path=&max=
//   GET  events           Server-Sent Events: what changed in the program, for this user's open screen
// Every route needs a signed-in user with the module, and the program's page (Access page). The file and events routes
// also take the token as ?token= because <img>, <embed> and EventSource cannot send a header.
const express = require('express');
const { ScreenError } = require('../services/screensService');

function createScreensRouter({ service, authenticate, authenticateFromQuery, logger = console }) {
    const router = express.Router({ mergeParams: true });
    const fail = (res, err) => {
        if (err instanceof ScreenError) return res.status(err.status).json({ ok: false, reason: err.reason, error: err.message });
        if (err && err.reason) {   // a NucleoError
            const status = err.reason === 'not_configured' ? 503 : (err.reason === 'refused' ? 403 : (err.reason === 'not_found' ? 404 : 502));
            return res.status(status).json({ ok: false, reason: err.reason, error: String(err.message || '').slice(0, 1000) });
        }
        logger.warn && logger.warn({ error: String(err && err.message) }, 'screens: a request failed inside core');
        return res.status(500).json({ ok: false, reason: 'error', error: 'Core could not do this just now' });
    };

    router.get('/:module/:app/screen/:screen', authenticate, async (req, res) => {
        try {
            const data = await service.getScreen(req.user, req.params.module, req.params.app, req.params.screen, req.query.top);
            res.set('ETag', `"${data.hash}"`).set('Cache-Control', 'private, no-cache');
            if (req.headers['if-none-match'] === `"${data.hash}"`) return res.status(304).end();
            return res.json({ ok: true, ...data });
        } catch (err) { return fail(res, err); }
    });

    router.post('/:module/:app/quick', authenticate, express.json({ limit: '256kb' }), async (req, res) => {
        try {
            const body = req.body || {};
            const answer = await service.quick(req.user, req.params.module, req.params.app, body.screen, body.name, body.args, body.project, body.top);
            return res.json(answer);
        } catch (err) { return fail(res, err); }
    });

    router.get('/:module/:app/file', authenticateFromQuery, async (req, res) => {
        try {
            const got = await service.file(req.user, req.params.module, req.params.app, req.query.screen, req.query.root, req.query.path, req.query.max, req.query.top);
            res.set('Content-Type', got.type).set('Cache-Control', 'private, max-age=300').set('X-Content-Type-Options', 'nosniff');
            // a PDF is shown by the page, never run as a page of this origin
            res.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
            return res.send(got.bytes);
        } catch (err) { return fail(res, err); }
    });

    router.get('/:module/:app/events', authenticateFromQuery, async (req, res) => {
        let stop = null;
        try {
            const screen = String(req.query.screen || '');
            res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
            stop = await service.subscribe(req.user, req.params.module, req.params.app, screen, (message) => {
                res.write(`event: ${message.type}\ndata: ${JSON.stringify(message)}\n\n`);
            });
            res.flushHeaders();
            res.write('retry: 5000\n\n');
            const beat = setInterval(() => res.write(': ping\n\n'), 20000);
            req.on('close', () => { clearInterval(beat); stop(); });
        } catch (err) {
            if (stop) stop();
            if (res.headersSent) return res.end();
            res.removeHeader('Content-Type');
            return fail(res, err);
        }
        return undefined;
    });

    return router;
}

module.exports = { createScreensRouter };
