// POST /open-app { module, return, to? }: the MFF page "open-app" asks for the address that opens a program shown inside
// MFF (coreApi.createEmbeddedApp with launcher: true) in a browser on the person's OWN computer, through their local
// proxy (CCP4 10's ccp4cloud-remote). The person is signed in to MFF here (core's own token, so MFA was done at sign-in);
// `return` is the address of their local proxy, only http://localhost:PORT or http://127.0.0.1:PORT. The answer is
// { url }: the address on that proxy that sets the program's cookie once and goes on to the program (one use, 60 s).
const express = require('express');

function createOpenAppRouter({ embedded, authenticate, logger = console }) {
    const router = express.Router();
    router.post('/', authenticate, async (req, res) => {
        const moduleId = req.body && typeof req.body.module === 'string' ? req.body.module : '';
        const launch = /^[a-z0-9_-]{1,64}$/.test(moduleId) ? embedded.launcherFor(moduleId) : null;
        // the same answer for a module that is not there, has no such program, or is not the person's to use
        if (!launch) return res.status(404).json({ error: 'Not found' });
        try {
            const url = await launch({ user: req.user, req, origin: req.body.return, to: req.body.to });
            res.set('Cache-Control', 'no-store');
            return res.json({ url });
        } catch (err) {
            const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
            if (status === 500 && logger.error) logger.error({ module: moduleId, err: err && err.message }, 'open-app failed');
            return res.status(status).json({ error: status === 500 ? 'The program could not be opened' : String(err.message).slice(0, 300) });
        }
    });
    return router;
}

module.exports = { createOpenAppRouter };
