// The server listens before the modules are loaded, so that it answers within seconds of starting. Until they are all
// loaded, what does not depend on a module works (health, sign-in, page state, the state of an update job) and every
// other request is answered 503 "starting", as it was by the web server while nothing was listening. Pages ask again
// by themselves. Nothing may be answered from a half-loaded set of modules: not the module list, not their routes, and
// nothing a module has to be told about (a sign-out, a user's new name, a project).
// (sign-out, registration and password reset stay closed: modules are told when a session ends)
const OPEN = ['/health', '/config', '/app-version', '/public-files', '/auth/me', '/auth/login', '/auth/refresh', '/auth/mfa',
    '/page-state', '/app-branding', '/announcements', '/modules-management/job'];

const under = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

function createStartupGate({ apiBasePath = '/api' } = {}) {
    let state = null;   // null: not starting; { done, total, name } while modules load

    const isOpen = (path) => {
        const lower = String(path).toLowerCase().replace(/\/+$/, '');
        const base = String(apiBasePath).toLowerCase().replace(/\/+$/, '');
        if (!lower.startsWith(`${base}/`)) return false;
        const rest = lower.slice(base.length);
        return OPEN.some((p) => under(rest, p));
    };

    return {
        begin() { state = { done: 0, total: 0, name: null }; },
        progress(next) { if (state) state = { ...state, ...next }; },
        ready() { state = null; },
        starting: () => state !== null,
        state: () => (state ? { ...state } : null),
        isOpen,
        middleware(req, res, next) {
            if (!state || req.method === 'OPTIONS' || isOpen(req.path)) return next();
            res.set('Retry-After', '2');
            res.set('Cache-Control', 'no-store');
            return res.status(503).json({
                success: false, starting: true,
                message: 'The server is starting. Try again in a few seconds.',
                error: 'The server is starting. Try again in a few seconds.'
            });
        }
    };
}

module.exports = { createStartupGate };
