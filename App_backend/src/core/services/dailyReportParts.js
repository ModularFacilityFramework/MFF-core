// Each module's part of the daily report (coreApi.registerDailyReport, bound to the module by moduleLoader.js). Core asks
// every registered module what happened in a day and checks the answer: it goes into an e-mail and a PDF, so only the
// fields below are taken, every text is kept short and every link stays inside MFF.
//   build({ day, from, to, jobStates }) -> null when the module has nothing to say, or
//     { light: 'problem' | 'watch' | 'ok', sentence, needs?: [{ text, link?: { label, path } }],
//       figures?: [{ label, value }], graph?: {...}, links?: [{ label, path }] }
// day: 'YYYY-MM-DD'; from / to: Date, the day in server time ("to" is not part of it).
// graph: { type: 'bars', title, labels, series: [{ name, values, bad? }] }   bars on top of each other
//        { type: 'line', title, labels, values, goal? }
//        { type: 'meters', title, rows: [{ name, percent, light? }] }
//        { type: 'nights', title, labels, lights }                          one light per label
// A label that is a date 'YYYY-MM-DD' is shown as dd/MM.
//
// jobStates(ids): what Slurm knows about jobs, given by the SLURM module (coreApi.registerJobStates) to every part; null
// when there is no SLURM. Read only, and no user, job or folder names: only the fields named below are passed on.
const { MAY_BE_PRIVATE } = require('./moduleRestrictions');

const TIMEOUT_MS = 60 * 1000;
const LIGHTS = ['problem', 'watch', 'ok'];
const AREAS = ['computing', 'prediction', 'data', 'people', 'other'];
const JOB_STATES_FROM = 'slurm';
const JOB_STATES_TIMEOUT_MS = 20 * 1000;
const JOB_STATES_MAX = 1000;

const line = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
const amount = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
const label = (value) => {
    const text = line(value, 40);
    const date = /^\d{4}-(\d{2})-(\d{2})$/.exec(text);
    return date ? `${date[2]}/${date[1]}` : text;
};

// A page of MFF itself: "/...", never another site.
function linkOf(value) {
    const path = String((value && value.path) || '');
    const text = line(value && value.label, 60);
    // eslint-disable-next-line no-control-regex
    if (!text || path.length > 300 || !/^\/(?![/\\])/.test(path) || /[\s\\\u0000-\u001f]/.test(path)) return null;
    return { label: text, path };
}

function graphOf(value) {
    if (!value || typeof value !== 'object') return null;
    const title = line(value.title, 80);
    const amounts = (values, length) => {
        const out = list(values, length).map(amount);
        return out.length === length && !out.includes(null) ? out : null;
    };
    if (value.type === 'bars') {
        const labels = list(value.labels, 31).map(label);
        const series = list(value.series, 3).map((s) => ({ name: line(s && s.name, 30), values: amounts(s && s.values, labels.length), bad: !!(s && s.bad) }));
        return labels.length && series.length && series.every((s) => s.values) ? { type: 'bars', title, labels, series } : null;
    }
    if (value.type === 'line') {
        const labels = list(value.labels, 62).map(label);
        const values = amounts(value.values, labels.length);
        const goal = amount(value.goal);
        return labels.length > 1 && values ? { type: 'line', title, labels, values, ...(goal ? { goal } : {}) } : null;
    }
    if (value.type === 'meters') {
        const rows = list(value.rows, 8).map((r) => ({ name: line(r && r.name, 40), percent: amount(r && r.percent), ...(r && LIGHTS.includes(r.light) ? { light: r.light } : {}) }));
        return rows.length && rows.every((r) => r.name && r.percent !== null)
            ? { type: 'meters', title, rows: rows.map((r) => ({ ...r, percent: Math.min(100, Math.round(r.percent)) })) } : null;
    }
    if (value.type === 'nights') {
        const labels = list(value.labels, 14).map(label);
        const lights = list(value.lights, labels.length);
        return labels.length && lights.length === labels.length && lights.every((l) => LIGHTS.includes(l)) ? { type: 'nights', title, labels, lights } : null;
    }
    return null;
}

async function within(ms, work, message) {
    let timer;
    try {
        return await Promise.race([
            Promise.resolve().then(work),
            new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const jobRow = ({ jobId, state, startedAt, endedAt, reason, requeued }) => ({
    jobId, state, startedAt: startedAt ?? null, endedAt: endedAt ?? null, reason: reason ?? null, requeued: !!requeued
});

// -> { part, dropped: [what was not usable] }; throws when there is no usable answer at all
function normalizePart(answer) {
    if (typeof answer !== 'object' || Array.isArray(answer)) throw new Error('the answer is not an object');
    if (!LIGHTS.includes(answer.light)) throw new Error(`"light" must be one of ${LIGHTS.join(', ')}`);
    const sentence = line(answer.sentence, 300);
    if (!sentence) throw new Error('"sentence" is empty');
    const dropped = [];
    const links = list(answer.links, 4).map(linkOf);
    if (links.includes(null)) dropped.push('a link that is not a page of MFF');
    const needs = list(answer.needs, 10).map((n) => ({ text: line(n && n.text, 200), link: n && n.link ? linkOf(n.link) : null }));
    if (needs.some((n, i) => n.text && answer.needs[i].link && !n.link)) dropped.push('a link that is not a page of MFF');
    const graph = graphOf(answer.graph);
    if (answer.graph && !graph) dropped.push('the graph');
    return {
        part: {
            light: answer.light,
            sentence,
            needs: needs.filter((n) => n.text),
            figures: list(answer.figures, 4).map((f) => ({ label: line(f && f.label, 30), value: line(f && f.value, 20) })).filter((f) => f.label && f.value),
            graph,
            links: links.filter(Boolean)
        },
        dropped
    };
}

function createDailyReportParts({ timeoutMs = TIMEOUT_MS, jobStatesTimeoutMs = JOB_STATES_TIMEOUT_MS, logger } = {}) {
    const builders = new Map();
    let slurmStates = null;
    const log = () => logger || require('./logger').getLogger('daily-report');

    // Desk is private to its user and is never in a report.
    function register(moduleId, build, options) {
        if (typeof build !== 'function') throw new Error('registerDailyReport: a function is needed');
        if (MAY_BE_PRIVATE.includes(moduleId)) {
            log().warn({ moduleId }, 'registerDailyReport: a private module is never in the daily report');
            return false;
        }
        const area = options && AREAS.includes(options.area) ? options.area : 'other';
        builders.set(moduleId, { build, area });
        return true;
    }

    function registerJobStates(moduleId, read) {
        if (typeof read !== 'function') throw new Error('registerJobStates: a function is needed');
        if (moduleId !== JOB_STATES_FROM) {
            log().warn({ moduleId }, `registerJobStates: only the ${JOB_STATES_FROM} module can give job states`);
            return false;
        }
        slurmStates = read;
        return true;
    }

    async function jobStates(ids) {
        if (!Array.isArray(ids) || ids.length > JOB_STATES_MAX || !ids.every((id) => Number.isInteger(id) && id > 0)) {
            throw new Error(`jobStates: up to ${JOB_STATES_MAX} job numbers are needed`);
        }
        const read = slurmStates;
        if (!read) throw new Error('jobStates: SLURM is not there');
        if (!ids.length) return [];
        const rows = await within(jobStatesTimeoutMs, () => read([...new Set(ids)]), 'jobStates: no answer from SLURM in time');
        return (Array.isArray(rows) ? rows : []).filter((row) => row && typeof row === 'object').map(jobRow);
    }

    const unregisterModule = (moduleId) => {
        builders.delete(moduleId);
        if (moduleId === JOB_STATES_FROM) slurmStates = null;
    };
    const registered = () => [...builders].map(([moduleId, { area }]) => ({ moduleId, area }));

    // -> { state: 'answered', part } | { state: 'nothing' } | { state: 'failed', reason }. Never throws.
    async function collect(moduleId, { day, from, to }) {
        const builder = builders.get(moduleId);
        if (!builder) return { state: 'nothing' };
        try {
            const answer = await within(timeoutMs, () => builder.build({ day, from: new Date(from), to: new Date(to), jobStates: slurmStates ? jobStates : null }),
                `no answer within ${Math.round(timeoutMs / 1000)} seconds`);
            if (answer === null || answer === undefined) return { state: 'nothing' };
            const { part, dropped } = normalizePart(answer);
            if (dropped.length) log().warn({ moduleId, dropped }, 'daily report: part of a module\'s answer was left out');
            return { state: 'answered', part };
        } catch (err) {
            const reason = line(err && err.message, 200);
            log().warn({ moduleId, reason }, 'daily report: a module did not answer');
            return { state: 'failed', reason };
        }
    }

    return { register, registerJobStates, unregisterModule, registered, collect };
}

let instance;
const getDailyReportParts = () => (instance = instance || createDailyReportParts());

module.exports = { createDailyReportParts, getDailyReportParts, normalizePart, AREAS };
