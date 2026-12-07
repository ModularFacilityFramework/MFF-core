// User help: plain-language pages for facility users. The module `help` holds the text (its docs, and the facility
// wiki it writes them to) and hands it to core as a "help source" (services/helpProvider.js):
//   modules()        -> [module ids that have help]
//   pages(moduleId)  -> [{ page, markdown }]                        the file format, docs/help/README.md
//                    or [{ page, title, updated, audience, parts: [{ anchor, level, title, audience, html }] }]
//   tips(moduleId)   -> the text of tips.md, or null
// This service makes the help of it, and takes staff-only text out BEFORE it leaves the server for anyone who is not
// staff. A part (and its sub-sections) that is not audience "all" is staff-only: anything unclear is hidden.
// The html of a part is cleaned again by the viewer before it is drawn (userHelp/HelpHtml.js).
const { dayMonthYear } = require('./helpProvider');

const MAX_BYTES = 100 * 1024;           // of a markdown page
const MAX_HTML = 8 * 1024 * 1024;       // of a page in parts, its pictures included
const MAX_PARTS = 500;
const MODULE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PAGE = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const ANCHOR = /^[a-z0-9-]{1,100}$/;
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

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const htmlText = (html) => html
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
        const code = parseInt(e.slice(e[1] === 'x' || e[1] === 'X' ? 2 : 1), e[1] === 'x' || e[1] === 'X' ? 16 : 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();

// The parts of a page as this person may read them. A staff-only heading takes its sub-sections with it.
function readableParts(given, staff) {
    const out = [];
    let hidden = 0;   // the level of the staff heading whose sub-sections are being passed over
    for (const raw of given.slice(0, MAX_PARTS)) {
        if (!raw || typeof raw.html !== 'string') continue;
        const level = Number.isInteger(raw.level) && raw.level >= 0 && raw.level <= 6 ? raw.level : 0;
        if (level && hidden && level <= hidden) hidden = 0;
        const staffOnly = raw.audience !== 'all' || (hidden > 0 && level > hidden);
        if (staffOnly && level && !hidden) hidden = level;
        if (staffOnly && !staff) continue;
        out.push({
            anchor: typeof raw.anchor === 'string' && ANCHOR.test(raw.anchor) ? raw.anchor : '',
            level,
            title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : '',
            html: raw.html,
            ...(staffOnly ? { staff: true } : {})
        });
    }
    return out;
}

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

function createHelpService({ source, maxBytes = MAX_BYTES, maxHtml = MAX_HTML, logger = console } = {}) {
    const skip = (what) => { logger.warn && logger.warn(`help: ${what}`); };

    // The pages the source has for this module, by name; one that cannot be used is left out.
    async function pagesOf(moduleId) {
        const given = await source.pages(moduleId);
        const out = new Map();
        for (const raw of Array.isArray(given) ? given : []) {
            const name = raw && typeof raw.page === 'string' ? raw.page : '';
            if (!PAGE.test(name) || name === 'tips' || out.has(name)) continue;
            if (typeof raw.markdown === 'string') {
                if (Buffer.byteLength(raw.markdown) > maxBytes) { skip(`${moduleId}/${name} is over ${maxBytes} bytes, not shown`); continue; }
            } else if (Array.isArray(raw.parts)) {
                const size = raw.parts.reduce((sum, p) => sum + (p && typeof p.html === 'string' ? p.html.length : 0), 0);
                if (size > maxHtml) { skip(`${moduleId}/${name} is over ${maxHtml} bytes, not shown`); continue; }
            } else continue;
            out.set(name, raw);
        }
        return out;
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

    // A page of the source as this person may read it, or null.
    function load(name, raw, staff) {
        if (typeof raw.markdown === 'string') {
            const { meta, body } = splitFrontMatter(raw.markdown);
            const staffPage = String(meta.audience || '').trim().toLowerCase() === 'staff';
            return build({ name, title: meta.title, updated: meta.updated, staffPage, body }, staff);
        }
        const staffPage = raw.audience !== 'all';
        if (staffPage && !staff) return null;
        const parts = readableParts(raw.parts, staff);
        const first = parts.find((p) => p.level > 0);
        return {
            page: name,
            title: (typeof raw.title === 'string' && raw.title.trim().slice(0, 200)) || (first && first.title) || name,
            updated: /^\d{2}\/\d{2}\/\d{4}$/.test(raw.updated) ? raw.updated : dayMonthYear(raw.updated),
            ...(staffPage ? { staff: true } : {}),
            parts,
            sections: parts.map((p) => ({
                level: p.level, title: p.title, anchor: p.anchor,
                text: htmlText(p.level ? p.html.replace(/<h([1-6])\b[\s\S]*?<\/h\1\s*>/i, ' ') : p.html)
            }))
        };
    }

    // An article of the help module (services/helpProvider.js), drawn like a file page.
    const articlePage = (a, staff) => {
        const found = build({ name: a.page, title: a.title, updated: a.updated, staffPage: a.staffOnly, body: a.text.replace(/\r\n?/g, '\n') }, staff);
        return found && { ...found, article: true };
    };

    // overview first, the tab pages by title, then the help module's articles, questions and what's new
    const rank = (p) => ({ overview: 0, faq: 3, 'whats-new': 4 }[p.page] ?? (p.article ? 2 : 1));

    // `closed`: the names of the module's own pages (manifest "pages") this person does not have; help named after one
    // of them is not theirs either
    // `articles`: those of this module; a page of the source with the same name wins
    async function loadAll(moduleId, staff, closed, articles) {
        const given = await pagesOf(moduleId);
        const own = [...given].filter(([name]) => !closed.has(name)).map(([name, raw]) => load(name, raw, staff));
        const added = articles.filter((a) => !given.has(a.page)).map((a) => articlePage(a, staff));
        return [...own, ...added].filter(Boolean)
            .sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }));
    }

    // The ids of the modules that have help (whoever may see them is the caller's decision).
    async function listModules() {
        const ids = await source.modules();
        return [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && MODULE_ID.test(id)))].sort();
    }

    // { module, pages: [{ page, title, updated, anchors }], tips } or null when this person has no help to read there
    async function getModule(moduleId, { staff = false, closed = new Set(), articles = [] } = {}) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return null;
        const pages = await loadAll(moduleId, staff, closed, articles);
        const tipsText = await source.tips(moduleId);
        let tips = {};
        if (typeof tipsText === 'string' && Buffer.byteLength(tipsText) <= maxBytes) {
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
        const name = String(page || '').toLowerCase();
        if (!PAGE.test(name) || name === 'tips' || closed.has(name)) return null;
        const given = await pagesOf(moduleId);
        const article = articles.find((a) => a.page === name);
        // a page of the source with the same name wins, even one this person may not read
        const found = given.has(name) ? load(name, given.get(name), staff) : (article ? articlePage(article, staff) : null);
        if (!found) return null;
        const { sections: _sections, ...rest } = found;
        return { module: moduleId, ...rest };
    }

    // [{ page, title, anchor, heading, snippet }]: sections that hold every word asked for
    async function search(moduleId, query, { staff = false, closed = new Set(), articles = [], limit = 30 } = {}) {
        if (typeof moduleId !== 'string' || !MODULE_ID.test(moduleId)) return [];
        const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
        if (!words.length) return [];
        const out = [];
        for (const page of await loadAll(moduleId, staff, closed, articles)) {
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
