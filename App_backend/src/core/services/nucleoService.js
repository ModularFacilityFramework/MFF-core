// Nucleo (the facility's job service, 0.10.0 or later): a module asks it to run a task, reads its state and cancels
// it, or (0.15.0 or later) asks it a "quick request" and gets the answer at once (coreApi.nucleo). Core alone knows
// where Nucleo is and signs in to it; a module never sees the token. It may read the address (coreApi.nucleo.address())
// to reach Nucleo with a credential of its own, e.g. an instrument client; core's token is never shared.
//
// Configuration, in App_backend/.env only:
//   NUCLEO_URL      e.g. http://127.0.0.1:8740
//   NUCLEO_TOKEN    the service token for this deployment. Nucleo's clients file holds it too, and says there which
//                   Unix accounts it may act for ("users"), which tasks it may submit, which quick requests it may ask
//                   ("quick") and how the projects are named.
// Every request also carries X-Nucleo-On-Behalf-Of: an MFF username. The job runs as the Unix account of that name, so
// every job is a real user's. Projects and submit keys are each user's own in Nucleo: a job is always asked about,
// and cancelled, in the name that submitted it.
//
// A quick request is for reading something live. Core keeps nothing of it: no row, no cache, no second try. Which
// account Nucleo runs it as is Nucleo's rule (0.15.0: the user named in the header, like a job).
//
// Rules:
//  - a module may only ask the app/request pairs its manifest "nucleoQuick" lists;
//  - a module may only start the app/task pairs its manifest "nucleoTasks" lists, and only ever sees its own jobs;
//  - a module is given core's job number, kept in core_nucleo_jobs with what Nucleo calls the job;
//  - with a "key", there is at most one unfinished job per module and key, held twice over: by a unique index here and
//    by Nucleo's own submit key. Two scans of one folder at once must never happen;
//  - nothing here throws to a module: every result is { ok: true, ... } or { ok: false, reason, error }.
//
// A finished job's results (coreApi.nucleo.result(jobId)): the "results" of its outputs.json, read in the submitter's name.
// The AI training-data store (0.16.0, coreApi.nucleo.training) is read and reviewed only, over the calls listed in
// nucleoTrainingRules.js, by a module whose manifest "nucleoTraining" says so. Nobody's Unix account is involved, so
// these calls carry X-Nucleo-Actor (the MFF person acting, which core alone fills in) and no On-Behalf-Of. Nucleo's
// clients file gives core's token its "training" rights. Core keeps nothing of what it reads.
//
// A submit whose answer was lost (timeout, restart) may or may not have created the job. Its row stays 'submitting'
// and the job is looked up in Nucleo by its key: found = taken over; still not there once the request cannot be on its
// way any more = recorded as failed. The same user may submit that key again at any time, because Nucleo answers with
// that user's unfinished job of the key instead of starting a second one. Nucleo cannot do that across users: another
// user gets the unconfirmed job until it is certain that it never arrived.
const crypto = require('crypto');
const { readTrainingCall, readBody, IMAGE_SHA, IMAGE_SIZES, IMAGE_TYPES } = require('./nucleoTrainingRules');

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const PROJECT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const FINAL = new Set(['succeeded', 'failed', 'cancelled']);
// What a module is told. 'submitting' is core's own state until Nucleo has answered.
const STATES = {
    submitting: 'queued', draft: 'queued', waiting: 'queued', queued: 'queued',
    running: 'running', paused: 'running', finishing: 'running',
    succeeded: 'done', failed: 'failed', cancelled: 'cancelled'
};
const MAX_PARAMS_BYTES = 256 * 1024;
const MAX_ARGS_BYTES = 64 * 1024;                 // of a quick request
const MAX_QUICK_ANSWER_BYTES = 4 * 1024 * 1024;
const MAX_RESULT_FILE_BYTES = 8 * 1024 * 1024;    // a job's outputs.json, read for its "results"
const MAX_KEY = 128;
const MAX_NUCLEO_KEY = 200;     // what Nucleo takes
const MAX_TITLE = 200;
const MAX_ERROR = 1000;
const MAX_IDS = 500;
const MAX_TRAINING_BODY_BYTES = 64 * 1024 * 1024;       // what Nucleo takes on /training (0.17.0)
// An edit is answered with the whole record, so this is above the body: a record's frames can add up to 80 MiB.
const MAX_TRAINING_ANSWER_BYTES = 96 * 1024 * 1024;
const MAX_TRAINING_IMAGE_BYTES = 64 * 1024 * 1024;      // Nucleo's own limit for a stored image
const TRAINING_TIMEOUT_MS = 60000;
const MAX_ACTOR = 128;
// A username that can be sent as it is. It names the account a job runs as, so it is never cut, trimmed or re-written.
const ACCOUNT_NAME = /^[\x21-\x7e]{1,128}$/;
const TIMEOUT_MS = 20000;
const QUICK_TIMEOUT_MS = 35000;   // Nucleo itself stops a quick request after 30 s
const IN_FLIGHT_MS = 120000;    // after this a submit without an answer cannot still arrive
const CLOCK_SLACK_MS = 300000;

const TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS core_nucleo_jobs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        ref CHAR(16) NOT NULL,
        module_id VARCHAR(64) NOT NULL,
        caller_key VARCHAR(128) NULL,
        active_key VARCHAR(128) NULL,
        app VARCHAR(64) NOT NULL,
        task VARCHAR(64) NOT NULL,
        title VARCHAR(255) NOT NULL,
        params_json MEDIUMTEXT NOT NULL,
        requested_by BIGINT NULL,
        on_behalf_of VARCHAR(128) NOT NULL,
        project VARCHAR(255) NULL,
        job VARCHAR(32) NULL,
        nucleo_state VARCHAR(16) NOT NULL,
        progress_json TEXT NULL,
        error VARCHAR(1000) NULL,
        created_at DATETIME NOT NULL,
        started_at DATETIME NULL,
        ended_at DATETIME NULL,
        UNIQUE KEY uq_nucleo_job_ref (ref),
        UNIQUE KEY uq_nucleo_active_key (module_id, active_key),
        KEY idx_nucleo_module_key (module_id, caller_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
`;

// schema.sql is the source of truth for new installs; this gives a deployment that predates the table the same one.
async function ensureNucleoSchema(run) {
    await run(TABLE_SQL);
}

// A manifest list of { app, <field> } pairs. A bad entry is dropped (logged).
function normalizePairs(list, moduleId, manifestKey, field) {
    if (list === undefined) return [];
    if (!Array.isArray(list)) {
        console.warn(`Module '${moduleId}': manifest "${manifestKey}" is present but not an array - ignoring it`);
        return [];
    }
    const out = [];
    for (const entry of list) {
        if (!entry || typeof entry.app !== 'string' || typeof entry[field] !== 'string' || !NAME.test(entry.app) || !NAME.test(entry[field])) {
            console.warn(`Module '${moduleId}': dropped an invalid "${manifestKey}" entry ({ "app", "${field}" }: letters, digits, "_", "-", ".") - ${JSON.stringify(entry)}`);
            continue;
        }
        if (!out.some((t) => t.app === entry.app && t[field] === entry[field])) out.push({ app: entry.app, [field]: entry[field] });
    }
    return out;
}
// module.manifest.json "nucleoTasks": [{ "app": "guidamx", "task": "rawscan" }]
const normalizeNucleoTasks = (list, moduleId) => normalizePairs(list, moduleId, 'nucleoTasks', 'task');
// module.manifest.json "nucleoQuick": [{ "app": "crystaleye", "request": "formats.list" }]
const normalizeNucleoQuick = (list, moduleId) => normalizePairs(list, moduleId, 'nucleoQuick', 'request');

class NucleoError extends Error {
    // reason: not_configured | unreachable | refused | not_found | invalid_params | error. sent: false only when the
    // request certainly never reached Nucleo or Nucleo answered that it did not do it.
    constructor(reason, message, { status = null, code = null, sent = false } = {}) {
        super(message);
        Object.assign(this, { reason, status, code, sent });
    }
}
const invalid = (message) => new NucleoError('invalid_params', message);
const failure = (err, extra = {}) => ({ ok: false, reason: err.reason, error: err.message, ...(err.jobId ? { jobId: err.jobId } : {}), ...extra });

// Read on every call, so a test (or a later change of the environment) is seen.
// NUCLEO_URL as a plain http(s) address without a trailing "/" or "/api/v1", or '' (not set, or not usable).
function readAddress(env) {
    const url = String(env.NUCLEO_URL || '').trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
    if (!url) return '';
    let parsed;
    try { parsed = new URL(url); } catch (_) { parsed = null; }
    return parsed && /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password && !parsed.search && !parsed.hash ? url : '';
}

function readConfig(env) {
    const url = String(env.NUCLEO_URL || '').trim().replace(/\/+$/, '').replace(/\/api\/v1$/, '');
    const token = String(env.NUCLEO_TOKEN || '').trim();
    const missing = [['NUCLEO_URL', url], ['NUCLEO_TOKEN', token]].filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) return { problem: `Nucleo is not configured: ${missing.join(', ')} missing in App_backend/.env` };
    let parsed;
    try { parsed = new URL(url); } catch (_) { parsed = null; }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
        return { problem: 'Nucleo is not configured: NUCLEO_URL must be a plain http:// or https:// address' };
    }
    if (!/^[\x21-\x7e]+$/.test(token)) return { problem: 'Nucleo is not configured: NUCLEO_TOKEN is not valid' };
    return { url, token };
}

// X-Nucleo-Roles: the MFF roles of the person asking, for the program's own rules (a "staff" check, say). Sent only when
// NUCLEO_SEND_ROLES=true in App_backend/.env (Nucleo 0.21+ with "roles": true on core's entry in its clients file; any
// other Nucleo would refuse the header). Taken from the person's session by core, never from the browser. At most 32
// roles, each [a-z0-9_]{1,32}; a role name that does not fit is left out. An empty list is sent as an empty header
// ("known: no roles").
const ROLE_NAME = /^[a-z0-9_]{1,32}$/;
function rolesHeaders(env, roles) {
    if (String(env.NUCLEO_SEND_ROLES || '').trim().toLowerCase() !== 'true') return {};
    const list = (Array.isArray(roles) ? roles : []).map((r) => String(r)).filter((r) => ROLE_NAME.test(r));
    return { 'X-Nucleo-Roles': [...new Set(list)].slice(0, 32).join(',') };
}

// Nucleo's submit key: the module's own, behind its id. Only letters, digits and "_ . - ~" are sent: Nucleo 0.9.0
// leaves "%3A", "%2F", "%2B" and the like undecoded in "?key=", so a job whose key held ":" (as in "mx:folder:12")
// could never be found again. Any other character is written "~xx" (its UTF-8 bytes in hex); a key that grows too
// long that way is sent as its hash. "~~~" starts what is not a module's own text: a hash, or the key of a job
// submitted without one.
const safeKey = (text) => text.replace(/[^A-Za-z0-9_.-]/gu,
    (c) => [...Buffer.from(c, 'utf8')].map((b) => `~${b.toString(16).padStart(2, '0')}`).join(''));
function nucleoKey(row) {
    if (row.caller_key === null) return `${row.module_id}~~~${row.ref}`;
    const readable = `${row.module_id}~~${safeKey(row.caller_key)}`;
    if (readable.length <= MAX_NUCLEO_KEY) return readable;
    return `${row.module_id}~~~sha256.${crypto.createHash('sha256').update(row.caller_key).digest('hex')}`;
}

// ── times ──────────────────────────────────────────────────────────────────
// Stored as UTC DATETIME; given to modules as ISO text.
const toSqlTime = (iso) => {
    const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
    return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 19).replace('T', ' ');
};
const fromSqlTime = (text) => (text ? `${String(text).replace(' ', 'T')}Z` : null);
const sqlNow = () => toSqlTime(new Date().toISOString());

const COLUMNS = `id, ref, module_id, caller_key, active_key, app, task, title, params_json, requested_by, on_behalf_of,
    project, job, nucleo_state, progress_json, error,
    CAST(created_at AS CHAR) AS created_at, CAST(started_at AS CHAR) AS started_at, CAST(ended_at AS CHAR) AS ended_at,
    TIMESTAMPDIFF(SECOND, created_at, UTC_TIMESTAMP()) AS age_s`;
const NOT_FINAL = "nucleo_state NOT IN ('succeeded', 'failed', 'cancelled')";

const parseJson = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch (_) { return fallback; } };

// What a module sees of one of its jobs.
const view = (row, extra = {}) => ({
    jobId: Number(row.id),
    app: row.app,
    task: row.task,
    key: row.caller_key,
    title: row.title,
    params: parseJson(row.params_json, {}),
    state: STATES[row.nucleo_state] || 'queued',
    finished: FINAL.has(row.nucleo_state),
    nucleoState: row.nucleo_state,
    createdAt: fromSqlTime(row.created_at),
    startedAt: fromSqlTime(row.started_at),
    finishedAt: fromSqlTime(row.ended_at),
    error: row.error || null,
    progress: parseJson(row.progress_json, null),
    requestedBy: row.requested_by === null ? null : Number(row.requested_by),
    nucleo: { project: row.project, job: row.job },
    ...extra
});

// A number as a module's own database may give it back: a number, a BigInt or digits.
const toId = (id) => (typeof id === 'bigint' || (typeof id === 'string' && /^\d+$/.test(id)) ? Number(id) : id);
const isId = (id) => Number.isSafeInteger(id) && id > 0;
const userIdOf = (who) => {
    if (who === null || who === undefined) return null;
    const id = toId(typeof who === 'object' ? who.id : who);
    if (!isId(id)) throw invalid('requestedBy must be a user or a user id');
    return id;
};

// An object to be sent to Nucleo, as JSON text.
const jsonObjectText = (value, name, maxBytes) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${name} must be an object`);
    let text;
    // (a number a module read from its own database may be a BigInt)
    try { text = JSON.stringify(value, (k, v) => (typeof v === 'bigint' ? Number(v) : v)); } catch (_) { throw invalid(`${name} cannot be written as JSON`); }
    if (!text || !text.startsWith('{')) throw invalid(`${name} must be an object`);
    if (Buffer.byteLength(text) > maxBytes) throw invalid(`${name} ${name === 'body' ? 'is' : 'are'} too large`);
    return text;
};

// An answer's bytes, read no further than maxBytes.
async function bodyBytes(response, maxBytes) {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maxBytes) throw new NucleoError('error', 'The answer from Nucleo is too large', { status: response.status, sent: true });
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
// An answer's text, read no further than maxBytes when one is given.
const bodyText = async (response, maxBytes) => (maxBytes ? (await bodyBytes(response, maxBytes)).toString('utf8') : response.text());

function createNucleoService({
    run, env = process.env, fetchImpl = (...a) => fetch(...a), logger = console, timeoutMs = TIMEOUT_MS,
    quickTimeoutMs = QUICK_TIMEOUT_MS, maxAnswerBytes = MAX_TRAINING_ANSWER_BYTES
}) {
    const declared = new Map();   // moduleId -> [{ app, task }]
    const declaredQuick = new Map();   // moduleId -> [{ app, request }]
    const declaredTraining = new Map();   // moduleId -> { read, review }
    const sending = new Set();    // job ids whose submit request is out right now

    const config = () => {
        const c = readConfig(env);
        if (c.problem) throw new NucleoError('not_configured', c.problem);
        return c;
    };

    // One request to Nucleo. The token is only ever put in the header: never in a message or a log line, and a
    // redirect is refused so that it cannot be sent anywhere else. onBehalfOf null with an actor: a training-store call.
    // binary: a good answer is { bytes, type } instead of JSON. withStatus: { status, data }.
    async function call(cfg, onBehalfOf, method, path, body, { timeout = timeoutMs, maxBytes = 0, actor = null, binary = false, withStatus = false, screen = null, headers = null } = {}) {
        let response;
        let text;
        let bytes = null;
        try {
            response = await fetchImpl(`${cfg.url}/api/v1${path}`, {
                method,
                redirect: 'error',
                signal: AbortSignal.timeout(timeout),
                headers: {
                    Authorization: `Bearer ${cfg.token}`,
                    ...(onBehalfOf === null ? {} : { 'X-Nucleo-On-Behalf-Of': onBehalfOf }),
                    ...(actor === null ? {} : { 'X-Nucleo-Actor': actor }),
                    // the screen a request comes from (screensService.js): Nucleo checks it against that screen's bindings
                    ...(screen === null ? {} : { 'X-Nucleo-Screen': screen }),
                    ...(headers || {}),
                    'X-Nucleo-Client': 'web',
                    ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) })
            });
            if (binary && response.ok) bytes = await bodyBytes(response, maxBytes);
            else text = await bodyText(response, maxBytes);
        } catch (err) {
            if (err instanceof NucleoError) throw err;
            const code = (err && err.cause && err.cause.code) || '';
            const neverSent = ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code);
            const what = err && err.name === 'TimeoutError' ? 'no answer in time' : (code || 'connection failed');
            throw new NucleoError('unreachable', `Nucleo cannot be reached (${what})`, { sent: !neverSent });
        }
        if (bytes !== null) return { bytes, type: String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() };
        const data = parseJson(text, null);
        if (response.ok) {
            if (!data || typeof data !== 'object') throw new NucleoError('error', 'Nucleo gave an answer that cannot be read', { status: response.status, sent: true });
            return withStatus ? { status: response.status, data } : data;
        }
        const problem = (data && data.error) || {};
        const details = problem.details && Array.isArray(problem.details.errors)
            ? `: ${problem.details.errors.map((e) => `${e.param}: ${e.message}`).join('; ')}` : '';
        const said = `${String(problem.message || `HTTP ${response.status}`).split(cfg.token).join('[token]')}${details}`;
        const message = (response.status === 401 && onBehalfOf !== null
            ? `Nucleo refused the request made as "${onBehalfOf}": that account is not in the "users" list of Nucleo's clients file, or core's token is not accepted (Nucleo: ${said})`
            : `Nucleo: ${said}`).slice(0, MAX_ERROR);
        let reason = 'error';
        if (response.status === 401 || response.status === 403) reason = 'refused';
        else if (response.status === 404) reason = 'not_found';
        else if (problem.code === 'invalid_params' || problem.code === 'too_large') reason = 'invalid_params';
        // A 4xx answer says Nucleo did not do it; after a 5xx nothing is certain.
        throw new NucleoError(reason, message, { status: response.status, code: problem.code || null, sent: response.status >= 500 });
    }

    const appPath = (app) => `/apps/${encodeURIComponent(app)}`;
    const projectPath = (app, project) => `${appPath(app)}/projects/${encodeURIComponent(project)}`;
    const jobPath = (row) => `${projectPath(row.app, row.project)}/jobs/${encodeURIComponent(row.job)}`;

    // The name Nucleo is asked in for a new job or a quick request: it runs it as the Unix account of that name, if its
    // clients file lists it.
    async function submitterName(userId) {
        const user = (await run('SELECT username, status, account_type FROM setup_users WHERE id = ?', [userId]))[0];
        if (!user) throw invalid('requestedBy is not a user');
        if (user.status !== 'active' || user.account_type !== 'standard') {
            throw new NucleoError('refused', 'Nucleo can only be asked for an active MFF account that can sign in');
        }
        if (!ACCOUNT_NAME.test(user.username)) {
            throw new NucleoError('refused', 'This MFF username cannot be a Unix account name, so Nucleo cannot run anything under it');
        }
        return user.username;
    }

    // X-Nucleo-Roles of the person asked for: their roles as stored (never what a caller says). Not read at all unless
    // NUCLEO_SEND_ROLES is true.
    async function rolesHeadersOf(userId) {
        if (!('X-Nucleo-Roles' in rolesHeaders(env, []))) return {};
        const rows = await run('SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.id', [userId]);
        return rolesHeaders(env, rows.map((row) => row.role));
    }

    // The person named in X-Nucleo-Actor: the MFF username as stored. Nucleo records it and gives it no rights, so,
    // unlike a job's, it need not be a Unix account name; one that is not plain text is sent percent-encoded.
    async function actorName(userId) {
        const user = (await run('SELECT username, status, account_type FROM setup_users WHERE id = ?', [userId]))[0];
        if (!user) throw invalid('requestedBy is not a user');
        if (user.status !== 'active' || user.account_type !== 'standard') {
            throw new NucleoError('refused', 'Nucleo can only be asked for an active MFF account that can sign in');
        }
        const name = String(user.username);
        if (!name || [...name].length > MAX_ACTOR || /\p{Cc}/u.test(name)) {
            throw new NucleoError('refused', 'This MFF username cannot be sent to Nucleo as the person acting');
        }
        return /^[\x21-\x24\x26-\x7e]+$/.test(name) ? name : encodeURIComponent(name);
    }

    // ── rows ───────────────────────────────────────────────────────────────
    const rowById = async (moduleId, id) => (await run(`SELECT ${COLUMNS} FROM core_nucleo_jobs WHERE id = ? AND module_id = ?`, [id, moduleId]))[0] || null;
    const rowByActiveKey = async (moduleId, key) => (await run(`SELECT ${COLUMNS} FROM core_nucleo_jobs WHERE module_id = ? AND active_key = ?`, [moduleId, key]))[0] || null;
    const remove = (row) => run('DELETE FROM core_nucleo_jobs WHERE id = ?', [row.id]);

    // Writes what is now known of a job and returns the stored row. A finished job gives up its key, and is never
    // changed again: a slower, older answer must not undo a newer one.
    async function save(row, changes) {
        const next = { ...row, ...changes };
        await run(
            `UPDATE core_nucleo_jobs SET project = ?, job = ?, nucleo_state = ?, progress_json = ?, error = ?,
                 started_at = ?, ended_at = ?, active_key = IF(?, NULL, active_key)
             WHERE id = ? AND ${NOT_FINAL}`,
            [next.project, next.job, next.nucleo_state, next.progress_json, next.error, next.started_at, next.ended_at,
                FINAL.has(next.nucleo_state) ? 1 : 0, row.id]
        );
        return (await rowById(row.module_id, row.id)) || next;
    }

    // What a Nucleo job object (submit, GET, cancel) changes in a row.
    function fromNucleo(row, job) {
        const state = typeof job.state === 'string' && Object.prototype.hasOwnProperty.call(STATES, job.state) ? job.state : row.nucleo_state;
        const progress = job.progress && typeof job.progress === 'object' && Object.keys(job.progress).length ? JSON.stringify(job.progress) : null;
        return {
            nucleo_state: state,
            progress_json: progress && progress.length <= 60000 ? progress : row.progress_json,
            error: job.error ? String(job.error).slice(0, MAX_ERROR) : null,
            started_at: toSqlTime(job.started) || row.started_at,
            ended_at: FINAL.has(state) ? (toSqlTime(job.ended) || sqlNow()) : null
        };
    }

    const lost = (message) => ({ nucleo_state: 'failed', error: message, ended_at: sqlNow() });

    async function readJob(cfg, row) {
        let job;
        try {
            job = await call(cfg, row.on_behalf_of, 'GET', jobPath(row));
        } catch (err) {
            if (err.reason === 'not_found') return save(row, lost('Nucleo no longer has this job'));
            throw err;
        }
        return save(row, fromNucleo(row, job));
    }

    // A row Nucleo never confirmed (see the top of the file): looked up by its key. A job that another row records is
    // that row's, not this one's.
    async function reconcile(cfg, row) {
        let jobs = [];
        try {
            const found = await call(cfg, row.on_behalf_of, 'GET', `${appPath(row.app)}/submit?key=${encodeURIComponent(nucleoKey(row))}`);
            jobs = Array.isArray(found.jobs) ? found.jobs : [];
        } catch (err) {
            if (err.reason !== 'not_found') throw err;
        }
        if (jobs.length) {
            // (each user's projects are their own, so only rows of the same user can name one of these jobs)
            const taken = new Set((await run(
                'SELECT project, job FROM core_nucleo_jobs WHERE module_id = ? AND app = ? AND on_behalf_of = ? AND job IS NOT NULL AND caller_key <=> ?',
                [row.module_id, row.app, row.on_behalf_of, row.caller_key]
            )).map((r) => `${r.project}/${r.job}`));
            const earliest = Date.parse(fromSqlTime(row.created_at)) - CLOCK_SLACK_MS;
            const mine = jobs.find((j) => j && typeof j.job === 'string' && typeof j.project === 'string'
                && !taken.has(`${j.project}/${j.job}`) && !(Date.parse(j.created) < earliest));
            if (mine) return readJob(cfg, { ...row, project: mine.project, job: mine.job });
        }
        if (sending.has(Number(row.id)) || Number(row.age_s) * 1000 < IN_FLIGHT_MS) return row;
        return save(row, lost('Nucleo never received the job'));
    }

    // The unfinished jobs of one user's Nucleo project. One list request answers for those whose state has not
    // changed; a changed one is read in full (its times and error). settled() is told of each row once it is known.
    async function refreshProject(cfg, group, settled) {
        let summaries = null;
        if (group.length > 1) {
            try {
                const listed = await call(cfg, group[0].on_behalf_of, 'GET', `${projectPath(group[0].app, group[0].project)}/jobs`);
                summaries = new Map((Array.isArray(listed.jobs) ? listed.jobs : []).map((j) => [j.job, j]));
            } catch (err) {
                if (err.reason !== 'not_found') throw err;
            }
        }
        for (const row of group) {
            const summary = summaries && summaries.get(row.job);
            if (summary && summary.state === row.nucleo_state) {
                settled(await save(row, { progress_json: fromNucleo(row, summary).progress_json }));
            } else {
                settled(await readJob(cfg, row));
            }
        }
    }

    // Brings rows up to date: { rows, in the order given; failed: id -> why, for those that could not be asked about }.
    // Finished ones are not asked about again. Each user's jobs are asked about in that user's name, so a refusal for
    // one name leaves the others to be asked; once Nucleo cannot be reached, nothing more is tried.
    async function refresh(cfg, rows) {
        const out = new Map(rows.map((r) => [Number(r.id), r]));
        const failed = new Map();
        const groups = new Map();
        for (const row of rows) {
            if (FINAL.has(row.nucleo_state)) continue;
            const group = row.job ? JSON.stringify([row.on_behalf_of, row.app, row.project]) : `unconfirmed ${row.id}`;
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(row);
        }
        let unreachable = null;
        for (const group of groups.values()) {
            const waiting = new Set(group.map((r) => Number(r.id)));
            const settled = (row) => { out.set(Number(row.id), row); waiting.delete(Number(row.id)); };
            try {
                if (unreachable) throw unreachable;
                if (group[0].job) await refreshProject(cfg, group, settled);
                else settled(await reconcile(cfg, group[0]));
            } catch (err) {
                if (!(err instanceof NucleoError)) throw err;
                if (err.reason === 'unreachable') unreachable = err;
                waiting.forEach((id) => failed.set(id, err));
            }
        }
        return { rows: rows.map((r) => out.get(Number(r.id))), failed };
    }

    // ── the module's calls ─────────────────────────────────────────────────
    function readRequest(moduleId, request) {
        const { app, task, params = {}, key = null, title = null, requestedBy = null } = request || {};
        if (typeof app !== 'string' || typeof task !== 'string') throw invalid('app and task are required');
        if (!(declared.get(moduleId) || []).some((t) => t.app === app && t.task === task)) {
            throw new NucleoError('refused', `Module '${moduleId}' does not list ${app}/${task} in its manifest "nucleoTasks"`);
        }
        const paramsText = jsonObjectText(params, 'params', MAX_PARAMS_BYTES);
        if (key !== null && (typeof key !== 'string' || !key || key.length > MAX_KEY || key !== key.trim())) {
            throw invalid(`key must be 1 to ${MAX_KEY} characters, with no space at either end`);
        }
        if (title !== null && typeof title !== 'string') throw invalid('title must be text');
        const userId = userIdOf(requestedBy);
        if (userId === null) throw invalid('requestedBy is required: Nucleo runs every job as a user');
        return {
            app, task, paramsText, params: JSON.parse(paramsText), key,
            title: (title || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE) || `${moduleId} ${task}`,
            requestedBy: userId
        };
    }

    // The job holding a key cannot be asked about. When it is another user's that Nucleo now refuses, say so: the
    // person asking is not the one refused.
    const heldBy = (problem, holder, behalf) => (problem.reason !== 'refused' || holder.on_behalf_of === behalf ? problem
        : new NucleoError('refused', `No second job is started: the unfinished one, submitted as "${holder.on_behalf_of}", cannot be checked. ${problem.message}`.slice(0, MAX_ERROR)));

    // The new row, or { existing } when an unfinished job already holds the key.
    async function claim(cfg, moduleId, r, behalf) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const ref = `mff-${crypto.randomBytes(6).toString('hex')}`;
            try {
                const result = await run(
                    `INSERT INTO core_nucleo_jobs (ref, module_id, caller_key, active_key, app, task, title, params_json, requested_by, on_behalf_of, nucleo_state, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitting', UTC_TIMESTAMP())`,
                    [ref, moduleId, r.key, r.key, r.app, r.task, r.title, r.paramsText, r.requestedBy, behalf]
                );
                const id = Number(result.insertId);
                sending.add(id);   // before anyone else can look at the row
                try {
                    return { row: await rowById(moduleId, id) };
                } catch (err) {
                    sending.delete(id);
                    throw err;
                }
            } catch (err) {
                if (!r.key || !err || (err.errno !== 1062 && err.code !== 'ER_DUP_ENTRY')) throw err;
            }
            const holder = await rowByActiveKey(moduleId, r.key);
            if (!holder) continue;
            const checked = await refresh(cfg, [holder]);
            let [current] = checked.rows;
            const problem = checked.failed.get(Number(holder.id));
            if (problem) throw heldBy(problem, holder, behalf);
            // An earlier submit of this user's that ended without an answer, and Nucleo has no job for it: it is given
            // up and the job asked for again. Should the old request still arrive, Nucleo's key keeps it to one job.
            // The key is that user's own there, so another user's waits until reconcile() is certain (IN_FLIGHT_MS).
            if (!current.job && !FINAL.has(current.nucleo_state) && !sending.has(Number(current.id)) && current.on_behalf_of === behalf) {
                current = await save(current, lost('Nucleo never confirmed the job'));
            }
            if (!FINAL.has(current.nucleo_state)) return { existing: current };
        }
        throw new NucleoError('error', 'This job could not be started just now; try again');
    }

    async function send(cfg, row, r) {
        const id = Number(row.id);
        try {
            const answered = await call(cfg, row.on_behalf_of, 'POST', `${appPath(r.app)}/submit`,
                { task: r.task, params: r.params, title: r.title, key: nucleoKey(row) });
            const job = answered.job;
            if (!job || typeof job.job !== 'string' || !job.job || typeof job.project !== 'string' || !job.project) {
                throw new NucleoError('error', 'Nucleo did not name the job', { sent: true });
            }
            return {
                row: await save(row, { ...fromNucleo(row, job), project: job.project, job: job.job }),
                existing: answered.existing === true
            };
        } catch (err) {
            if (!(err instanceof NucleoError)) throw err;
            if (err.sent) {
                logger.warn({ module: row.module_id, jobId: id, error: err.message }, 'Nucleo: a submit has no certain answer');
                err.jobId = id;   // the job may exist: the module can follow it with status()
            } else {
                await remove(row);
            }
            throw err;
        } finally {
            sending.delete(id);
        }
    }

    async function submit(moduleId, request) {
        const r = readRequest(moduleId, request);
        const cfg = config();
        const behalf = await submitterName(r.requestedBy);
        const claimed = await claim(cfg, moduleId, r, behalf);
        if (claimed.existing) return { ok: true, alreadyRunning: true, job: view(claimed.existing) };
        const sent = await send(cfg, claimed.row, r);
        return { ok: true, alreadyRunning: sent.existing, job: view(sent.row) };
    }

    const readIds = (value) => {
        const list = (Array.isArray(value) ? value : [value]).map(toId);
        if (list.length > MAX_IDS || !list.every(isId)) throw invalid(`job ids must be positive whole numbers (at most ${MAX_IDS})`);
        return [...new Set(list)];
    };

    // Rows brought up to date; when Nucleo cannot be asked, the last known state of each, marked stale.
    async function answer(rows, extra = {}) {
        try {
            const checked = rows.some((r) => !FINAL.has(r.nucleo_state)) ? await refresh(config(), rows) : { rows, failed: new Map() };
            const jobs = checked.rows.map((r) => view(r, checked.failed.has(Number(r.id)) ? { stale: true } : {}));
            if (!checked.failed.size) return { ok: true, jobs, ...extra };
            return failure(checked.failed.values().next().value, { jobs, ...extra });
        } catch (err) {
            if (!(err instanceof NucleoError)) throw err;
            return failure(err, { jobs: rows.map((r) => view(r, FINAL.has(r.nucleo_state) ? {} : { stale: true })), ...extra });
        }
    }

    async function status(moduleId, ids) {
        const wanted = readIds(ids);
        if (!wanted.length) return { ok: true, jobs: [], notFound: [] };
        const found = await run(`SELECT ${COLUMNS} FROM core_nucleo_jobs WHERE module_id = ? AND id IN (${wanted.map(() => '?').join(',')})`, [moduleId, ...wanted]);
        const byId = new Map(found.map((r) => [Number(r.id), r]));
        // in the order asked for
        return answer(wanted.filter((id) => byId.has(id)).map((id) => byId.get(id)), { notFound: wanted.filter((id) => !byId.has(id)) });
    }

    // This module's jobs, newest first.
    async function list(moduleId, filter) {
        const { key = null, task = null, activeOnly = false, limit = 100 } = filter || {};
        if ((key !== null && typeof key !== 'string') || (task !== null && typeof task !== 'string')) throw invalid('key and task must be text');
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_IDS) throw invalid(`limit must be 1 to ${MAX_IDS}`);
        const where = ['module_id = ?'];
        const values = [moduleId];
        if (key !== null) { where.push('caller_key = ?'); values.push(key); }
        if (task !== null) { where.push('task = ?'); values.push(task); }
        if (activeOnly) where.push(NOT_FINAL);
        return answer(await run(`SELECT ${COLUMNS} FROM core_nucleo_jobs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`, values));
    }

    // The latest job of each key, in one call: { jobs: { key: job, or null when the key never had one } }.
    async function latest(moduleId, keys) {
        const wanted = Array.isArray(keys) ? [...new Set(keys)] : [keys];
        if (wanted.length > MAX_IDS || !wanted.every((k) => typeof k === 'string' && k && k.length <= MAX_KEY)) {
            throw invalid(`keys must be job keys (at most ${MAX_IDS})`);
        }
        const rows = wanted.length ? await run(
            `SELECT ${COLUMNS} FROM core_nucleo_jobs WHERE id IN (
                 SELECT MAX(id) FROM core_nucleo_jobs WHERE module_id = ? AND caller_key IN (${wanted.map(() => '?').join(',')}) GROUP BY caller_key)`,
            [moduleId, ...wanted]
        ) : [];
        const result = await answer(rows);
        const byKey = new Map((result.jobs || []).map((j) => [j.key, j]));
        // built from entries, so a key such as "__proto__" is only a key
        return { ...result, jobs: Object.fromEntries(wanted.map((k) => [k, byKey.get(k) || null])) };
    }

    // Asks Nucleo to stop a job. A running one takes a moment: it is cancelled when status() says so. Cancelling a
    // finished job is not an error (alreadyFinished: true). Whether the user may cancel is the module's own rule.
    async function cancel(moduleId, jobId, options) {
        const [id, ...more] = readIds(jobId);
        if (id === undefined || more.length) throw invalid('cancel takes one job id');
        const who = userIdOf((options || {}).requestedBy);
        let row = await rowById(moduleId, id);
        if (!row) throw new NucleoError('not_found', 'No such job');
        if (FINAL.has(row.nucleo_state)) return { ok: true, alreadyFinished: true, job: view(row) };
        const cfg = config();
        if (!row.job) {
            row = await reconcile(cfg, row);
            if (FINAL.has(row.nucleo_state)) return { ok: true, alreadyFinished: true, job: view(row) };
            if (!row.job) throw new NucleoError('error', 'The job is still being sent to Nucleo; try again in a minute');
        }
        try {
            // The job is its submitter's in Nucleo, so it is asked in that name whoever cancels; core's log says who.
            const job = await call(cfg, row.on_behalf_of, 'POST', `${jobPath(row)}/cancel`, {});
            logger.info({ module: moduleId, jobId: id, cancelledBy: who, submittedAs: row.on_behalf_of }, 'Nucleo: a cancel was asked for');
            return { ok: true, alreadyFinished: false, job: view(await save(row, fromNucleo(row, job))) };
        } catch (err) {
            if (!(err instanceof NucleoError) || (err.code !== 'invalid_transition' && err.reason !== 'not_found')) throw err;
            const current = await readJob(cfg, row);
            if (!FINAL.has(current.nucleo_state)) throw err;
            return { ok: true, alreadyFinished: true, job: view(current) };
        }
    }

    // What a finished job of this module reported: the "results" object of its outputs.json (what a task sets with
    // setResult), read in the name that submitted it. results is null while the job is not finished, and when it has
    // no outputs.json or no "results" in it. An unfinished job is brought up to date first, like status().
    async function result(moduleId, jobId) {
        const [id, ...more] = readIds(jobId);
        if (id === undefined || more.length) throw invalid('result takes one job id');
        let row = await rowById(moduleId, id);
        if (!row) throw new NucleoError('not_found', 'No such job');
        const cfg = config();
        if (!FINAL.has(row.nucleo_state)) {
            const checked = await refresh(cfg, [row]);
            if (checked.failed.size) throw checked.failed.values().next().value;
            row = checked.rows[0];
        }
        const base = { jobId: Number(row.id), state: STATES[row.nucleo_state] || 'queued', finished: FINAL.has(row.nucleo_state) };
        if (!base.finished || !row.job) return { ok: true, ...base, results: null };
        let file;
        try {
            file = await call(cfg, row.on_behalf_of, 'GET', `${jobPath(row)}/files/outputs.json`, undefined, { maxBytes: MAX_RESULT_FILE_BYTES });
        } catch (err) {
            if (err instanceof NucleoError && err.reason === 'not_found') return { ok: true, ...base, results: null };
            if (err instanceof NucleoError && err.status === 403) {
                err.message = `Nucleo refused to give the job's files: check that core's entry in Nucleo's clients file may read them (${err.message})`.slice(0, MAX_ERROR);
            }
            throw err;
        }
        const results = file.results && typeof file.results === 'object' && !Array.isArray(file.results) ? file.results : null;
        return { ok: true, ...base, results };
    }

    // Asks Nucleo a quick request and gives its answer. Whether the user may ask is the module's own rule.
    async function quick(moduleId, options) {
        const { app, request, args = {}, project = null, requestedBy = null } = options || {};
        if (typeof app !== 'string' || typeof request !== 'string') throw invalid('app and request are required');
        // A Nucleo project (folder) name, as a job's nucleo.project: some quick requests (0.19.0 atlases.list) read one job's project.
        if (project !== null && project !== undefined && (typeof project !== 'string' || !PROJECT_NAME.test(project))) {
            throw invalid('project must be a Nucleo project name (letters, digits, "_", "-", ".")');
        }
        if (!(declaredQuick.get(moduleId) || []).some((q) => q.app === app && q.request === request)) {
            throw new NucleoError('refused', `Module '${moduleId}' does not list ${app}/${request} in its manifest "nucleoQuick"`);
        }
        const body = JSON.parse(jsonObjectText(args, 'args', MAX_ARGS_BYTES));
        const userId = userIdOf(requestedBy);
        if (userId === null) throw invalid('requestedBy is required: Nucleo is always asked in a user\'s name');
        const cfg = config();
        const behalf = await submitterName(userId);
        const headers = await rolesHeadersOf(userId);
        let result;
        try {
            result = await call(cfg, behalf, 'POST', `${appPath(app)}/quick/${encodeURIComponent(request)}${project ? `?project=${encodeURIComponent(project)}` : ''}`, body,
                { timeout: quickTimeoutMs, maxBytes: MAX_QUICK_ANSWER_BYTES, headers });
        } catch (err) {
            if (err instanceof NucleoError && err.status === 403) {
                err.message = `Nucleo refused ${app}/${request}: check that the "quick" list of core's entry in Nucleo's clients file names it (${err.message})`.slice(0, MAX_ERROR);
            }
            throw err;
        }
        if (Array.isArray(result)) throw new NucleoError('error', 'Nucleo gave an answer that cannot be read');
        return { ok: true, result };
    }

    // ── the training-data store ────────────────────────────────────────────
    const mayTrain = (moduleId, right) => {
        if (!(declaredTraining.get(moduleId) || {})[right]) {
            throw new NucleoError('refused', `Module '${moduleId}' does not have "${right}": true in its manifest "nucleoTraining"`);
        }
    };
    const trainingUser = (requestedBy) => {
        const userId = userIdOf(requestedBy);
        if (userId === null) throw invalid('requestedBy is required: Nucleo is told who is acting');
        return userId;
    };
    // Core's token without the right says 403; the clients file is where that is put right.
    const trainingCall = async (cfg, method, path, body, options) => {
        try {
            return await call(cfg, null, method, `/training${path}`, body, { timeout: TRAINING_TIMEOUT_MS, ...options });
        } catch (err) {
            if (err instanceof NucleoError && err.status === 403) {
                err.message = `Nucleo refused this: check the "training" entry of core's client in Nucleo's clients file (${err.message})`.slice(0, MAX_ERROR);
            }
            throw err;
        }
    };

    async function trainingRequest(moduleId, options) {
        const { method, path, query = null, body = null, requestedBy = null } = options || {};
        const wanted = readTrainingCall(method, path, query);
        if (wanted.problem) throw invalid(wanted.problem);
        const reviews = !!wanted.route.review;
        mayTrain(moduleId, 'read');
        if (reviews) mayTrain(moduleId, 'review');
        let sent;
        if (wanted.route.body) {
            sent = JSON.parse(jsonObjectText(body, 'body', MAX_TRAINING_BODY_BYTES));
            const problem = readBody(wanted.route, sent);
            if (problem) throw invalid(problem);
        } else if (body !== null && body !== undefined) {
            throw invalid(`${method} takes no body here`);
        }
        const userId = trainingUser(requestedBy);
        // (core's sign-in already refuses a change made while viewing as someone else; a review must never carry their name)
        if (reviews && typeof requestedBy === 'object' && requestedBy.viewAs) {
            throw new NucleoError('refused', 'Read-only while viewing as another user or role. Reset the view to make changes.');
        }
        const cfg = config();
        const actor = await actorName(userId);
        let answered;
        try {
            answered = await trainingCall(cfg, method, wanted.pathAndQuery, sent,
                { actor, maxBytes: maxAnswerBytes, withStatus: true });
        } catch (err) {
            // Nucleo had already taken the change: the module must not tell its user that it failed.
            if (reviews && err instanceof NucleoError && err.status >= 200 && err.status < 300) {
                logger.warn({ module: moduleId, userId, method, path, status: err.status }, 'Nucleo training: a review was taken, its answer could not be read');
                err.message = `Nucleo took the change, but its answer could not be read (${err.message}): read the record again`.slice(0, MAX_ERROR);
            }
            throw err;
        }
        if (reviews) logger.info({ module: moduleId, userId, method, path, status: answered.status }, 'Nucleo training: a review was sent');
        return { ok: true, status: answered.status, data: answered.data };
    }

    async function trainingImage(moduleId, sha256, options) {
        const { max = null, requestedBy = null } = options || {};
        if (typeof sha256 !== 'string' || !IMAGE_SHA.test(sha256)) throw invalid('an image is named by its SHA-256: 64 lowercase hex characters');
        if (max !== null && !IMAGE_SIZES.some((s) => String(s) === String(max))) throw invalid(`max must be one of ${IMAGE_SIZES.join(', ')}`);
        mayTrain(moduleId, 'read');
        const userId = trainingUser(requestedBy);
        const cfg = config();
        const actor = await actorName(userId);
        const image = await trainingCall(cfg, 'GET', `/images/${sha256}${max === null ? '' : `?max=${max}`}`, undefined,
            { actor, binary: true, maxBytes: MAX_TRAINING_IMAGE_BYTES });
        if (!IMAGE_TYPES.includes(image.type) || !image.bytes.length) throw new NucleoError('error', 'Nucleo did not answer with an image');
        return { ok: true, type: image.type, bytes: image.bytes };
    }

    // Every call resolves: a module never has to catch.
    const guard = (fn) => async (...args) => {
        try {
            return await fn(...args);
        } catch (err) {
            if (err instanceof NucleoError) return failure(err);
            logger.warn({ error: String((err && err.message) || err) }, 'Nucleo: a call failed inside core');
            return { ok: false, reason: 'error', error: 'Core could not do this just now' };
        }
    };
    // The training store's own error code ("revision_conflict", "training_off") and HTTP status are passed on.
    const withCode = (fn) => async (...args) => {
        try {
            return await fn(...args);
        } catch (err) {
            if (err instanceof NucleoError) return failure(err, { ...(err.status ? { status: err.status } : {}), ...(err.code ? { code: err.code } : {}) });
            throw err;
        }
    };
    const training = { request: guard(withCode(trainingRequest)), image: guard(withCode(trainingImage)) };
    const calls = { submit: guard(submit), status: guard(status), latest: guard(latest), list: guard(list), cancel: guard(cancel), quick: guard(quick), result: guard(result) };

    return {
        declare: (moduleId, tasks, quickRequests = [], trainingRights = {}) => {
            declared.set(moduleId, tasks);
            declaredQuick.set(moduleId, quickRequests);
            declaredTraining.set(moduleId, trainingRights);
        },
        unregisterModule: (moduleId) => { declared.delete(moduleId); declaredQuick.delete(moduleId); declaredTraining.delete(moduleId); },
        // For core's own services only (screensService.js); never part of a module's coreApi.nucleo.
        internals: { call, config, submitterName, appPath, quickTimeoutMs, maxAnswerBytes, roleHeaders: (roles) => rolesHeaders(env, roles) },
        // coreApi.nucleo of one module: every call is bound to its id.
        forModule: (moduleId) => Object.freeze({
            configured: () => !readConfig(env).problem,
            // NUCLEO_URL (the address only, never the token), '' when it is not set or not usable. For a module that
            // talks to Nucleo itself with a credential of its own (e.g. an instrument client); core's token is never shared.
            address: () => readAddress(env),
            submit: (request) => calls.submit(moduleId, request),
            status: (ids) => calls.status(moduleId, ids),
            latest: (keys) => calls.latest(moduleId, keys),
            list: (filter) => calls.list(moduleId, filter),
            cancel: (jobId, options) => calls.cancel(moduleId, jobId, options),
            quick: (options) => calls.quick(moduleId, options),
            quickProject: true,   // quick() takes `project` (an older core would ignore it)
            result: (jobId) => calls.result(moduleId, jobId),
            training: Object.freeze({
                request: (options) => training.request(moduleId, options),
                image: (sha256, options) => training.image(moduleId, sha256, options)
            })
        })
    };
}

module.exports = { createNucleoService, normalizeNucleoTasks, normalizeNucleoQuick, ensureNucleoSchema, readConfig, IN_FLIGHT_MS };
