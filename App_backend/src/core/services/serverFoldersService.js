// The server's folders under /home, for a module that lets a user pick one instead of typing a path
// (coreApi.serverFolders; the picker is coreApi.ui.ServerFolderPicker). "The server" is the machine core runs on.
//
// Rules:
//  - nothing outside /home, hidden folder, "." or ".." is listed or accepted, decided from the text of the path before
//    any disk call;
//  - no link below /home is listed, followed or passed through (serverFoldersWorker.js), so a link cannot lead out;
//  - a module may name excluded places: nothing at or under one is listed, looked at or accepted;
//  - this process never touches the folders: each request is read by a short-lived process with a time limit, so a dead
//    disk cannot hang the backend;
//  - folder names only; no file is opened;
//  - who may browse is a page permission of the calling module (route()), refused whenever it cannot be confirmed.
const { spawn } = require('child_process');
const path = require('path');

const ROOT = '/home';
const TIMEOUT_MS = 8000;
const MAX_RUNNING = 8;          // listing processes at once, those still stuck on a dead disk included
const MAX_FOLDERS = 5000;
const MAX_PATH = 4096;
const WORKER = path.join(__dirname, 'serverFoldersWorker.js');

const MESSAGES = {
    invalid: 'Not a folder path',
    not_found: 'No such folder under /home',
    denied: 'MFF is not allowed to read this folder',
    timeout: 'This folder did not answer in time (its disk may be unavailable)',
    busy: 'Too many folders are still waiting for an answer; try again later',
    error: 'The folder could not be read'
};
// 502, 503 and 504 are repeated by the web app on its own (api/client.js): a stuck disk must not be asked again and again.
const HTTP_STATUS = { invalid: 400, not_found: 404, denied: 403, timeout: 500, busy: 429, error: 500 };

const failure = (reason, error = MESSAGES[reason]) => ({ ok: false, reason, error });
const under = (p, base) => base === '/' || p === base || p.startsWith(`${base}/`);
const isAbsoluteText = (p) => typeof p === 'string' && p.length <= MAX_PATH && p.startsWith('/') && !p.includes('\0');
const tidy = (p) => `/${p.split('/').filter(Boolean).join('/')}`;

// The path as asked for, from its text alone: { path } or { reason }.
function readPath(requested, root) {
    if (!isAbsoluteText(requested)) return { reason: 'invalid' };
    const clean = tidy(requested);
    if (!under(clean, root)) return { reason: 'not_found' };
    // ".", ".." and hidden folders all start with a dot
    if (clean.slice(root.length).split('/').some((part) => part.startsWith('.'))) return { reason: 'not_found' };
    return { path: clean };
}

// The excluded places, or null when the list cannot be understood (then nothing is shown: never guess).
function readExclude(list) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) return null;
    const out = [];
    for (const entry of list) {
        if (!isAbsoluteText(entry) || entry.split('/').some((part) => part === '.' || part === '..')) return null;
        out.push(tidy(entry));
    }
    return out;
}

// root, timeoutMs, maxRunning, maxFolders and workerPath are for tests: core itself always uses /home.
function createServerFolders({
    canAccessPage, authenticate, logger = console, root = ROOT, timeoutMs = TIMEOUT_MS, maxRunning = MAX_RUNNING,
    maxFolders = MAX_FOLDERS, workerPath = WORKER
} = {}) {
    let running = 0;
    const stuck = new Map();   // path -> processes that ran out of time and have not ended yet

    function inProcess(request) {
        if (stuck.has(request.path)) return Promise.resolve({ ok: false, reason: 'timeout' });
        if (running >= maxRunning) return Promise.resolve({ ok: false, reason: 'busy' });
        return new Promise((resolve) => {
            let child;
            try {
                child = spawn(process.execPath, [workerPath], { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
            } catch (err) {
                logger.warn({ error: err.message }, 'Server folders: the listing process could not start');
                resolve({ ok: false, reason: 'error' });
                return;
            }
            running += 1;
            let output = '';
            let timedOut = false;
            let released = false;
            const release = () => {
                if (released) return;
                released = true;
                running -= 1;
                if (!timedOut) return;
                const left = (stuck.get(request.path) || 1) - 1;
                if (left) stuck.set(request.path, left); else stuck.delete(request.path);
            };
            const timer = setTimeout(() => {
                timedOut = true;
                stuck.set(request.path, (stuck.get(request.path) || 0) + 1);
                logger.warn({ path: request.path }, 'Server folders: no answer in time');
                // A process waiting on a dead disk may not die yet: it is counted until it does, never waited for.
                child.kill('SIGKILL');
                child.stdout.destroy();
                child.unref();
                resolve({ ok: false, reason: 'timeout' });
            }, timeoutMs);
            child.on('error', (err) => {
                clearTimeout(timer);
                logger.warn({ error: err.message }, 'Server folders: the listing process failed');
                if (child.pid === undefined) release();
                resolve({ ok: false, reason: 'error' });
            });
            child.on('exit', release);
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (chunk) => { output += chunk; });
            child.on('close', () => {
                clearTimeout(timer);
                release();
                if (timedOut) return;
                try { resolve(JSON.parse(output)); } catch (_) { resolve({ ok: false, reason: 'error' }); }
            });
            child.stdin.on('error', () => { /* the process ended early: "close" answers */ });
            child.stdin.end(JSON.stringify(request));
        });
    }

    async function ask(mode, requested, options) {
        const wanted = readPath(requested, root);
        if (wanted.reason) return failure(wanted.reason);
        const exclude = readExclude(options && options.exclude);
        if (!exclude) return failure('error', 'The list of excluded folders is not valid');
        if (exclude.some((e) => under(wanted.path, e))) return failure('not_found');
        const answered = await inProcess({ mode, root, path: wanted.path, exclude, maxFolders });
        if (answered.ok) return { ...answered, path: wanted.path };
        if (answered.detail) logger.warn({ path: wanted.path, error: answered.detail }, 'Server folders: a folder could not be read');
        return failure(MESSAGES[answered.reason] ? answered.reason : 'error');
    }

    // The sub-folders of one folder (the root when no path is given). Never throws.
    async function list(requested, options) {
        const answered = await ask('list', requested === undefined || requested === null || requested === '' ? root : requested, options);
        if (!answered.ok) return answered;
        return {
            ok: true,
            root,
            path: answered.path,
            parent: answered.path === root ? null : answered.path.slice(0, answered.path.lastIndexOf('/')),
            folders: answered.names.map((name) => ({ name, path: `${answered.path}/${name}` })),
            truncated: answered.truncated
        };
    }

    // May this path, sent by a browser, be used as a chosen folder? { ok: true, path } gives the path to keep. No path
    // is not the root here: it is refused. Never throws.
    async function check(requested, options) {
        const answered = await ask('check', requested, options);
        return answered.ok ? { ok: true, path: answered.path } : answered;
    }

    function route(moduleId, declaredPageKeys, pageKeyOrKeys, options) {
        const pageKeys = Array.isArray(pageKeyOrKeys) ? pageKeyOrKeys : [pageKeyOrKeys];
        if (!pageKeys.length || !pageKeys.every((k) => typeof k === 'string' && declaredPageKeys.includes(k))) {
            throw new Error(`serverFolders.route: name one or more pages of module '${moduleId}' (its manifest "pages")`);
        }
        const exclude = options && options.exclude;
        if (exclude !== undefined && typeof exclude !== 'function' && !Array.isArray(exclude)) {
            throw new Error('serverFolders.route: exclude must be a list of paths or a function giving one');
        }
        // Unlike requirePage, this refuses when the answer cannot be had, and a call made by another module (for a
        // user, or in the background) is refused: browsing is for the person looking.
        const allow = async (req, res, next) => {
            try {
                if (req.user && !req.delegatedFrom && !req.user.backgroundBy) {
                    for (const pageKey of pageKeys) {
                        if ((await canAccessPage(req.user, moduleId, pageKey)) === true) return next();
                    }
                }
            } catch (err) {
                logger.warn({ module: moduleId, error: err.message }, 'Server folders: a permission could not be checked');
            }
            return res.status(403).json({ ok: false, reason: 'forbidden', error: 'You are not allowed to browse folders here' });
        };
        const handle = async (req, res) => {
            res.set('Cache-Control', 'no-store');
            let excluded = exclude;
            if (typeof exclude === 'function') {
                try {
                    excluded = await exclude(req);
                    if (!Array.isArray(excluded)) throw new Error('exclude() did not give a list');
                } catch (err) {
                    logger.warn({ module: moduleId, error: err.message }, 'Server folders: the excluded folders are not known');
                    return res.status(500).json(failure('error', 'The list of excluded folders could not be read'));
                }
            }
            const result = await list(req.query.path, { exclude: excluded });
            return res.status(result.ok ? 200 : HTTP_STATUS[result.reason]).json(result);
        };
        return [authenticate, allow, handle];
    }

    return {
        list,
        check,
        // coreApi.serverFolders of one module: route() is bound to its id and its own pages.
        forModule: (moduleId, declaredPageKeys) => Object.freeze({
            root,
            list,
            check,
            route: (pageKeyOrKeys, options) => route(moduleId, declaredPageKeys, pageKeyOrKeys, options)
        })
    };
}

module.exports = { createServerFolders, ROOT };
