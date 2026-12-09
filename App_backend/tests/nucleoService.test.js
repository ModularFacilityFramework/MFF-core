// Nucleo jobs (services/nucleoService.js, coreApi.nucleo). The stand-in Nucleo below answers like Nucleo 0.10.0: a
// token with a list of accounts it may act for, X-Nucleo-On-Behalf-Of naming one (any other: 401), projects and submit
// keys of each account's own, and its reply shapes, states and error codes; quick requests like Nucleo 0.15.0.
// Everything that touches the table runs real SQL:
//   scripts/isolated-db.sh bash -c 'cd App_backend && npx jest tests/nucleoService'
const http = require('http');
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { createNucleoService, normalizeNucleoTasks, normalizeNucleoQuick, ensureNucleoSchema, readConfig, IN_FLIGHT_MS } = require('../src/core/services/nucleoService');

const TOKEN = 'test-token-not-real-0123456789';

// ── a stand-in Nucleo ──────────────────────────────────────────────────────
// How Nucleo 0.9.0 reads a query value (seen on a real one): "%7C" or "%20" are decoded, but the escapes of reserved
// characters (":" "/" "+" "%" ...) stay as they are, so such a key is not found.
const nucleoQuery = (search, name) => {
    const pair = search.slice(1).split('&').find((p) => p.startsWith(`${name}=`));
    return pair === undefined ? null : pair.slice(name.length + 1).replace(/%([0-9A-Fa-f]{2})/g, (escaped, hex) => {
        const c = String.fromCharCode(parseInt(hex, 16));
        return ":/?#[]@!$&'()*+,;=%".includes(c) ? escaped : c;
    });
};
const ACTIVE = ['waiting', 'queued', 'running', 'paused', 'finishing'];
function fakeNucleo() {
    // jobs: "<account>:<project>/<job>" -> job. Two accounts may well have the same project and job names.
    // quick: "app/name" listed in the client's "quick" -> what answers it (args, account) => [status, body as text or object]
    const n = { jobs: new Map(), requests: [], behaviour: {}, users: new Set(['alice', 'bob']), quick: new Map(), files: new Map() };
    // files: "<account>:<project>/<job>/<path>" -> the file inside the job folder, as text or an object
    const now = () => new Date().toISOString();
    const reply = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const error = (res, status, code, message, details = {}) => reply(res, status, { error: { code, message, details } });
    const finals = ['succeeded', 'failed', 'cancelled'];
    n.set = (id, state, extra = {}) => {
        const job = n.jobs.get(id);
        Object.assign(job, { state, updated: now(), ...(state === 'queued' ? {} : { started: job.started || now() }), ...(finals.includes(state) ? { ended: now() } : {}) }, extra);
    };
    const projectOf = (app) => `P${['guidamx', 'cremp'].indexOf(app) + 1}_MFF_scans_301126`;
    n.server = http.createServer((req, res) => {
        let text = '';
        req.on('data', (c) => { text += c; });
        req.on('end', () => {
            const body = text ? JSON.parse(text) : null;
            const url = new URL(req.url, 'http://x');
            n.requests.push({ method: req.method, path: url.pathname, query: url.search, headers: req.headers, body });
            if (n.behaviour.redirect) { res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' }); return res.end(); }
            if (req.headers.authorization !== `Bearer ${TOKEN}`) return error(res, 401, 'forbidden', `bad credential ${req.headers.authorization}`);
            const behalf = req.headers['x-nucleo-on-behalf-of'];
            if (!behalf || !n.users.has(behalf)) return error(res, 401, 'forbidden', 'this client may not act for that user');
            if (req.headers['x-nucleo-user'] !== undefined) return error(res, 403, 'forbidden', 'X-Nucleo-User is refused with a token');
            if (n.behaviour.broken) return error(res, 500, 'internal', 'something broke');
            const parts = url.pathname.split('/').slice(3).map(decodeURIComponent);   // after /api/v1
            const app = parts[1];
            if (parts[2] === 'quick' && req.method === 'POST') {
                const answer = (!url.search || /^\?project=[A-Za-z0-9_.-]+$/.test(url.search)) && n.quick.get(`${app}/${parts[3]}`);
                if (!answer) return error(res, 403, 'forbidden', `service client mff may only read, submit and cancel jobs of ${app}`);
                const [status, out] = answer(body, behalf, new URLSearchParams(url.search).get('project'));
                return setTimeout(() => {
                    if (typeof out !== 'string') return reply(res, status, out);
                    res.writeHead(status, { 'Content-Type': 'application/json' });
                    return res.end(out);
                }, n.behaviour.delay || 0);
            }
            if (!['guidamx', 'cremp'].includes(app)) return error(res, 404, 'not_found', `no app ${app}`);
            const own = () => [...n.jobs.values()].filter((j) => j.app === app && j.submitted_by.on_behalf_of === behalf);
            const ofKey = (key) => own().filter((j) => j.submitted_by.key === key).reverse();
            if (parts[2] === 'submit' && req.method === 'GET') return reply(res, 200, { jobs: ofKey(nucleoQuery(url.search, 'key')).slice(0, 20) });
            if (parts[2] === 'submit') {
                if (body.task !== 'rawscan') return error(res, 404, 'not_found', `app ${app} has no task ${body.task}`);
                if (!Number.isInteger(body.params.folder_id)) return error(res, 400, 'invalid_params', 'invalid parameters', { errors: [{ param: 'folder_id', message: 'required' }] });
                if (!body.key || body.key.length > 200) return error(res, 400, 'bad_request', 'bad key');
                if (n.behaviour.swallow === 'before') return undefined;   // never answers, and never makes the job
                const running = ofKey(body.key).find((j) => ACTIVE.includes(j.state));
                const project = projectOf(app);
                const job = running || { app, job: `J${own().length + 1}`, project, task: body.task, title: body.title, params: body.params, submitted_by: { on_behalf_of: behalf, key: body.key }, state: 'waiting', created: now(), updated: now(), started: null, ended: null, error: null, progress: {} };
                if (!running) n.jobs.set(`${behalf}:${project}/${job.job}`, job);
                if (n.behaviour.swallow === 'after') return undefined;     // takes the request, the answer is lost
                return setTimeout(() => reply(res, running ? 200 : 201, { job, existing: !!running }), n.behaviour.delay || 0);
            }
            const [, , , folder, , jobName, action] = parts;
            const inProject = own().filter((j) => j.project === folder);
            if (!jobName) return reply(res, 200, { jobs: inProject.map((j) => ({ job: j.job, task: j.task, title: j.title, state: j.state, progress: j.progress || {}, updated: j.updated })), time: now() });
            const job = inProject.find((j) => j.job === jobName);
            if (!job) return error(res, 404, 'not_found', `no job ${jobName} in ${folder}`);
            if (action === 'files') {
                if (n.behaviour.noFiles) return error(res, 403, 'forbidden', 'this client may not read job files');
                const file = n.files.get(`${behalf}:${folder}/${jobName}/${parts.slice(7).join('/')}`);
                if (file === undefined) return error(res, 404, 'not_found', 'no such file in the job folder');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                return res.end(typeof file === 'string' ? file : JSON.stringify(file));
            }
            if (action === 'cancel') {
                if (finals.includes(job.state)) return error(res, 409, 'invalid_transition', `cannot cancel ${jobName}: it is ${job.state}`);
                job.cancelAsked = true;
                return reply(res, 200, job);   // like Nucleo: a running job is not cancelled yet when it answers
            }
            return reply(res, 200, { ...job, progress: job.progress || {} });
        });
    });
    n.listen = () => new Promise((resolve) => n.server.listen(0, '127.0.0.1', () => { n.url = `http://127.0.0.1:${n.server.address().port}`; resolve(); }));
    n.close = () => new Promise((resolve) => { n.server.closeAllConnections(); n.server.close(resolve); });
    n.submits = () => n.requests.filter((r) => r.method === 'POST' && /\/submit$/.test(r.path));
    return n;
}

const envFor = (url) => ({ NUCLEO_URL: url, NUCLEO_TOKEN: TOKEN });
const quiet = () => { const lines = []; const write = (o, m) => lines.push(`${m} ${JSON.stringify(o)}`); return { lines, warn: write, info: write }; };

describe('the manifest and the configuration', () => {
    test('"nucleoTasks": app/task pairs; anything else is dropped', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(normalizeNucleoTasks(undefined, 'mx')).toEqual([]);
        expect(normalizeNucleoTasks('guidamx/rawscan', 'mx')).toEqual([]);
        expect(normalizeNucleoTasks([{ app: 'guidamx', task: 'rawscan', extra: 1 }, { app: 'guidamx', task: 'rawscan' }, { app: '../x', task: 't' }, { app: '*', task: '*' }, { app: 'a' }, null], 'mx'))
            .toEqual([{ app: 'guidamx', task: 'rawscan' }]);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    test('"nucleoQuick": app/request pairs; anything else is dropped', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(normalizeNucleoQuick(undefined, 'mx')).toEqual([]);
        expect(normalizeNucleoQuick({}, 'mx')).toEqual([]);
        expect(normalizeNucleoQuick([{ app: 'crystaleye', request: 'formats.list', extra: 1 }, { app: 'crystaleye', request: 'formats.list' },
            { app: 'crystaleye', request: '..' }, { app: 'crystaleye', request: 'a/b' }, { app: 'crystaleye', request: 'a?project=x' }, { app: 'crystaleye', request: '*' }, { app: 'crystaleye', task: 't' }, 7], 'mx'))
            .toEqual([{ app: 'crystaleye', request: 'formats.list' }]);
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });

    test('NUCLEO_URL and NUCLEO_TOKEN, and a plain address', () => {
        expect(readConfig({}).problem).toMatch(/NUCLEO_URL, NUCLEO_TOKEN missing/);
        expect(readConfig({ ...envFor('http://h:1'), NUCLEO_TOKEN: ' ' }).problem).toMatch(/NUCLEO_TOKEN missing/);
        for (const url of ['h:8740', 'file:///etc/passwd', 'http://u:p@h:1', 'http://h:1/?x=1', 'nonsense']) {
            expect(readConfig(envFor(url)).problem).toMatch(/plain http/);
        }
        expect(readConfig({ ...envFor('http://h:1'), NUCLEO_TOKEN: 'two words' }).problem).toMatch(/not valid/);
        expect(readConfig(envFor('http://h:8740/'))).toEqual({ url: 'http://h:8740', token: TOKEN });
        expect(readConfig(envFor('http://h:8740/api/v1/'))).toEqual({ url: 'http://h:8740', token: TOKEN });
        expect(readConfig(envFor('https://h/nucleo')).url).toBe('https://h/nucleo');
    });
});

describe('X-Nucleo-Roles', () => {
    const untouched = () => { throw new Error('must not be reached'); };
    const headers = (env, roles) => createNucleoService({ run: untouched, env, fetchImpl: untouched, logger: quiet() }).internals.roleHeaders(roles);
    test('is not sent unless NUCLEO_SEND_ROLES is true', () => {
        expect(headers({}, ['developer'])).toEqual({});
        expect(headers({ NUCLEO_SEND_ROLES: 'false' }, ['developer'])).toEqual({});
    });
    test('sends valid role names once, at most 32, and an empty header for no roles', () => {
        const env = { NUCLEO_SEND_ROLES: 'true' };
        expect(headers(env, ['developer', 'facility_manager', 'developer', 'Bad Role', 'x-y'])).toEqual({ 'X-Nucleo-Roles': 'developer,facility_manager' });
        expect(headers(env, [])).toEqual({ 'X-Nucleo-Roles': '' });
        expect(headers(env, undefined)).toEqual({ 'X-Nucleo-Roles': '' });
        const many = Array.from({ length: 40 }, (_, i) => `r${i}`);
        expect(headers(env, many)['X-Nucleo-Roles'].split(',')).toHaveLength(32);
    });
});

describe('coreApi.nucleo.address()', () => {
    const untouched = () => { throw new Error('must not be reached'); };
    const address = (env) => createNucleoService({ run: untouched, env, fetchImpl: untouched, logger: quiet() }).forModule('temcontrol').address();

    test('the address as set, without a trailing slash or /api/v1, and never the token', () => {
        expect(address({ NUCLEO_URL: 'http://127.0.0.1:8740/', NUCLEO_TOKEN: TOKEN })).toBe('http://127.0.0.1:8740');
        expect(address({ NUCLEO_URL: 'https://nucleo.example.org/api/v1/', NUCLEO_TOKEN: TOKEN })).toBe('https://nucleo.example.org');
        expect(address({ NUCLEO_URL: 'http://127.0.0.1:8740' })).toBe('http://127.0.0.1:8740');   // no token needed
        expect(address({ NUCLEO_URL: 'http://127.0.0.1:8740', NUCLEO_TOKEN: TOKEN })).not.toContain(TOKEN);
    });
    test('an empty string when it is not set or not a plain http(s) address', () => {
        for (const url of [undefined, '', '   ', 'ftp://x', 'not a url', 'http://user:pw@host', 'http://host?x=1']) {
            expect(address({ NUCLEO_URL: url, NUCLEO_TOKEN: TOKEN })).toBe('');
        }
    });
});

describe('calls refused before anything is sent (no database, no Nucleo)', () => {
    const untouched = () => { throw new Error('must not be reached'); };
    const make = (env) => {
        const service = createNucleoService({ run: untouched, env, fetchImpl: untouched, logger: quiet() });
        service.declare('mx', [{ app: 'guidamx', task: 'rawscan' }]);
        return service;
    };
    const good = { app: 'guidamx', task: 'rawscan', params: { folder_id: 1 }, requestedBy: 1 };

    test('not configured', async () => {
        const api = make({}).forModule('mx');
        expect(api.configured()).toBe(false);
        expect(await api.submit(good)).toMatchObject({ ok: false, reason: 'not_configured', error: expect.stringMatching(/NUCLEO_URL/) });
    });

    test('only what the manifest lists, for this module only', async () => {
        const service = make(envFor('http://127.0.0.1:1'));
        expect(service.forModule('mx').configured()).toBe(true);
        expect(await service.forModule('mx').submit({ ...good, task: 'delete' })).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/"nucleoTasks"/) });
        expect(await service.forModule('cryoem').submit(good)).toMatchObject({ ok: false, reason: 'refused' });
        service.unregisterModule('mx');
        expect(await service.forModule('mx').submit(good)).toMatchObject({ ok: false, reason: 'refused' });
    });

    test('a bad request is answered, never thrown', async () => {
        const api = make(envFor('http://127.0.0.1:1')).forModule('mx');
        const circular = {}; circular.self = circular;
        for (const bad of [undefined, {}, { ...good, params: [1] }, { ...good, params: circular }, { ...good, params: { x: 'a'.repeat(300000) } },
            { ...good, key: '' }, { ...good, key: ' x' }, { ...good, key: 'k'.repeat(191) }, { ...good, key: 5 }, { ...good, title: 5 }, { ...good, requestedBy: 'alice' },
            { ...good, requestedBy: null }, { ...good, requestedBy: undefined }, { ...good, requestedBy: {} }]) {
            expect(await api.submit(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        for (const bad of [undefined, 'x', 0, -1, 1.5, [1, 'a'], Array.from({ length: 501 }, (_, i) => i + 1)]) {
            expect(await api.status(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
            expect(await api.cancel(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        expect(await api.list({ limit: 0 })).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(await api.cancel([1, 2])).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(await api.cancel(1, { requestedBy: 'x' })).toMatchObject({ ok: false, reason: 'invalid_params' });
    });

    test('a quick request: only what "nucleoQuick" lists, with a user and an object; nothing is sent otherwise', async () => {
        const service = createNucleoService({ run: untouched, env: envFor('http://127.0.0.1:1'), fetchImpl: untouched, logger: quiet() });
        service.declare('mx', [{ app: 'crystaleye', task: 'barcode.check' }], [{ app: 'crystaleye', request: 'formats.list' }]);
        const api = service.forModule('mx');
        const ask = { app: 'crystaleye', request: 'formats.list', requestedBy: 1 };
        // a task listed in "nucleoTasks" is not a quick request
        for (const request of ['barcode.check', 'screens.list']) {
            expect(await api.quick({ ...ask, request })).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/"nucleoQuick"/) });
        }
        expect(await service.forModule('cryoem').quick(ask)).toMatchObject({ ok: false, reason: 'refused' });
        const circular = {}; circular.self = circular;
        for (const bad of [undefined, {}, { ...ask, app: 5 }, { ...ask, args: null }, { ...ask, args: [1] }, { ...ask, args: 'x' }, { ...ask, args: new Date() },
            { ...ask, args: circular }, { ...ask, args: { x: 'a'.repeat(70000) } }, { ...ask, requestedBy: null }, { ...ask, requestedBy: undefined }, { ...ask, requestedBy: 'alice' }]) {
            expect(await api.quick(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        service.unregisterModule('mx');
        expect(await api.quick(ask)).toMatchObject({ ok: false, reason: 'refused' });
        const unset = createNucleoService({ run: untouched, env: {}, fetchImpl: untouched, logger: quiet() });
        unset.declare('mx', [], [{ app: 'crystaleye', request: 'formats.list' }]);
        expect(await unset.forModule('mx').quick(ask)).toMatchObject({ ok: false, reason: 'not_configured' });
    });

    test('a failure inside core is answered without its detail', async () => {
        const log = quiet();
        const service = createNucleoService({ run: async () => { throw new Error('ER_SECRET_DETAIL'); }, env: envFor('http://127.0.0.1:1'), logger: log });
        expect(await service.forModule('mx').list()).toEqual({ ok: false, reason: 'error', error: 'Core could not do this just now' });
        expect(log.lines.join()).toMatch(/ER_SECRET_DETAIL/);
    });
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('nucleoService.test.js real-SQL tests skipped: run inside scripts/isolated-db.sh');

d('jobs (real SQL, stand-in Nucleo)', () => {
    const DB = `mff_test_nuc_${process.pid}`;
    let admin; let pool; let nucleo; let service; let mx; let log;
    const run = async (sql, params) => { let c; try { c = await pool.getConnection(); return await c.query(sql, params); } finally { if (c) c.release(); } };
    const rows = () => run('SELECT * FROM core_nucleo_jobs ORDER BY id');
    const age = (id) => run('UPDATE core_nucleo_jobs SET created_at = UTC_TIMESTAMP() - INTERVAL ? SECOND WHERE id = ?', [IN_FLIGHT_MS / 1000 + 5, id]);
    const nucleoJob = (r, account = 'alice') => `${account}:${r.job.nucleo.project}/${r.job.nucleo.job}`;
    const ALICE = 42; const BOB = 43;
    const scan = (id, extra = {}) => ({ app: 'guidamx', task: 'rawscan', params: { folder_id: id }, key: `mx:folder:${id}`, requestedBy: ALICE, ...extra });
    const cryoScan = (id, extra = {}) => ({ app: 'cremp', task: 'rawscan', params: { folder_id: id }, requestedBy: ALICE, ...extra });
    const behalfOf = (request) => request.headers['x-nucleo-on-behalf-of'];
    const build = (env, timeoutMs = 400) => {
        const s = createNucleoService({ run, env, logger: log, timeoutMs });
        s.declare('mx', [{ app: 'guidamx', task: 'rawscan' }, { app: 'guidamx', task: 'nosuch' }, { app: 'nosuchapp', task: 'rawscan' }]);
        s.declare('cryoem', [{ app: 'cremp', task: 'rawscan' }]);
        return s;
    };

    beforeAll(async () => {
        admin = await mariadb.createConnection({ socketPath: SOCKET, user: 'root', multipleStatements: true });
        await admin.query(`CREATE DATABASE ${DB} CHARACTER SET utf8mb4`);
        pool = mariadb.createPool({ socketPath: SOCKET, user: 'root', database: DB, connectionLimit: 5, bigIntAsNumber: true, insertIdAsNumber: true });
        await ensureNucleoSchema(run);
        await ensureNucleoSchema(run);
        await run(`CREATE TABLE setup_users (id BIGINT PRIMARY KEY, username VARCHAR(50) NOT NULL,
            status ENUM('active','inactive') NOT NULL DEFAULT 'active', account_type ENUM('standard','no_login') NOT NULL DEFAULT 'standard') DEFAULT CHARSET=utf8mb4`);
        await run("INSERT INTO setup_users (id, username) VALUES (42, 'alice'), (43, 'bob'), (44, 'Zoë\\r\\nX-Evil: 1'), (45, 'carol'), (46, ' alice2'), (47, 'bob '), (48, 'al ice')");
        await run("INSERT INTO setup_users VALUES (49, 'dave', 'inactive', 'standard'), (50, 'erin', 'active', 'no_login')");
        await run('CREATE TABLE setup_roles (id INT PRIMARY KEY, role VARCHAR(64) NOT NULL)');
        await run('CREATE TABLE setup_user_roles (user_id BIGINT NOT NULL, role_id INT NOT NULL)');
        await run("INSERT INTO setup_roles VALUES (1, 'developer'), (2, 'facility_manager')");
        await run('INSERT INTO setup_user_roles VALUES (42, 1), (42, 2)');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        await run('DELETE FROM core_nucleo_jobs');
        nucleo = fakeNucleo();
        await nucleo.listen();
        log = quiet();
        service = build(envFor(nucleo.url));
        mx = service.forModule('mx');
    });
    afterEach(() => nucleo.close());

    test('the table made at startup is the one in schema.sql', async () => {
        const sql = fs.readFileSync(path.join(__dirname, '..', 'install', 'schema.sql'), 'utf8');
        const create = sql.match(/CREATE TABLE IF NOT EXISTS core_nucleo_jobs \([\s\S]*?;/)[0];
        await admin.query(`CREATE DATABASE ${DB}_s; USE ${DB}_s; ${create}`);
        const show = async (db) => (await admin.query(`SHOW CREATE TABLE ${db}.core_nucleo_jobs`))[0]['Create Table'];
        expect(await show(`${DB}_s`)).toBe(await show(DB));
        await admin.query(`DROP DATABASE ${DB}_s`);
    });

    describe('result: what a finished job reported', () => {
        const outputs = { files: [{ path: 'a.mrc', kind: 'image' }], results: { copied: 12, bytes: 3405774848, failed: 1 } };
        const start = async (extra = {}) => { const r = await mx.submit(scan(7, extra)); return { r, id: r.job.jobId, key: nucleoJob(r) }; };
        const fileOf = (key) => `${key}/outputs.json`;

        test('null while unfinished (Nucleo is asked about the job, not for the file); the "results" once it has finished', async () => {
            const { id, key } = await start();
            nucleo.files.set(fileOf(key), outputs);
            expect(await mx.result(id)).toEqual({ ok: true, jobId: id, state: 'queued', finished: false, results: null });
            nucleo.set(key, 'running');
            expect(await mx.result(id)).toMatchObject({ ok: true, state: 'running', finished: false, results: null });
            expect(nucleo.requests.some((r) => /\/files\//.test(r.path))).toBe(false);
            nucleo.set(key, 'succeeded');
            expect(await mx.result(id)).toEqual({ ok: true, jobId: id, state: 'done', finished: true, results: { copied: 12, bytes: 3405774848, failed: 1 } });
            const asked = nucleo.requests[nucleo.requests.length - 1];
            expect(asked).toMatchObject({ method: 'GET', path: '/api/v1/apps/guidamx/projects/P1_MFF_scans_301126/jobs/J1/files/outputs.json', headers: { authorization: `Bearer ${TOKEN}`, 'x-nucleo-on-behalf-of': 'alice' } });
            expect(JSON.stringify([log.lines, await rows()])).not.toContain(TOKEN);
        });

        test('a failed or cancelled job may have results too; no file, no "results", or no object there: null', async () => {
            const a = await start();
            nucleo.set(a.key, 'failed');
            nucleo.files.set(fileOf(a.key), outputs);
            expect(await mx.result(a.id)).toMatchObject({ ok: true, state: 'failed', finished: true, results: { copied: 12 } });
            const b = await mx.submit(scan(8));
            nucleo.set(nucleoJob(b), 'succeeded');
            expect(await mx.result(b.job.jobId)).toMatchObject({ ok: true, finished: true, results: null });   // no outputs.json
            for (const content of [{ files: [] }, { results: [1] }, { results: 'x' }, { results: null }]) {
                nucleo.files.set(fileOf(nucleoJob(b)), content);
                expect(await mx.result(b.job.jobId)).toMatchObject({ ok: true, results: null });
            }
        });

        test('only this module\'s own job, one id; Nucleo not reachable, refusing, or giving something unreadable is said', async () => {
            const { id, key } = await start();
            nucleo.set(key, 'succeeded');
            nucleo.files.set(fileOf(key), outputs);
            expect(await mx.result(id + 100)).toMatchObject({ ok: false, reason: 'not_found' });
            expect(await service.forModule('cryoem').result(id)).toMatchObject({ ok: false, reason: 'not_found' });
            for (const bad of [undefined, null, 0, 'x', [1, 2], []]) expect(await mx.result(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
            nucleo.files.set(fileOf(key), '{ not json');
            expect(await mx.result(id)).toMatchObject({ ok: false, reason: 'error' });
            nucleo.files.set(fileOf(key), '[1,2]');
            expect(await mx.result(id)).toMatchObject({ ok: true, results: null });
            nucleo.files.set(fileOf(key), '{"results":' + JSON.stringify('x'.repeat(8 * 1024 * 1024)) + '}');
            expect(await mx.result(id)).toMatchObject({ ok: false, reason: 'error', error: expect.stringMatching(/too large/) });
            nucleo.files.set(fileOf(key), outputs);
            nucleo.behaviour.noFiles = true;
            expect(await mx.result(id)).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/clients file may read them/) });
            nucleo.behaviour.noFiles = false;
            const closed = nucleo.url;
            await nucleo.close();
            const away = build(envFor(closed)).forModule('mx');
            expect(await away.result(id)).toMatchObject({ ok: false, reason: 'unreachable' });
            expect(await build({}).forModule('mx').result(id)).toMatchObject({ ok: false, reason: 'not_configured' });
            nucleo = fakeNucleo();
            await nucleo.listen();
        });
    });

    test('submit: the token, who asked, one call, the key under the module\'s id', async () => {
        const first = await mx.submit(scan(7, { title: 'Scan\n of  raw', requestedBy: { id: 42, username: 'not-taken-from-the-module' } }));
        expect(first).toMatchObject({ ok: true, alreadyRunning: false });
        expect(first.job).toMatchObject({ jobId: expect.any(Number), app: 'guidamx', task: 'rawscan', key: 'mx:folder:7', title: 'Scan of raw', params: { folder_id: 7 }, state: 'queued', finished: false, nucleoState: 'waiting', startedAt: null, finishedAt: null, error: null, progress: null, requestedBy: 42, nucleo: { project: 'P1_MFF_scans_301126', job: 'J1' } });
        expect(Math.abs(Date.parse(first.job.createdAt) - Date.now())).toBeLessThan(10000);
        expect(nucleo.requests).toHaveLength(1);
        expect(nucleo.requests[0]).toMatchObject({ method: 'POST', path: '/api/v1/apps/guidamx/submit', headers: { authorization: `Bearer ${TOKEN}`, 'x-nucleo-on-behalf-of': 'alice', 'x-nucleo-client': 'web' } });
        expect(nucleo.requests[0].headers['x-nucleo-user']).toBeUndefined();
        expect(nucleo.requests[0].body).toEqual({ task: 'rawscan', params: { folder_id: 7 }, title: 'Scan of raw', key: 'mx~~mx~3afolder~3a7' });
        // no key: a key of its own
        const second = await mx.submit(scan(8, { params: { folder_id: 8n }, key: null }));
        expect(second.job).toMatchObject({ requestedBy: 42, key: null, nucleo: { job: 'J2' } });
        expect(nucleo.submits()[1].body.key).toMatch(/^mx~~~mff-[0-9a-f]{12}$/);
        expect(JSON.stringify([first, second, log.lines, await rows()])).not.toContain(TOKEN);
    });

    test('a job runs as the account named like the user: the name goes as it is, or nothing is sent', async () => {
        expect(await mx.submit(scan(1, { requestedBy: null }))).toEqual({ ok: false, reason: 'invalid_params', error: 'requestedBy is required: Nucleo runs every job as a user' });
        expect(await mx.submit(scan(1, { requestedBy: 999 }))).toEqual({ ok: false, reason: 'invalid_params', error: 'requestedBy is not a user' });
        // a name that would have to be re-written or trimmed could become another account's ("alice2", "bob")
        for (const id of [44, 46, 47, 48]) {
            expect(await mx.submit(scan(1, { requestedBy: id }))).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/cannot be a Unix account name/) });
        }
        // deactivated, or a record that never signs in
        for (const id of [49, 50]) {
            expect(await mx.submit(scan(1, { requestedBy: id }))).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/active MFF account/) });
        }
        expect(nucleo.requests).toHaveLength(0);
        expect(await rows()).toHaveLength(0);
    });

    test('a user Nucleo\'s clients file does not list is refused (401): nothing kept, the key stays free', async () => {
        const refused = await mx.submit(scan(1, { requestedBy: 45 }));
        expect(refused).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/as "carol": that account is not in the "users" list/) });
        expect(refused.jobId).toBeUndefined();
        expect(await rows()).toHaveLength(0);
        expect(await mx.submit(scan(1))).toMatchObject({ ok: true, alreadyRunning: false });
    });

    test('each user\'s projects are their own: asked about in that name, also when the names are the same', async () => {
        const a1 = await mx.submit(scan(1));
        const a2 = await mx.submit(scan(2));
        const b1 = await mx.submit(scan(3, { requestedBy: BOB }));
        const b2 = await mx.submit(scan(4, { requestedBy: BOB }));
        expect(b1.job.nucleo).toEqual(a1.job.nucleo);   // same project and job names, two different jobs
        nucleo.set(nucleoJob(a1), 'running');
        nucleo.set(nucleoJob(b2, 'bob'), 'succeeded');
        const before = nucleo.requests.length;
        const s = await mx.status([a1, a2, b1, b2].map((r) => r.job.jobId));
        expect(s.ok).toBe(true);
        expect(s.jobs.map((j) => j.state)).toEqual(['running', 'queued', 'queued', 'done']);
        const lists = nucleo.requests.slice(before).filter((r) => /\/jobs$/.test(r.path));
        expect(lists.map(behalfOf).sort()).toEqual(['alice', 'bob']);
    });

    test('a lost answer: a job of the same names recorded for another user does not hide this user\'s own', async () => {
        const a = await mx.submit(scan(1));
        nucleo.set(nucleoJob(a), 'succeeded');
        await mx.status(a.job.jobId);
        nucleo.behaviour.swallow = 'after';
        const lost = await mx.submit(scan(1, { requestedBy: BOB }));
        nucleo.behaviour.swallow = null;
        const found = await mx.status(lost.jobId);
        expect(found.jobs[0]).toMatchObject({ state: 'queued', requestedBy: BOB, nucleo: a.job.nucleo });
        expect(behalfOf(nucleo.requests.at(-1))).toBe('bob');
    });

    test('another user\'s unconfirmed submit is waited for, not given up: Nucleo could not stop a second scan', async () => {
        // Nucleo made the job: the other user is given it
        nucleo.behaviour.swallow = 'after';
        const made = await mx.submit(scan(1));
        nucleo.behaviour.swallow = null;
        expect(await mx.submit(scan(1, { requestedBy: BOB }))).toMatchObject({ ok: true, alreadyRunning: true, job: { jobId: made.jobId, requestedBy: ALICE } });
        expect(nucleo.jobs.size).toBe(1);
        // not there (yet): still held, until it can no longer be on its way
        nucleo.behaviour.swallow = 'before';
        const lost = await mx.submit(scan(2));
        nucleo.behaviour.swallow = null;
        const waiting = await mx.submit(scan(2, { requestedBy: BOB }));
        expect(waiting).toMatchObject({ ok: true, alreadyRunning: true, job: { jobId: lost.jobId, requestedBy: ALICE, state: 'queued', nucleo: { job: null } } });
        expect(nucleo.submits()).toHaveLength(2);
        await age(lost.jobId);
        const next = await mx.submit(scan(2, { requestedBy: BOB }));
        expect(next).toMatchObject({ ok: true, alreadyRunning: false, job: { requestedBy: BOB } });
        expect(behalfOf(nucleo.submits().at(-1))).toBe('bob');
        expect((await mx.status(lost.jobId)).jobs[0]).toMatchObject({ state: 'failed', error: 'Nucleo never received the job' });
    });

    test('one user no longer listed by Nucleo: only their jobs are stale, and no second scan is started for them', async () => {
        const a = await mx.submit(scan(1));
        const b = await mx.submit(scan(2, { requestedBy: BOB }));
        nucleo.users.delete('bob');
        nucleo.set(nucleoJob(a), 'succeeded');
        const s = await mx.status([b.job.jobId, a.job.jobId]);
        expect(s).toMatchObject({ ok: false, reason: 'refused', notFound: [] });
        expect(s.jobs.map((j) => [j.jobId, j.state, j.stale])).toEqual([[b.job.jobId, 'queued', true], [a.job.jobId, 'done', undefined]]);
        const byKey = await mx.latest(['mx:folder:1', 'mx:folder:2']);
        expect(byKey.jobs['mx:folder:2'].stale).toBe(true);
        expect(byKey.jobs['mx:folder:1'].stale).toBeUndefined();
        const submits = nucleo.submits().length;
        expect(await mx.submit(scan(2))).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/^No second job is started: .* submitted as "bob"/) });
        expect(nucleo.submits()).toHaveLength(submits);
        expect(await mx.cancel(b.job.jobId, { requestedBy: ALICE })).toMatchObject({ ok: false, reason: 'refused' });
        expect(await mx.submit(scan(3))).toMatchObject({ ok: true, alreadyRunning: false });   // others are unaffected
    });

    test('Nucleo unreachable: tried once, not once for every user\'s project', async () => {
        const a = await mx.submit(scan(1));
        const b = await mx.submit(scan(2, { requestedBy: BOB }));
        let calls = 0;
        const down = createNucleoService({ run, env: envFor(nucleo.url), logger: log,
            fetchImpl: async () => { calls += 1; throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } });
        const s = await down.forModule('mx').status([a.job.jobId, b.job.jobId]);
        expect(s).toMatchObject({ ok: false, reason: 'unreachable' });
        expect(s.jobs.map((j) => j.stale)).toEqual([true, true]);
        expect(calls).toBe(1);
    });

    test('Nucleo already runs a job of that key (core has no row for it): it is taken over, not doubled', async () => {
        const a = await mx.submit(scan(1));
        await run('DELETE FROM core_nucleo_jobs');
        const b = await mx.submit(scan(1));
        expect(b).toMatchObject({ ok: true, alreadyRunning: true, job: { nucleo: { job: a.job.nucleo.job } } });
        expect(nucleo.jobs.size).toBe(1);
    });

    test('one unfinished job per key, also when asked many times at once; finished frees the key', async () => {
        nucleo.behaviour.delay = 100;
        const many = await Promise.all(Array.from({ length: 5 }, () => mx.submit(scan(1))));
        nucleo.behaviour.delay = 0;
        expect(many.every((r) => r.ok)).toBe(true);
        expect(many.filter((r) => !r.alreadyRunning)).toHaveLength(1);
        expect(new Set(many.map((r) => r.job.jobId)).size).toBe(1);
        expect(nucleo.submits()).toHaveLength(1);
        expect(nucleo.jobs.size).toBe(1);
        const started = (await mx.status(many[0].job.jobId)).jobs[0];
        nucleo.set(nucleoJob({ job: started }), 'succeeded');
        // nothing has asked since: the next submit finds out by itself
        const again = await mx.submit(scan(1));
        expect(again).toMatchObject({ ok: true, alreadyRunning: false });
        expect(again.job.jobId).not.toBe(started.jobId);
        expect(nucleo.submits()).toHaveLength(2);
        // another module's same key is its own
        const other = service.forModule('cryoem');
        expect((await other.submit(cryoScan(1, { key: 'mx:folder:1' }))).alreadyRunning).toBe(false);
        // and without a key nothing is merged
        const a = await mx.submit(scan(2, { key: null }));
        const b = await mx.submit(scan(2, { key: null }));
        expect(a.job.jobId).not.toBe(b.job.jobId);
        expect(a.job.nucleo.job).not.toBe(b.job.nucleo.job);
    });

    test('status: queued, running with progress, done / failed with times and error; finished ones are not asked again', async () => {
        const a = await mx.submit(scan(1));
        const b = await mx.submit(scan(2));
        nucleo.set(nucleoJob(a), 'running', { progress: { fraction: 0.4, message: 'step 4' } });
        let s = await mx.status([b.job.jobId, a.job.jobId, 999]);
        expect(s).toMatchObject({ ok: true, notFound: [999] });
        expect(s.jobs.map((j) => [j.jobId, j.state])).toEqual([[b.job.jobId, 'queued'], [a.job.jobId, 'running']]);   // as asked
        expect(s.jobs[1]).toMatchObject({ progress: { fraction: 0.4, message: 'step 4' }, startedAt: expect.stringMatching(/Z$/), finishedAt: null });
        // unchanged states cost one list request, whatever their number; progress still moves
        nucleo.set(nucleoJob(a), 'running', { progress: { fraction: 0.9 } });
        let before = nucleo.requests.length;
        s = await mx.status([a.job.jobId, b.job.jobId]);
        expect(s.jobs[0].progress).toEqual({ fraction: 0.9 });
        expect(s.jobs.map((j) => j.jobId)).toEqual([a.job.jobId, b.job.jobId]);
        expect(nucleo.requests.length - before).toBe(1);
        nucleo.set(nucleoJob(a), 'succeeded', { progress: null });
        nucleo.set(nucleoJob(b), 'failed', { error: 'job ended with exit_code:1; see task.log and stderr.log' });
        s = await mx.status([String(a.job.jobId), BigInt(b.job.jobId)]);
        expect(s.jobs[0]).toMatchObject({ state: 'done', finished: true, nucleoState: 'succeeded', finishedAt: expect.stringMatching(/Z$/), error: null, progress: { fraction: 0.9 } });
        expect(s.jobs[1]).toMatchObject({ state: 'failed', finished: true, error: expect.stringMatching(/exit_code:1/) });
        before = nucleo.requests.length;
        await mx.status([a.job.jobId, b.job.jobId]);
        expect(nucleo.requests.length).toBe(before);
        expect(await mx.status([])).toEqual({ ok: true, jobs: [], notFound: [] });
    });

    test('list: this module\'s jobs, newest first, by key, task or unfinished only', async () => {
        const a = await mx.submit(scan(1));
        const b = await mx.submit(scan(2));
        await service.forModule('cryoem').submit(cryoScan(1));
        nucleo.set(nucleoJob(a), 'succeeded');
        expect((await mx.list()).jobs.map((j) => j.jobId)).toEqual([b.job.jobId, a.job.jobId]);
        expect((await mx.list({ key: 'mx:folder:1' })).jobs.map((j) => j.state)).toEqual(['done']);
        expect((await mx.list({ activeOnly: true })).jobs.map((j) => j.jobId)).toEqual([b.job.jobId]);
        expect((await mx.list({ task: 'other' })).jobs).toEqual([]);
        expect((await mx.list({ limit: 1 })).jobs).toHaveLength(1);
        expect((await mx.list({ key: "x' OR 1=1 --" })).jobs).toEqual([]);
    });

    test('latest: the newest job of each key in one call, null for a key that never had one', async () => {
        const old = await mx.submit(scan(1));
        nucleo.set(nucleoJob(old), 'failed', { error: 'x' });
        await mx.status(old.job.jobId);
        const one = await mx.submit(scan(1));
        const two = await mx.submit(scan(2));
        nucleo.set(nucleoJob(two), 'running');
        await service.forModule('cryoem').submit(cryoScan(3, { key: 'mx:folder:3' }));
        const r = await mx.latest(['mx:folder:1', 'mx:folder:2', 'mx:folder:3', '__proto__']);
        expect(r.ok).toBe(true);
        expect(Object.keys(r.jobs)).toEqual(['mx:folder:1', 'mx:folder:2', 'mx:folder:3', '__proto__']);
        expect(r.jobs['mx:folder:1']).toMatchObject({ jobId: one.job.jobId, state: 'queued' });
        expect(r.jobs['mx:folder:2']).toMatchObject({ jobId: two.job.jobId, state: 'running' });
        expect(r.jobs['mx:folder:3']).toBeNull();   // another module's
        expect((await mx.latest('mx:folder:2')).jobs['mx:folder:2'].jobId).toBe(two.job.jobId);
        expect(await mx.latest([])).toEqual({ ok: true, jobs: {} });
        for (const bad of [undefined, 5, [''], ['k'.repeat(129)], Array.from({ length: 501 }, (_, i) => `k${i}`)]) {
            expect(await mx.latest(bad)).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        await nucleo.close();
        const down = await mx.latest(['mx:folder:2', 'none']);
        expect(down).toMatchObject({ ok: false, reason: 'unreachable', jobs: { 'mx:folder:2': { stale: true }, none: null } });
        nucleo = fakeNucleo(); await nucleo.listen();   // (afterEach closes one)
    });

    test('whatever the key holds, Nucleo is given one it can look up again, and a lost answer is found', async () => {
        const keys = ['mx:folder:12', 'a/b c+d%41&e=f#g?h', 'données 🧪', 'x'.repeat(128), `${'é'.repeat(100)}1`, `${'é'.repeat(100)}2`, '~~~mff-1', ':x', null];
        const sent = [];
        for (const [i, key] of keys.entries()) {
            const made = await mx.submit(scan(100 + i, { key }));
            expect(made).toMatchObject({ ok: true, alreadyRunning: false, job: { key } });
            sent.push(nucleo.submits().at(-1).body.key);
            // the answer is "lost": core has the row but no job, and must find it by the key alone
            await run("UPDATE core_nucleo_jobs SET job = NULL, project = NULL, nucleo_state = 'submitting' WHERE id = ?", [made.job.jobId]);
            const found = await mx.status(made.job.jobId);
            expect(found.jobs[0].nucleo).toEqual(made.job.nucleo);
        }
        for (const key of sent) {
            expect(key).toMatch(/^mx~~[A-Za-z0-9_.~-]+$/);
            expect(key.length).toBeLessThanOrEqual(200);
        }
        expect(new Set(sent).size).toBe(keys.length);
        expect(sent[0]).toBe('mx~~mx~3afolder~3a12');
        expect(sent[4]).toMatch(/^mx~~~sha256\.[0-9a-f]{64}$/);
    });

    test('a module sees and cancels only its own jobs', async () => {
        const a = await mx.submit(scan(1));
        const other = service.forModule('cryoem');
        expect(await other.status(a.job.jobId)).toEqual({ ok: true, jobs: [], notFound: [a.job.jobId] });
        expect((await other.list()).jobs).toEqual([]);
        expect(await other.cancel(a.job.jobId)).toEqual({ ok: false, reason: 'not_found', error: 'No such job' });
        expect(nucleo.requests.some((r) => /cancel/.test(r.path))).toBe(false);
    });

    test('cancel: asked in the submitter\'s name, true once Nucleo says so; again, or after the end, is not an error', async () => {
        const a = await mx.submit(scan(1));
        nucleo.set(nucleoJob(a), 'running');
        const asked = await mx.cancel(a.job.jobId, { requestedBy: 43 });
        expect(asked).toMatchObject({ ok: true, alreadyFinished: false, job: { state: 'running', finished: false } });
        expect(nucleo.jobs.get(nucleoJob(a)).cancelAsked).toBe(true);
        expect(behalfOf(nucleo.requests.find((r) => /cancel$/.test(r.path)))).toBe('alice');   // the job is alice's there
        expect(log.lines.join()).toContain(`"jobId":${a.job.jobId},"cancelledBy":${BOB},"submittedAs":"alice"`);
        expect((await mx.submit(scan(1))).alreadyRunning).toBe(true);   // not over yet: no second scan
        nucleo.set(nucleoJob(a), 'cancelled');
        expect((await mx.status(a.job.jobId)).jobs[0]).toMatchObject({ state: 'cancelled', finished: true });
        expect(await mx.cancel(a.job.jobId)).toMatchObject({ ok: true, alreadyFinished: true, job: { state: 'cancelled' } });
        // ended in Nucleo without core knowing yet: its 409 is turned into the same answer
        const b = await mx.submit(scan(1));
        nucleo.set(nucleoJob(b), 'succeeded');
        expect(await mx.cancel(b.job.jobId)).toMatchObject({ ok: true, alreadyFinished: true, job: { state: 'done' } });
    });

    test('what Nucleo refuses leaves no job and no held key', async () => {
        expect(await mx.submit(scan(1, { params: {} }))).toEqual({ ok: false, reason: 'invalid_params', error: 'Nucleo: invalid parameters: folder_id: required' });
        expect(await mx.submit(scan(1, { task: 'nosuch' }))).toMatchObject({ ok: false, reason: 'not_found', error: 'Nucleo: app guidamx has no task nosuch' });
        expect(await mx.submit(scan(1, { app: 'nosuchapp' }))).toMatchObject({ ok: false, reason: 'not_found' });
        // a wrong token: refused, and not repeated back even when Nucleo's own message holds it
        const wrong = build({ ...envFor(nucleo.url), NUCLEO_TOKEN: 'another-token-not-real' }).forModule('mx');
        const refused = await wrong.submit(scan(1));
        expect(refused).toMatchObject({ ok: false, reason: 'refused', error: expect.stringContaining('[token]') });
        expect(refused.error).not.toContain('another-token-not-real');
        expect(await rows()).toHaveLength(0);
        expect((await mx.submit(scan(1))).alreadyRunning).toBe(false);
    });

    test('Nucleo down: unreachable, nothing kept; a redirect is never followed', async () => {
        // a port nobody listens on (not a low one: fetch refuses some of those itself)
        const gone = fakeNucleo(); await gone.listen(); await gone.close();
        const down = build(envFor(gone.url)).forModule('mx');
        expect(await down.submit(scan(1))).toEqual({ ok: false, reason: 'unreachable', error: 'Nucleo cannot be reached (ECONNREFUSED)' });
        expect(await rows()).toHaveLength(0);
        nucleo.behaviour.redirect = true;
        expect(await mx.submit(scan(1))).toMatchObject({ ok: false, reason: 'unreachable' });
        expect(nucleo.requests).toHaveLength(1);
    });

    test('status while Nucleo is down: the last known states, marked stale', async () => {
        const a = await mx.submit(scan(1));
        const b = await mx.submit(scan(2));
        nucleo.set(nucleoJob(b), 'succeeded');
        await mx.status(b.job.jobId);
        await nucleo.close();
        const s = await mx.status([a.job.jobId, b.job.jobId]);
        expect(s).toMatchObject({ ok: false, reason: 'unreachable', notFound: [] });
        expect(s.jobs.map((j) => [j.state, j.stale])).toEqual([['queued', true], ['done', undefined]]);
        expect((await mx.status(b.job.jobId)).ok).toBe(true);   // finished: Nucleo is not needed
        expect(await mx.cancel(a.job.jobId)).toMatchObject({ ok: false, reason: 'unreachable' });
        expect(await mx.submit(scan(1))).toMatchObject({ ok: false, reason: 'unreachable' });   // never a second scan on a guess
        expect(await rows()).toHaveLength(2);
        nucleo = fakeNucleo(); await nucleo.listen();   // (afterEach closes one)
    });

    test('the answer to a submit is lost after Nucleo made the job: found by its key, never made twice', async () => {
        nucleo.behaviour.swallow = 'after';
        const lost = await mx.submit(scan(1));
        expect(lost).toMatchObject({ ok: false, reason: 'unreachable', jobId: expect.any(Number) });
        nucleo.behaviour.swallow = null;
        expect((await mx.status(lost.jobId)).jobs[0]).toMatchObject({ state: 'queued', nucleoState: 'waiting', nucleo: { job: 'J1' } });
        expect(await mx.submit(scan(1))).toMatchObject({ ok: true, alreadyRunning: true, job: { jobId: lost.jobId } });
        expect(nucleo.submits()).toHaveLength(1);
        expect(nucleo.jobs.size).toBe(1);
    });

    test('a lost answer for a key used before: an older job of the key, already recorded, is not taken for it', async () => {
        const old = await mx.submit(scan(1));
        nucleo.set(nucleoJob(old), 'succeeded');
        await mx.status(old.job.jobId);
        nucleo.behaviour.swallow = 'before';
        const lost = await mx.submit(scan(1));
        nucleo.behaviour.swallow = null;
        expect((await mx.status(lost.jobId)).jobs[0]).toMatchObject({ state: 'queued', nucleoState: 'submitting', nucleo: { job: null } });
        await age(lost.jobId);
        expect((await mx.status(lost.jobId)).jobs[0]).toMatchObject({ state: 'failed', error: 'Nucleo never received the job' });
    });

    test('a submit Nucleo never got: asking again sends it at once, and there is still one job', async () => {
        nucleo.behaviour.swallow = 'before';
        const lost = await mx.submit(scan(1));
        expect(lost).toMatchObject({ ok: false, reason: 'unreachable', jobId: expect.any(Number) });
        nucleo.behaviour.swallow = null;
        expect(await mx.cancel(lost.jobId)).toMatchObject({ ok: false, reason: 'error', error: expect.stringMatching(/still being sent/) });
        const next = await mx.submit(scan(1));
        expect(next).toMatchObject({ ok: true, alreadyRunning: false, job: { nucleo: { job: 'J1' } } });
        expect(nucleo.jobs.size).toBe(1);
        expect((await mx.status(lost.jobId)).jobs[0]).toMatchObject({ state: 'failed', error: 'Nucleo never confirmed the job' });
    });

    test('while a submit is still out, another request for the key waits for nothing and starts nothing', async () => {
        nucleo.behaviour.delay = 250;
        const first = mx.submit(scan(1));
        await new Promise((resolve) => setTimeout(resolve, 80));
        const row = (await rows())[0];
        await age(Number(row.id));   // however old it looks, it is on its way
        nucleo.behaviour.swallow = null;
        expect(await mx.submit(scan(1))).toMatchObject({ ok: true, alreadyRunning: true, job: { jobId: Number(row.id) } });
        expect(await first).toMatchObject({ ok: true, alreadyRunning: false });
        expect(nucleo.submits()).toHaveLength(1);
    });

    test('a 5xx on submit is not taken as "not done"', async () => {
        await mx.submit(scan(1));
        nucleo.behaviour.broken = true;
        expect(await mx.submit(scan(2))).toMatchObject({ ok: false, reason: 'error', jobId: expect.any(Number) });
        expect(await rows()).toHaveLength(2);
    });

    test('left by a restart: with no job of its key in Nucleo it is failed, and the key is free', async () => {
        const r = await run(`INSERT INTO core_nucleo_jobs (ref, module_id, caller_key, active_key, app, task, title, params_json, on_behalf_of, nucleo_state, created_at)
            VALUES ('mff-000000000000', 'mx', 'k', 'k', 'guidamx', 'rawscan', 't', '{}', 'alice', 'submitting', UTC_TIMESTAMP())`);
        await age(Number(r.insertId));
        expect((await mx.status(Number(r.insertId))).jobs[0]).toMatchObject({ state: 'failed', error: 'Nucleo never received the job' });
        expect((await mx.submit(scan(1, { key: 'k' }))).alreadyRunning).toBe(false);
    });

    test('a job Nucleo no longer has is failed', async () => {
        const a = await mx.submit(scan(1));
        nucleo.jobs.clear();
        expect((await mx.status(a.job.jobId)).jobs[0]).toMatchObject({ state: 'failed', error: 'Nucleo no longer has this job' });
        expect((await mx.submit(scan(1))).alreadyRunning).toBe(false);
    });

    test('a finished job is never turned back by a slower, older answer', async () => {
        const a = await mx.submit(scan(1));
        nucleo.set(nucleoJob(a), 'running');
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const slow = createNucleoService({ run, env: envFor(nucleo.url), logger: log,
            fetchImpl: async (url, options) => { const answer = await fetch(url, options); const text = await answer.text(); await gate; return { ok: answer.ok, status: answer.status, text: async () => text }; } });
        const old = slow.forModule('mx').status(a.job.jobId);
        await new Promise((resolve) => setTimeout(resolve, 150));
        nucleo.set(nucleoJob(a), 'succeeded');
        await mx.status(a.job.jobId);
        release();
        expect((await old).jobs[0].state).toBe('done');
        expect((await mx.status(a.job.jobId)).jobs[0].state).toBe('done');
    });

    describe('quick requests', () => {
        const quickApi = (extra = {}) => {
            const s = createNucleoService({ run, env: envFor(nucleo.url), logger: log, timeoutMs: 200, quickTimeoutMs: 1500, ...extra });
            s.declare('mx', [], ['formats.list', 'screens.list', 'barcode.check'].map((request) => ({ app: 'crystaleye', request })));
            return s.forModule('mx');
        };
        const formats = (extra = {}) => ({ app: 'crystaleye', request: 'formats.list', requestedBy: ALICE, ...extra });

        test('asked in the user\'s name, the answer given as it is; nothing is kept, so each call asks again', async () => {
            let count = 0;
            nucleo.quick.set('crystaleye/formats.list', (args, account) => { count += 1; return [200, { formats: ['MRC 2-drop'], count, args, account }]; });
            const api = quickApi();
            expect(await api.quick(formats({ args: { plate: 5n }, requestedBy: { id: ALICE, username: 'not-taken-from-the-module' } })))
                .toEqual({ ok: true, result: { formats: ['MRC 2-drop'], count: 1, args: { plate: 5 }, account: 'alice' } });
            expect(nucleo.requests[0]).toMatchObject({ method: 'POST', path: '/api/v1/apps/crystaleye/quick/formats.list', query: '', body: { plate: 5 }, headers: { authorization: `Bearer ${TOKEN}`, 'x-nucleo-on-behalf-of': 'alice', 'x-nucleo-client': 'web' } });
            expect((await api.quick(formats())).result).toMatchObject({ count: 2, args: {} });
            expect(await rows()).toHaveLength(0);
        });

        test('roles: the asker\'s stored roles go with the request only when NUCLEO_SEND_ROLES is true', async () => {
            nucleo.quick.set('crystaleye/formats.list', () => [200, {}]);
            await quickApi().quick(formats());
            await quickApi({ env: { ...envFor(nucleo.url), NUCLEO_SEND_ROLES: 'true' } }).quick(formats({ requestedBy: { id: ALICE, roles: ['made_up'] } }));
            await quickApi({ env: { ...envFor(nucleo.url), NUCLEO_SEND_ROLES: 'true' } }).quick(formats({ requestedBy: BOB }));
            expect(nucleo.requests.map((r) => r.headers['x-nucleo-roles'])).toEqual([undefined, 'developer,facility_manager', '']);
        });

        test('project: sent as ?project= in the user\'s name; only a plain project name; nothing else changes', async () => {
            nucleo.quick.set('crystaleye/formats.list', (args, account, project) => [200, { args, account, project }]);
            const api = quickApi();
            expect(api.quickProject).toBe(true);
            expect(await api.quick(formats({ args: { job: 'J3' }, project: 'P1_MFF_scans_301126' })))
                .toEqual({ ok: true, result: { args: { job: 'J3' }, account: 'alice', project: 'P1_MFF_scans_301126' } });
            expect(nucleo.requests[0]).toMatchObject({ method: 'POST', path: '/api/v1/apps/crystaleye/quick/formats.list', query: '?project=P1_MFF_scans_301126', body: { job: 'J3' }, headers: { 'x-nucleo-on-behalf-of': 'alice' } });
            nucleo.requests.length = 0;
            // none, null and undefined: as before, no query
            for (const project of [undefined, null]) expect((await api.quick(formats({ project }))).result.project).toBeNull();
            expect(nucleo.requests.map((r) => r.query)).toEqual(['', '']);
            nucleo.requests.length = 0;
            for (const project of ['', ' ', 'P1 x', 'P1&x=1', 'P1/../x', 'a?b', '#', '%2e', '../x', 'é', '.x', 'x'.repeat(129), 5, {}, ['P1'], true]) {
                expect(await api.quick(formats({ project }))).toMatchObject({ ok: false, reason: 'invalid_params', error: expect.stringMatching(/project must be/) });
            }
            expect(nucleo.requests).toHaveLength(0);
        });

        test('a user who may not use Nucleo: refused before anything is sent', async () => {
            const api = quickApi();
            for (const requestedBy of [44, 46, 47, 48, 49, 50]) {
                expect(await api.quick(formats({ requestedBy }))).toMatchObject({ ok: false, reason: 'refused' });
            }
            expect(await api.quick(formats({ requestedBy: 999 }))).toMatchObject({ ok: false, reason: 'invalid_params' });
            expect(nucleo.requests).toHaveLength(0);
        });

        test('what Nucleo refuses or cannot do is answered, without the token', async () => {
            const api = quickApi();
            const fail = (status, code, message) => () => [status, { error: { code, message, details: {} } }];
            nucleo.quick.set('crystaleye/formats.list', fail(502, 'tools_failed', 'RockMaker cannot be reached'));
            expect(await api.quick(formats())).toEqual({ ok: false, reason: 'error', error: 'Nucleo: RockMaker cannot be reached' });
            nucleo.quick.set('crystaleye/formats.list', fail(404, 'not_found', 'no quick request formats.list'));
            expect(await api.quick(formats())).toMatchObject({ ok: false, reason: 'not_found' });
            nucleo.quick.set('crystaleye/formats.list', fail(400, 'invalid_params', 'bad arguments'));
            expect(await api.quick(formats())).toMatchObject({ ok: false, reason: 'invalid_params' });
            // not in the client's "quick" list
            expect(await api.quick(formats({ request: 'screens.list' }))).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/"quick" list.*may only read/) });
            // a user the clients file does not list
            expect(await api.quick(formats({ requestedBy: 45 }))).toMatchObject({ ok: false, reason: 'refused', error: expect.stringMatching(/"users" list/) });
            const wrong = createNucleoService({ run, env: { ...envFor(nucleo.url), NUCLEO_TOKEN: 'another-token-9876' }, logger: log });
            wrong.declare('mx', [], [{ app: 'crystaleye', request: 'formats.list' }]);
            const refused = await wrong.forModule('mx').quick(formats());
            expect(refused).toMatchObject({ ok: false, reason: 'refused' });
            expect(JSON.stringify([refused, log.lines])).not.toContain('another-token-9876');
        });

        test('an answer must be one JSON object, up to 4 MiB', async () => {
            const api = quickApi();
            for (const text of ['[1]', 'not json', '', '7']) {
                nucleo.quick.set('crystaleye/formats.list', () => [200, text]);
                expect(await api.quick(formats())).toMatchObject({ ok: false, reason: 'error', error: expect.stringMatching(/cannot be read/) });
            }
            const sized = (bytes) => JSON.stringify({ x: 'a'.repeat(bytes - 8) });
            nucleo.quick.set('crystaleye/formats.list', () => [200, sized(4 * 1024 * 1024)]);
            expect((await api.quick(formats())).ok).toBe(true);
            nucleo.quick.set('crystaleye/formats.list', () => [200, sized(4 * 1024 * 1024 + 1)]);
            expect(await api.quick(formats())).toEqual({ ok: false, reason: 'error', error: 'The answer from Nucleo is too large' });
        });

        test('it has its own, longer time limit; no answer, no Nucleo and a redirect are "unreachable", tried once', async () => {
            nucleo.quick.set('crystaleye/formats.list', () => [200, { formats: [] }]);
            nucleo.behaviour.delay = 500;   // longer than the job calls' limit here
            expect(await quickApi().quick(formats())).toEqual({ ok: true, result: { formats: [] } });
            nucleo.requests.length = 0;
            expect(await quickApi({ quickTimeoutMs: 100 }).quick(formats())).toEqual({ ok: false, reason: 'unreachable', error: 'Nucleo cannot be reached (no answer in time)' });
            expect(nucleo.requests).toHaveLength(1);
            nucleo.behaviour = { redirect: true };
            expect(await quickApi().quick(formats())).toMatchObject({ ok: false, reason: 'unreachable' });
            const down = createNucleoService({ run, env: envFor('http://127.0.0.1:1'), logger: log });
            down.declare('mx', [], [{ app: 'crystaleye', request: 'formats.list' }]);
            expect(await down.forModule('mx').quick(formats())).toMatchObject({ ok: false, reason: 'unreachable' });
        });
    });
});
