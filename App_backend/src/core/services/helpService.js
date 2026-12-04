// User help: plain-language pages for facility users, written by each module and kept in the MFF-docs checkout as
// docs/help/<module id>/*.md (core's own in docs/help/core/). The format is docs/help/README.md. This service reads
// it, and takes staff-only text out BEFORE it leaves the server for anyone who is not staff.
//
// Only regular *.md files directly in a module's own folder are read: a symlinked folder or file, a sub-folder or a
// name with upper-case letters is ignored, so nothing outside docs/help can be reached.
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', '..', '..', '..', 'docs', 'help');
const MAX_BYTES = 100 * 1024;
const MODULE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PAGE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];
// Any comment that starts with "staff" opens a block and "/staff" closes it, however it is spaced or worded: a typing
// slip must hide text, never show it.
const STAFF_MARK = /<!--\s*(\/?)\s*staff\b[\s\S]*?-->/gi;
const OPEN = '<!-- staff -->';
const CLOSE = '<!-- /staff -->';

const isStaff = (user) => !!user && (user.roles || []).some((r) => STAFF_ROLES.includes(r));

// Front matter between two "---" lines. { meta, body }
function splitFrontMatter(text) {
    const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
    const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(clean);
    if (!m) return { meta: {}, body: clean };
    const meta = {};
    m[1].split('\n').forEach((line) => {
        const f = /^([A-Za-z_]+)\s*:\s*(.*?)\s*$/.exec(line);
        if (f) meta[f[1].toLowerCase()] = f[2].replace(/^(["'])(.*)\1$/, '$2');
    });
    return { meta, body: clean.slice(m[0].length) };
}

// For staff: every staff block kept, between the two canonical marker lines (the viewer draws it as a staff box).
// For everyone else: removed. A block that is never closed runs to the end. Every other HTML comment is removed.
function applyAudience(body, staff) {
    let out = '';
    let at = 0;
    let depth = 0;
    STAFF_MARK.lastIndex = 0;
    let m;
    const plain = (chunk) => chunk.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    while ((m = STAFF_MARK.exec(body))) {
        const chunk = body.slice(at, m.index);
        if (depth === 0 || staff) out += plain(chunk);
        at = m.index + m[0].length;
        if (!m[1]) {
            if (depth === 0 && staff) out += `\n${OPEN}\n`;
            depth += 1;
        } else if (depth > 0) {
            depth -= 1;
            if (depth === 0 && staff) out += `\n${CLOSE}\n`;
        }
    }
    if (depth === 0 || staff) out += plain(body.slice(at));
    if (depth > 0 && staff) out += `\n${CLOSE}\n`;
    return out;
}

const plainText = (md) => md
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/\{#[a-z0-9-]+\}/g, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
    .replace(/[*_`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

// The page cut at its headings: [{ level, title, anchor, text }] (the first is what comes before any heading).
// A "#" inside a code block is not a heading.
function sections(markdown) {
    const out = [{ level: 0, title: '', anchor: '', lines: [] }];
    let fenced = false;
    markdown.split('\n').forEach((line) => {
        if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
        const h = !fenced && /^(#{1,6})\s+(.*?)(?:\s*\{#([a-z0-9-]+)\})?\s*#*\s*$/.exec(line);
        if (h) out.push({ level: h[1].length, title: plainText(h[2]), anchor: h[3] || '', lines: [] });
        else out[out.length - 1].lines.push(line);
    });
    return out.map(({ lines, ...s }) => ({ ...s, text: plainText(lines.join('\n')) }));
}

// tips.md: "## <tab key>" (or "## common"), then "- key: text" or "- key (staff): text". Plain text, at most 200 long.
function parseTips(markdown, staff) {
    const tips = {};
    let group = null;
    let hidden = false;
    markdown.split('\n').forEach((line) => {
        if (line.trim() === OPEN) { hidden = true; return; }
        if (line.trim() === CLOSE) { hidden = false; return; }
        const h = /^##\s+(.*?)(?:\s*\{#[a-z0-9-]+\})?\s*$/.exec(line);
        if (h) { group = h[1].trim().toLowerCase(); return; }
        const t = /^\s*[-*]\s+([A-Za-z0-9_.-]+)\s*(\(\s*staff[^)]*\))?\s*:\s*(\S.*)$/i.exec(line);
        if (!group || !t) return;
        const staffOnly = !!t[2] || hidden;
        if (staffOnly && !staff) return;
        if (!Object.prototype.hasOwnProperty.call(tips, group)) tips[group] = Object.create(null);
        tips[group][t[1]] = { text: t[3].trim().slice(0, 200), ...(staffOnly ? { staff: true } : {}) };
    });
    return tips;
}

function createHelpService({ helpDir = DEFAULT_DIR, maxBytes = MAX_BYTES, logger = console } = {}) {
    const absent = (err) => err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
    const warn = (what, err) => {
        if (!absent(err) && err.code !== 'ELOOP') logger.error(`help: ${what}: ${err.code || err.message}`);
    };

    async function moduleDir(moduleId) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return null;
        const dir = path.join(helpDir, moduleId);
        try {
            return (await fs.promises.lstat(dir)).isDirectory() ? dir : null;
        } catch (err) { warn(`cannot read the folder of ${moduleId}`, err); return null; }
    }

    async function readText(dir, name) {
        let handle;
        try {
            handle = await fs.promises.open(path.join(dir, `${name}.md`), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
            const stat = await handle.stat();
            if (!stat.isFile()) return null;
            if (stat.size > maxBytes) { logger.warn && logger.warn(`help: ${path.basename(dir)}/${name}.md is over ${maxBytes} bytes, not shown`); return null; }
            return await handle.readFile('utf8');
        } catch (err) {
            warn(`cannot read ${path.basename(dir)}/${name}.md`, err);
            return null;
        } finally {
            if (handle) await handle.close().catch(() => {});
        }
    }

    // A page as this person may read it, or null (a staff page and they are not staff).
    function build({ name, title, updated, staffPage, body }, staff) {
        if (staffPage && !staff) return null;
        const markdown = applyAudience(body, staff).trim();
        const parts = sections(markdown);
        const first = parts.find((s) => s.level > 0);
        return {
            page: name,
            title: title || (first && first.title) || name,
            // only a day month year date is ever passed on
            updated: /^\d{2}\/\d{2}\/\d{4}$/.test(updated || '') ? updated : null,
            ...(staffPage ? { staff: true } : {}),
            markdown,
            sections: parts
        };
    }

    // The page of a file, or null (no such file, or not for this person).
    async function load(dir, name, staff) {
        const text = await readText(dir, name);
        if (text === null) return null;
        const { meta, body } = splitFrontMatter(text);
        const staffPage = String(meta.audience || '').trim().toLowerCase() === 'staff';
        return build({ name, title: meta.title, updated: meta.updated, staffPage, body }, staff);
    }

    // An article of the help module (services/helpProvider.js), drawn like a file page.
    const articlePage = (a, staff) => {
        const found = build({ name: a.page, title: a.title, updated: a.updated, staffPage: a.staffOnly, body: a.text.replace(/\r\n?/g, '\n') }, staff);
        return found && { ...found, article: true };
    };

    async function pageNames(dir) {
        try {
            const entries = await fs.promises.readdir(dir, { withFileTypes: true });
            return entries.filter((e) => e.isFile() && e.name.endsWith('.md'))
                .map((e) => e.name.slice(0, -3))
                .filter((n) => PAGE.test(n) && n !== 'tips')
                .sort();
        } catch (err) { warn(`cannot list ${path.basename(dir)}`, err); return []; }
    }

    // overview first, the tab pages by title, then the help module's articles, questions and what's new
    const rank = (p) => ({ overview: 0, faq: 3, 'whats-new': 4 }[p.page] ?? (p.article ? 2 : 1));

    // `closed`: the names of the module's own pages (manifest "pages") this person does not have; help named after one
    // of them is not theirs either
    // `articles`: those of this module; a file of the same name wins
    async function loadAll(dir, staff, closed, articles) {
        const names = dir ? await pageNames(dir) : [];
        const files = await Promise.all(names.filter((n) => !closed.has(n)).map((n) => load(dir, n, staff)));
        const added = articles.filter((a) => !names.includes(a.page)).map((a) => articlePage(a, staff));
        return [...files, ...added].filter(Boolean)
            .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }));
    }

    // The ids of the modules that have a help folder (whoever may see them is the caller's decision).
    async function listModules() {
        try {
            const entries = await fs.promises.readdir(helpDir, { withFileTypes: true });
            return entries.filter((e) => e.isDirectory() && MODULE_ID.test(e.name)).map((e) => e.name).sort();
        } catch (err) { warn('cannot read the help folder', err); return []; }
    }

    // { module, pages: [{ page, title, updated, anchors }], tips } or null when this person has no help to read there
    async function getModule(moduleId, { staff = false, closed = new Set(), articles = [] } = {}) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return null;
        const dir = await moduleDir(moduleId);
        if (!dir && !articles.length) return null;
        const pages = await loadAll(dir, staff, closed, articles);
        const tipsText = dir ? await readText(dir, 'tips') : null;
        let tips = {};
        if (tipsText !== null) {
            const { meta, body } = splitFrontMatter(tipsText);
            if (staff || String(meta.audience || '').trim().toLowerCase() !== 'staff') tips = parseTips(applyAudience(body, staff), staff);
        }
        closed.forEach((name) => { delete tips[name]; });
        if (!pages.length && !Object.keys(tips).length) return null;
        return {
            module: moduleId,
            pages: pages.map((p) => ({
                page: p.page, title: p.title, updated: p.updated, ...(p.staff ? { staff: true } : {}),
                anchors: p.sections.filter((s) => s.anchor).map((s) => ({ id: s.anchor, title: s.title, level: s.level }))
            })),
            tips
        };
    }

    async function getPage(moduleId, page, { staff = false, closed = new Set(), articles = [] } = {}) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return null;
        const dir = await moduleDir(moduleId);
        const name = String(page || '').toLowerCase();
        if (!PAGE.test(name) || name === 'tips' || closed.has(name)) return null;
        const article = articles.find((a) => a.page === name);
        // a file of the same name wins, even one this person may not read
        const file = dir && (await pageNames(dir)).includes(name);
        const found = file ? await load(dir, name, staff) : (article ? articlePage(article, staff) : null);
        if (!found) return null;
        const { sections: _sections, ...rest } = found;
        return { module: moduleId, ...rest };
    }

    // [{ page, title, anchor, heading, snippet }]: sections that hold every word asked for
    async function search(moduleId, query, { staff = false, closed = new Set(), articles = [], limit = 30 } = {}) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return [];
        const dir = await moduleDir(moduleId);
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
        if ((!dir && !articles.length) || !words.length) return [];
        const out = [];
        for (const page of await loadAll(dir, staff, closed, articles)) {
            let anchor = '';
            for (const section of page.sections) {
                // a heading without its own anchor opens at the nearest anchor above it
                if (section.anchor) anchor = section.anchor;
                const hay = `${section.level ? section.title : page.title} ${section.text}`.toLowerCase();
                if (!words.every((w) => hay.includes(w))) continue;
                const at = Math.max(0, section.text.toLowerCase().indexOf(words[0]) - 60);
                const snippet = `${at ? '…' : ''}${section.text.slice(at, at + 160)}${section.text.length > at + 160 ? '…' : ''}`;
                out.push({ page: page.page, title: page.title, anchor, heading: section.title, snippet });
                if (out.length >= limit) return out;
            }
        }
        return out;
    }

    return { listModules, getModule, getPage, search };
}

module.exports = { createHelpService, isStaff, applyAudience, parseTips, STAFF_ROLES };
