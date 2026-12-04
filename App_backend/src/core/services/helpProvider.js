// The help provider: the module `help` gives core the articles its staff write, and takes what readers say about any
// help page (coreApi.registerHelpProvider, bound to that module by moduleLoader.js).
//   list(user)              -> [{ id, title, text, updated, audience: 'all'|'staff', modules: [ids] }]
//   feedback(user, message)    optional; message = { module, page, useful } or { module, page, problem }
// Core shows the articles as pages `article-<id>` of each module named (no module: general, under "core"), draws them
// like file pages and decides who reads them. Anything unclear is hidden, never shown.
const OWNER = 'help';
const ARTICLE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MODULE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_ARTICLES = 500;
const MAX_TEXT = 100 * 1024;

const pad = (n) => String(n).padStart(2, '0');
// an ISO date (or a Date) as day month year; anything else is not shown
function dayMonthYear(value) {
    const plain = typeof value === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (plain) return `${plain[3]}/${plain[2]}/${plain[1]}`;
    if (!(value instanceof Date) && !(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[T ]/.test(value))) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function normalize(article) {
    if (!article || typeof article !== 'object') return null;
    const id = String(article.id ?? '');
    const title = typeof article.title === 'string' ? article.title.trim().slice(0, 200) : '';
    const { text, modules } = article;
    if (!ARTICLE_ID.test(id) || !title || typeof text !== 'string' || Buffer.byteLength(text) > MAX_TEXT) return null;
    if (modules !== undefined && modules !== null && !Array.isArray(modules)) return null;
    const named = (modules || []).map(String);
    const ids = named.filter((m) => MODULE_ID.test(m));
    // tagged with something, but nothing usable: not turned into a general article
    if (named.length && !ids.length) return null;
    return {
        page: `article-${id}`,
        title,
        text,
        updated: dayMonthYear(article.updated),
        staffOnly: article.audience !== 'all',
        modules: ids.length ? [...new Set(ids)] : ['core']
    };
}

function createHelpProviderRegistry({ logger = console, timeoutMs = 3000 } = {}) {
    let provider = null;

    function register(moduleId, given) {
        if (moduleId !== OWNER) throw new Error(`registerHelpProvider: only the module '${OWNER}' can provide help`);
        if (!given || typeof given.list !== 'function' || (given.feedback !== undefined && typeof given.feedback !== 'function')) {
            throw new Error('registerHelpProvider: provider needs list(user); optional: feedback(user, message)');
        }
        provider = given;
    }

    function unregisterModule(moduleId) {
        if (moduleId === OWNER) provider = null;
    }

    // Never fails and never holds the help back: a provider that errs or is slow gives no articles this time.
    async function articles(user) {
        if (!provider) return [];
        let timer;
        try {
            const found = await Promise.race([
                Promise.resolve().then(() => provider.list(user)),
                new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), timeoutMs); })
            ]);
            if (!Array.isArray(found)) return [];
            const out = found.slice(0, MAX_ARTICLES).map(normalize).filter(Boolean);
            if (out.length < found.length) logger.warn && logger.warn(`help: ${found.length - out.length} article(s) from the help module could not be used`);
            return out;
        } catch (err) {
            logger.error(`help: the help module's articles could not be read: ${err.message}`);
            return [];
        } finally {
            clearTimeout(timer);
        }
    }

    const hasFeedback = () => !!(provider && provider.feedback);
    const feedback = async (user, message) => { await provider.feedback(user, message); };

    return { register, unregisterModule, articles, hasFeedback, feedback };
}

module.exports = { createHelpProviderRegistry, dayMonthYear };
