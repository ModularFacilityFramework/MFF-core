// Screens generated from a program's Qt .ui files (coreApi.ui.ScreenHost; design: docs/MFF-Core_screens.md).
// Nucleo serves each screen as a description + bindings; the browser draws them and asks for data through the
// routes in routes/screensRoutes.js. The browser never reaches Nucleo: this service does, with core's token, in the
// name of the signed-in user (X-Nucleo-On-Behalf-Of) and naming the screen the request comes from (X-Nucleo-Screen).
//
// Rules:
//  - a module lists the screens it shows: manifest "nucleoScreens": [{ "app", "screens": [...], "page" }]. "page" is
//    one of the module's own declared pages; the user needs it on the Access page (nobody has it by default);
//  - the served bindings are the only allow-list: a quick request is asked only when a binding of that screen names
//    it, with exactly the argument names the binding gives. A name in no served binding is refused;
//  - a file or PDF is served only from a root the screen's bindings name in "roots", and a path that tries to leave it
//    is refused here, before Nucleo is asked;
//  - nothing of Nucleo's address or token reaches the browser; core keeps no data of a read (only the screens'
//    descriptions, by app and screen, for a short time);
//  - a description or bindings outside the formats this core draws are passed on with a notice, never drawn broken.
const crypto = require('crypto');

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const FORMATS = Object.freeze({ min: 1, max: 1 });      // the description/bindings formats this core can draw
const SCREEN_TTL_MS = 30000;                            // a cached screen is asked for again after this
const MAX_ARGS_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
const IMAGE_SIZES = ['256', '512', '1024', '2048'];
const EVENT_WAIT_S = 25;
const MAX_EVENT_BYTES = 1024 * 1024;
const MAX_MESSAGE = 1000;

class ScreenError extends Error {
    constructor(status, reason, message) {
        super(message);
        this.status = status;
        this.reason = reason;
    }
}

// manifest "nucleoScreens": [{ "app": "crystaleye", "screens": ["main", "setup"], "page": "screens" }]
function normalizeNucleoScreens(list, moduleId) {
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
        console.warn(`Module '${moduleId}': manifest "nucleoScreens" is present but not an array - ignoring it`);
        return [];
    }
    const out = [];
    for (const entry of list) {
        const ok = entry && typeof entry.app === 'string' && NAME.test(entry.app)
            && Array.isArray(entry.screens) && entry.screens.length > 0 && entry.screens.every((s) => typeof s === 'string' && NAME.test(s))
            && (entry.page === undefined || (typeof entry.page === 'string' && NAME.test(entry.page)));
        if (!ok) {
            console.warn(`Module '${moduleId}': dropped an invalid "nucleoScreens" entry ({ "app", "screens": [names], "page"? }) - ${JSON.stringify(entry)}`);
            continue;
        }
        if (!entry.page) console.warn(`Module '${moduleId}': "nucleoScreens" for ${entry.app} has no "page": only the module's own access applies; name one of the module's "pages" so an admin can grant it`);
        if (out.some((e) => e.app === entry.app)) continue;
        out.push({ app: entry.app, screens: [...new Set(entry.screens)], page: entry.page || null });
    }
    return out;
}

// Every quick request a screen's bindings name, found wherever it stands (reads, widget steps, actions, context menus).
// A request is { name, keys: sorted argument names, project: whether it may carry a project }.
function collectQuick(bindings) {
    const found = [];
    const walk = (node, depth) => {
        if (depth > 40 || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) { node.forEach((n) => walk(n, depth + 1)); return; }
        if (typeof node.quick === 'string') {
            const args = node.args && typeof node.args === 'object' && !Array.isArray(node.args) ? node.args : {};
            found.push({ name: node.quick, keys: Object.keys(args).sort(), project: node.project !== undefined });
        }
        for (const value of Object.values(node)) walk(value, depth + 1);
    };
    walk(bindings, 0);
    return found;
}

// Does the screen's binding offer exactly this request: the name, and the argument names it gives?
function isOffered(bindings, name, args, project) {
    const keys = Object.keys(args).sort();
    return collectQuick(bindings).some((q) => q.name === name
        && q.keys.length === keys.length && q.keys.every((k, i) => k === keys[i])
        && (project === null || q.project));
}

// A path inside a root: relative, no "." / ".." / empty part, no backslash or control character.
function readFilePath(text) {
    if (typeof text !== 'string' || !text.length || text.length > 1024) return null;
    if (text.startsWith('/') || text.includes('\\') || /[\x00-\x1f]/.test(text)) return null;
    const parts = text.split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
    return parts;
}

const formatProblem = (data) => {
    const formats = [data && data.description && data.description.format, data && data.bindings && data.bindings.format];
    for (const f of formats) {
        if (!Number.isInteger(f) || f < FORMATS.min || f > FORMATS.max) return { format: f === undefined ? null : f, ...FORMATS };
    }
    return null;
};

const clean = (text) => String(text || '').slice(0, MAX_MESSAGE);

// Adds the time a step of the request took to timing[field] (ms), when the caller wants it (the Server-Timing header).
async function timed(timing, field, fn) {
    if (!timing) return fn();
    const start = performance.now();
    try {
        return await fn();
    } finally {
        timing[field] = (timing[field] || 0) + (performance.now() - start);
    }
}

function createScreensService({ nucleo, canAccess, canAccessPage, logger = console, now = () => Date.now() }) {
    const declared = new Map();      // moduleId -> [{ app, screens, page }]
    const cache = new Map();         // "app/screen" -> { at, data }
    const hubs = new Map();          // "userId|app" -> event hub
    const I = nucleo.internals;

    // The module, app and screen a request names, and whether this user may use them: ScreenError otherwise.
    async function authorize(user, moduleId, app, screen) {
        const entry = (declared.get(moduleId) || []).find((e) => e.app === app && (screen === null || e.screens.includes(screen)));
        if (!entry) throw new ScreenError(404, 'not_listed', 'Not found');
        if (!user || !(await canAccess(user, moduleId))) throw new ScreenError(404, 'not_listed', 'Not found');
        if (entry.page && !(await canAccessPage(user, moduleId, entry.page))) {
            throw new ScreenError(403, 'no_page_access', 'You do not have access to this program\'s page. An administrator grants it on the Access page.');
        }
        return entry;
    }

    const screenTag = (app, screen) => `${app}/${screen}`;

    // The window a screen is shown in: itself, or the screen that includes it ("top"). Nucleo is told the window
    // (X-Nucleo-Screen): its allow-list covers the screens a window includes. Both must be listed by the module.
    async function windowOf(user, moduleId, app, screen, top) {
        if (top === undefined || top === null || top === '' || top === screen) return screen;
        if (typeof top !== 'string' || !NAME.test(top)) throw new ScreenError(400, 'bad_request', 'Not a screen name');
        await authorize(user, moduleId, app, top);
        return top;
    }

    // The description and bindings of one screen, as Nucleo serves them for the program version it runs now.
    async function fetchScreen(user, app, screen, top = screen, timing = null) {
        const key = `${screenTag(app, screen)}@${top}`;
        const hit = cache.get(key);
        if (hit && now() - hit.at < SCREEN_TTL_MS) return hit.data;
        const cfg = I.config();
        const behalf = await I.submitterName(user.id);
        const answer = await timed(timing, 'screenMs', () => I.call(cfg, behalf, 'GET', `${I.appPath(app)}/screens/${encodeURIComponent(screen)}`, undefined,
            { timeout: I.quickTimeoutMs, maxBytes: 16 * 1024 * 1024, screen: screenTag(app, top), headers: I.roleHeaders(user.roles) }));
        if (!answer || typeof answer !== 'object' || !answer.description || !answer.bindings) {
            throw new ScreenError(502, 'bad_screen', 'Nucleo gave a screen that cannot be read');
        }
        const hash = typeof answer.hash === 'string' ? answer.hash
            : crypto.createHash('sha256').update(JSON.stringify([answer.description, answer.bindings])).digest('hex');
        const data = { description: answer.description, bindings: answer.bindings, hash, program: answer.description.program || null, notice: formatProblem(answer) };
        cache.set(key, { at: now(), data });
        return data;
    }

    async function getScreen(user, moduleId, app, screen, top) {
        await authorize(user, moduleId, app, screen);
        const data = await fetchScreen(user, app, screen, await windowOf(user, moduleId, app, screen, top));
        return { ...data, formats: FORMATS };
    }

    // One quick request of a screen: a read, or a step that asks the program to do something. The answer is the
    // program's {ok, message, errors, result, events}.
    async function quick(user, moduleId, app, screen, name, args, project, top, timing = null) {
        await authorize(user, moduleId, app, screen);
        const shownIn = await windowOf(user, moduleId, app, screen, top);
        if (typeof name !== 'string' || !NAME.test(name.replace(/\./g, '_'))) throw new ScreenError(400, 'bad_request', 'A request has a name');
        if (args === undefined || args === null) args = {};
        if (typeof args !== 'object' || Array.isArray(args)) throw new ScreenError(400, 'bad_request', 'args must be an object');
        if (Buffer.byteLength(JSON.stringify(args)) > MAX_ARGS_BYTES) throw new ScreenError(400, 'bad_request', 'The arguments are too large');
        if (project !== undefined && project !== null && (typeof project !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(project))) {
            throw new ScreenError(400, 'bad_request', 'Not a project name');
        }
        const data = await fetchScreen(user, app, screen, shownIn, timing);
        if (data.notice) throw new ScreenError(409, 'format', 'This program\'s screen needs a different MFF version');
        if (!isOffered(data.bindings, name, args, project === undefined ? null : project)) {
            throw new ScreenError(403, 'not_in_bindings', `${app}/${screen} does not offer "${name}" with these arguments`);
        }
        const cfg = I.config();
        const behalf = await I.submitterName(user.id);
        const query = project ? `?project=${encodeURIComponent(project)}` : '';
        let result;
        try {
            result = await timed(timing, 'nucleoMs', () => I.call(cfg, behalf, 'POST', `${I.appPath(app)}/quick/${encodeURIComponent(name)}${query}`, args,
                { timeout: I.quickTimeoutMs, maxBytes: 32 * 1024 * 1024, screen: screenTag(app, shownIn), headers: I.roleHeaders(user.roles) }));
        } catch (err) {
            if (err && err.reason) return { ok: false, reason: err.reason, message: clean(err.message) };
            throw err;
        }
        // Every screen request answers {ok, message, errors, result, events}; anything else is the program's mistake, and
        // is said so rather than guessed at.
        if (!Array.isArray(result) && typeof result.ok === 'boolean') return result;
        return { ok: false, reason: 'bad_answer', message: clean(`The program's answer to "${name}" has no "ok": it cannot be used`) };
    }

    // A picture or PDF of one of the screen's file roots, read in the user's name.
    async function file(user, moduleId, app, screen, root, filePath, max, top, timing = null) {
        await authorize(user, moduleId, app, screen);
        const shownIn = await windowOf(user, moduleId, app, screen, top);
        const parts = readFilePath(filePath);
        if (!parts || typeof root !== 'string' || !NAME.test(root)) throw new ScreenError(400, 'bad_request', 'Not a file path');
        if (max !== undefined && max !== null && !IMAGE_SIZES.includes(String(max))) throw new ScreenError(400, 'bad_request', `max must be one of ${IMAGE_SIZES.join(', ')}`);
        const data = await fetchScreen(user, app, screen, shownIn, timing);
        const roots = Array.isArray(data.bindings.roots) ? data.bindings.roots : [];
        if (!roots.includes(root)) throw new ScreenError(403, 'not_in_bindings', `${app}/${screen} does not offer the file root "${root}"`);
        const cfg = I.config();
        const behalf = await I.submitterName(user.id);
        const url = `${I.appPath(app)}/files/${encodeURIComponent(root)}/${parts.map(encodeURIComponent).join('/')}${max ? `?max=${max}` : ''}`;
        const got = await timed(timing, 'nucleoMs', () => I.call(cfg, behalf, 'GET', url, undefined, { binary: true, maxBytes: MAX_FILE_BYTES, timeout: I.quickTimeoutMs, screen: screenTag(app, shownIn), headers: I.roleHeaders(user.roles) }));
        if (!FILE_TYPES.includes(got.type) || !got.bytes.length) throw new ScreenError(502, 'bad_file', 'Nucleo did not answer with a picture or a PDF');
        return got;
    }

    // ── events: one upstream long-poll per user and app, fanned out to that user's open screens only ──────────
    function emit(hub, message) {
        for (const listener of [...hub.listeners]) {
            try { listener(message); } catch (err) { logger.warn && logger.warn({ error: String(err && err.message) }, 'screens: a listener failed'); }
        }
    }

    async function poll(hub, user, app, screenTagText) {
        let backoff = 1000;
        const behalf = await I.submitterName(user.id);
        while (hub.listeners.size) {
            try {
                const answer = await I.call(I.config(), behalf, 'GET', `${I.appPath(app)}/events?after=${hub.seq}&wait=${EVENT_WAIT_S}`, undefined,
                    { timeout: (EVENT_WAIT_S + 10) * 1000, maxBytes: MAX_EVENT_BYTES, screen: screenTagText });
                backoff = 1000;
                if (hub.epoch !== null && answer.epoch !== undefined && answer.epoch !== hub.epoch) emit(hub, { type: 'reset' });
                if (answer.epoch !== undefined) hub.epoch = answer.epoch;
                if (Number.isFinite(answer.seq)) hub.seq = answer.seq;
                const events = Array.isArray(answer.events) ? answer.events : [];
                if (events.length) emit(hub, { type: 'events', events, seq: hub.seq, epoch: hub.epoch });
            } catch (err) {
                if (err && err.reason === 'not_found') { emit(hub, { type: 'unavailable' }); return; }   // this Nucleo has no event stream: the page polls
                if (!hub.listeners.size) return;
                await new Promise((resolve) => setTimeout(resolve, backoff));
                backoff = Math.min(backoff * 2, 30000);
            }
        }
    }

    // listener(message) gets {type: 'events'|'reset'|'unavailable'}. Returns the way to stop listening.
    async function subscribe(user, moduleId, app, screen, listener) {
        await authorize(user, moduleId, app, screen);
        const key = `${user.id}|${app}`;
        let hub = hubs.get(key);
        if (!hub) {
            hub = { listeners: new Set(), seq: 0, epoch: null, running: false };
            hubs.set(key, hub);
        }
        hub.listeners.add(listener);
        if (!hub.running) {
            hub.running = true;
            poll(hub, user, app, screenTag(app, screen))
                .catch((err) => logger.warn && logger.warn({ error: String(err && err.message) }, 'screens: the event poll stopped'))
                .finally(() => { hub.running = false; if (!hub.listeners.size && hubs.get(key) === hub) hubs.delete(key); });
        }
        return () => { hub.listeners.delete(listener); };
    }

    return {
        declare: (moduleId, entries) => { declared.set(moduleId, entries); },
        unregisterModule: (moduleId) => { declared.delete(moduleId); },
        declaredFor: (moduleId) => declared.get(moduleId) || [],
        getScreen, quick, file, subscribe, authorize,
        clearCache: () => cache.clear()
    };
}

module.exports = { createScreensService, normalizeNucleoScreens, collectQuick, isOffered, readFilePath, ScreenError, FORMATS };
