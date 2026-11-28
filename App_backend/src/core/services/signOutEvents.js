// "This user's sign-in has ended" (coreApi.onUserSignOut), for a module that keeps something of its own alive for a
// signed-in user - its own session cookie, an open tunnel - and must end it too. Core calls emit() where it ends or
// refuses a sign-in; it never waits for a module: a handler that throws or hangs delays and breaks nothing.
//
// reason: 'logout'            the user signed out
//         'expired'           the browser asked to renew a sign-in that had run out
//         'deactivated'       the account may no longer sign in (deactivated, made no-login, or renewal refused for that)
//         'password_changed'  the password was reset
//         'deleted'           the account was deleted
//
// Told only about what core sees happen: nothing is sent for a sign-in that simply runs out while the browser never
// comes back, for changes made straight in the database, or for events that happened while the backend was down. A
// module's own session therefore still needs its own time limit.
const SLOW_MS = 10 * 1000;

function createSignOutEvents({ logger, slowMs = SLOW_MS } = {}) {
    const log = () => logger || require('./logger').getLogger('sign-out');
    const handlers = new Map();      // moduleId -> [handler]

    // Called through moduleLoader.js, bound to the calling module's id.
    function register(moduleId, handler) {
        if (typeof handler !== 'function') throw new Error('onUserSignOut: the handler must be a function ({ userId, reason }) => {}');
        if (!handlers.has(moduleId)) handlers.set(moduleId, []);
        handlers.get(moduleId).push(handler);
    }

    function unregisterModule(moduleId) { handlers.delete(moduleId); }

    async function tell(moduleId, handler, event) {
        const timer = setTimeout(() => log().warn({ moduleId, ...event }, `module '${moduleId}': its sign-out handler has not finished after ${slowMs} ms`), slowMs);
        if (timer.unref) timer.unref();
        try {
            await handler({ ...event });
        } catch (err) {
            log().warn({ moduleId, ...event, error: String(err && err.message).slice(0, 200) }, `module '${moduleId}': its sign-out handler failed`);
        } finally {
            clearTimeout(timer);
        }
    }

    // Callers do NOT await this. The returned promise never rejects (tests await it).
    function emit(userId, reason) {
        const id = Number(userId);
        if (!Number.isSafeInteger(id) || id <= 0) return Promise.resolve();
        const calls = [];
        for (const [moduleId, list] of handlers) {
            for (const handler of list) calls.push(tell(moduleId, handler, { userId: id, reason }));
        }
        return Promise.all(calls).then(() => {});
    }

    return { register, unregisterModule, emit };
}

module.exports = { createSignOutEvents, ...createSignOutEvents() };
