// Timings of what a person does on a program's screen (the Nucleo screens: coreApi.ui.ScreenHost), measured in the
// browser and sent in small batches to POST /api/screens/stats. One JSON line per user action is appended to a log on
// the server, so a slow screen can be looked at with numbers:
//
//   App_backend/logs/screen-stats-DDMMYYYY.jsonl          (SCREEN_STATS_DIR in App_backend/.env moves the folder)
//
// A line: { at, user, userId, module, app, screen, action, event, totalMs,
//           steps:  [{ kind: 'step'|'read', name, sentMs, replyMs, ok, bytes, coreMs, nucleoMs, screenMs }],
//           images: [{ drawnMs, ok, bytes, cached, coreMs, nucleoMs }] }
// All ms are from the click (sentMs: the request was sent; replyMs: its answer arrived; drawnMs: the picture was
// drawn). coreMs is the whole time core took for that request, nucleoMs the part spent waiting for Nucleo, screenMs
// the part spent fetching the screen's description (only when it was not already known); the server states them in
// the Server-Timing header of its answer.
//
// What is never written: tokens, addresses, file paths, arguments or answers. Only names the screen's own bindings
// use, numbers, and the signed-in user's name. Every entry is checked against the module's declared screens and the
// user's access first, each name must be a plain name (or it is left out), and the number of entries per user per minute and the
// size of a day's file are limited, so this cannot be used to fill the disk.
const fs = require('fs');
const path = require('path');

const MAX_ENTRIES_PER_BATCH = 50;
const MAX_ROWS = 30;                      // steps, and images, of one action
const MAX_MS = 60 * 60 * 1000;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const PER_MINUTE = 300;                   // entries accepted per user per minute
const MAX_FILE_BYTES = 50 * 1024 * 1024;  // one day's file
// A name here is one of the screen's own: a quick request, an event, a module, an app or a screen. Anything else
// (a URL, a path, a token pasted into a name) is not a name and is left out, never cleaned up and kept.
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

const text = (value) => (typeof value === 'string' && NAME.test(value) ? value : '');
const ms = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value * 10) / 10, MAX_MS) : null);
const size = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), MAX_BYTES) : null);

// Only the numbers that are there are kept.
const numbers = (source, fields, convert = ms) => {
    const out = {};
    for (const field of fields) {
        const n = convert(source && source[field]);
        if (n !== null) out[field] = n;
    }
    return out;
};

function cleanStep(step) {
    if (!step || typeof step !== 'object') return null;
    return {
        kind: step.kind === 'read' ? 'read' : 'step',
        name: text(step.name),
        ...numbers(step, ['sentMs', 'replyMs', 'coreMs', 'nucleoMs', 'screenMs']),
        ...numbers(step, ['bytes'], size),
        ok: step.ok !== false
    };
}

function cleanImage(image) {
    if (!image || typeof image !== 'object') return null;
    return {
        ...numbers(image, ['drawnMs', 'coreMs', 'nucleoMs']),
        ...numbers(image, ['bytes'], size),
        ...(typeof image.cached === 'boolean' ? { cached: image.cached } : {}),
        ok: image.ok !== false
    };
}

const two = (n) => String(n).padStart(2, '0');
const fileName = (date) => `screen-stats-${two(date.getDate())}${two(date.getMonth() + 1)}${date.getFullYear()}.jsonl`;

function createScreenStatsService({ authorize, dir, now = () => new Date(), logger = console, fsImpl = fs }) {
    const windows = new Map();           // userId -> { start, count }
    let told = false;

    function allowed(userId, count) {
        const t = now().getTime();
        const w = windows.get(userId);
        if (!w || t - w.start >= 60000) {
            windows.set(userId, { start: t, count: Math.min(count, PER_MINUTE) });
            return Math.min(count, PER_MINUTE);
        }
        const room = Math.max(0, PER_MINUTE - w.count);
        w.count += Math.min(count, room);
        return Math.min(count, room);
    }

    // The lines for the entries that are valid and for screens this user may use.
    async function lines(user, entries) {
        const out = [];
        const known = new Map();
        for (const e of entries) {
            if (!e || typeof e !== 'object') continue;
            const module = text(e.module);
            const app = text(e.app);
            const screen = text(e.screen);
            if (!module || !app || !screen) continue;
            const key = `${module}|${app}|${screen}`;
            if (!known.has(key)) {
                known.set(key, await authorize(user, module, app, screen).then(() => true, () => false));
            }
            if (!known.get(key)) continue;
            const steps = (Array.isArray(e.steps) ? e.steps : []).slice(0, MAX_ROWS).map(cleanStep).filter(Boolean);
            const images = (Array.isArray(e.images) ? e.images : []).slice(0, MAX_ROWS).map(cleanImage).filter(Boolean);
            if (!steps.length && !images.length) continue;
            out.push(JSON.stringify({
                at: now().toISOString(),
                user: String(user.username || '').replace(/[^A-Za-z0-9_.@-]/g, '').slice(0, 64),
                userId: user.id,
                module, app, screen,
                action: text(e.action),
                event: text(e.event),
                ...numbers(e, ['totalMs']),
                steps, images
            }));
        }
        return out;
    }

    // { accepted } - the number of entries written. Never throws to the route: a log that cannot be written is
    // reported once and the answer is still ok (the screen must not be affected by its own measuring).
    async function record(user, body) {
        const list = body && Array.isArray(body.entries) ? body.entries.slice(0, MAX_ENTRIES_PER_BATCH) : null;
        if (!list) return { accepted: 0 };
        const room = allowed(user.id, list.length);
        const written = await lines(user, list.slice(0, room));
        if (!written.length) return { accepted: 0 };
        try {
            await fsImpl.promises.mkdir(dir, { recursive: true, mode: 0o750 });
            const file = path.join(dir, fileName(now()));
            let current = 0;
            try { current = (await fsImpl.promises.stat(file)).size; } catch (_) { /* a new day's file */ }
            if (current >= MAX_FILE_BYTES) {
                if (!told) { told = true; logger.warn && logger.warn({ file }, 'screen stats: the day\'s file is full, nothing more is written today'); }
                return { accepted: 0 };
            }
            told = false;
            await fsImpl.promises.appendFile(file, `${written.join('\n')}\n`, { mode: 0o640 });
            return { accepted: written.length };
        } catch (err) {
            if (!told) { told = true; logger.warn && logger.warn({ error: String(err && err.message) }, 'screen stats: the log cannot be written'); }
            return { accepted: 0 };
        }
    }

    return { record, fileName };
}

module.exports = { createScreenStatsService, fileName };
