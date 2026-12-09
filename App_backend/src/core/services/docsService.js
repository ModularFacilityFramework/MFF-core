// coreApi.docs - read-only access to the shared MFF documentation for a module that needs its text (e.g. a local AI
// that searches it). Where the text comes from, first match wins (choose in index.js):
//   1. the docs/ folder of the installed "help" module, wherever the module loader put it (every deployment);
//   2. the repo's own `docs` link to ../MFF-Module-Help-Documentation/docs (a development checkout only).
// With neither, this answers "not available". A module never sees or passes a path.
//
// Only regular *.md files directly in that folder are offered. A symlink or sub-folder inside it is ignored, so
// nothing outside the folder can be reached through it. WHO may read the docs is the calling module's decision.
const fs = require('fs');
const path = require('path');

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const MAX_BYTES = 2 * 1024 * 1024;

const DEFAULT_DIR = path.join(__dirname, '..', '..', '..', '..', 'docs');

// `candidates` - [{ label, dir }] in order of preference; `docsDir` - one fixed folder (tests). The folder is chosen on
// every call, so a help module installed or removed while the backend runs is noticed.
function createDocsService({ docsDir, candidates, maxBytes = MAX_BYTES, logger = console } = {}) {
    const places = candidates || [{ label: 'the docs folder', dir: docsDir || DEFAULT_DIR }];
    const hasMarkdown = (dir) => {
        try {
            return fs.readdirSync(dir).some((n) => NAME.test(n));
        } catch (_) { return false; }
    };
    // First place that holds at least one *.md file; else the first place that is a folder at all; else null.
    function where() {
        let folderOnly = null;
        for (const place of places) {
            let isDir = false;
            try { isDir = fs.statSync(place.dir).isDirectory(); } catch (_) { /* absent */ }
            if (!isDir) continue;
            if (hasMarkdown(place.dir)) return place;
            if (!folderOnly) folderOnly = place;
        }
        return folderOnly;
    }
    // One line for the start-up log: which folder is used, or why there is none.
    function describe() {
        const place = where();
        if (place) return `docs: using ${place.label} (${place.dir})`;
        return `docs: no documentation found, coreApi.docs is not available. Looked in: ${places.map((p) => `${p.label} (${p.dir})`).join('; ')}`;
    }
    const info = (name, stat) => ({ name, size: stat.size, modified: stat.mtime.toISOString() });
    const absent = (err) => err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');

    // [{ name, size, modified }] or null when there is no docs folder here (or it cannot be read).
    async function entries() {
        const place = where();
        if (!place) return null;
        const docsDir = place.dir;
        let names;
        try {
            names = await fs.promises.readdir(docsDir);
        } catch (err) {
            if (!absent(err)) logger.error(`docs: cannot read the docs folder: ${err.code || err.message}`);
            return null;
        }
        const out = [];
        for (const name of names.filter((n) => NAME.test(n)).sort()) {
            try {
                const stat = await fs.promises.lstat(path.join(docsDir, name));
                if (stat.isFile() && stat.size <= maxBytes) out.push(info(name, stat));
            } catch (_) { /* removed while listing */ }
        }
        return out;
    }

    // { name, size, modified, text } or null (bad name, no such document, not available). Never throws.
    async function read(name) {
        if (typeof name !== 'string' || !NAME.test(name)) return null;
        let handle;
        const place = where();
        if (!place) return null;
        const docsDir = place.dir;
        try {
            // O_NOFOLLOW: a symlink is refused at open time, so it cannot be swapped in after a check.
            handle = await fs.promises.open(path.join(docsDir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size > maxBytes) return null;
            return { ...info(name, stat), text: await handle.readFile('utf8') };
        } catch (err) {
            if (!absent(err) && err.code !== 'ELOOP') logger.error(`docs: cannot read ${name}: ${err.code || err.message}`);
            return null;
        } finally {
            if (handle) await handle.close().catch(() => {});
        }
    }

    return {
        available: async () => (await entries()) !== null,
        list: async () => (await entries()) || [],
        read,
        describe
    };
}

module.exports = { createDocsService };
