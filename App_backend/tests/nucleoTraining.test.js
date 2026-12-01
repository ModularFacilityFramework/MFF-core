// coreApi.nucleo.training (services/nucleoService.js, nucleoTrainingRules.js): what a module may ask of Nucleo's
// training-data store. The stand-in below records what it is sent and answers in the shapes of Nucleo 0.16.0's design.
// No database is needed: the only query is the user lookup, stubbed here.
const http = require('http');
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();   // the module loader needs core's settings
const { createNucleoService } = require('../src/core/services/nucleoService');
const { normalizeNucleoTraining } = require('../src/core/services/nucleoTrainingRules');

const TOKEN = 'test-token-not-real-0123456789';
const ID = '0193b2c4-5e2a-7c1d-9a0b-3f4e5d6c7b8a';
const SHA = 'a'.repeat(64);
const USERS = {
    1: { username: 'alice', status: 'active', account_type: 'standard' },
    2: { username: 'José Peña 100%', status: 'active', account_type: 'standard' },
    3: { username: 'gone', status: 'suspended', account_type: 'standard' },
    4: { username: 'nologin', status: 'active', account_type: 'no_login' },
    5: { username: 'bad\r\nname', status: 'active', account_type: 'standard' }
};

let server; let url; let seen; let answer;
beforeAll((done) => {
    server = http.createServer((req, res) => {
        let text = '';
        req.on('data', (c) => { text += c; });
        req.on('end', () => {
            seen.push({ method: req.method, url: req.url, headers: req.headers, body: text ? JSON.parse(text) : null });
            const [status, body, type = 'application/json'] = answer(req);
            res.writeHead(status, { 'Content-Type': type });
            res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
        });
    });
    server.listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${server.address().port}`; done(); });
});
afterAll((done) => { server.close(done); });
beforeEach(() => { seen = []; answer = () => [200, { ok: 'yes' }]; });

const logs = [];
const logger = { info: (fields, message) => logs.push({ fields, message }), warn: () => {} };
const service = (env = { NUCLEO_URL: url, NUCLEO_TOKEN: TOKEN }) => createNucleoService({
    run: async (sql, [id]) => (USERS[id] ? [USERS[id]] : []), env, logger
});
const moduleWith = (flag, env) => {
    const s = service(env);
    s.declare('ai', [], [], normalizeNucleoTraining(flag, 'ai'));
    return s.forModule('ai').training;
};
const full = () => moduleWith({ read: true, review: true });

describe('the manifest flag', () => {
    test('only true gives a right; anything else gives none', () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(normalizeNucleoTraining(undefined, 'm')).toEqual({ read: false, review: false });
        expect(normalizeNucleoTraining(true, 'm')).toEqual({ read: false, review: false });
        expect(normalizeNucleoTraining([], 'm')).toEqual({ read: false, review: false });
        expect(normalizeNucleoTraining({ read: 'yes', review: 1, write: true }, 'm')).toEqual({ read: false, review: false });
        expect(normalizeNucleoTraining({ read: true }, 'm')).toEqual({ read: true, review: false });
        warn.mockRestore();
    });

    test('a module without it, or never declared, is refused and nothing is sent', async () => {
        const undeclared = service().forModule('other').training;
        for (const training of [moduleWith(undefined), moduleWith({ review: true }), undeclared]) {
            expect(await training.request({ method: 'GET', path: '/cases', requestedBy: 1 })).toMatchObject({ ok: false, reason: 'refused' });
            expect(await training.image(SHA, { requestedBy: 1 })).toMatchObject({ ok: false, reason: 'refused' });
        }
        expect(seen).toEqual([]);
    });

    test('review calls need "review"; reading does not', async () => {
        const training = moduleWith({ read: true });
        for (const [method, path, body] of [['PATCH', `/records/${ID}`, { revision: 1 }], ['POST', `/records/${ID}/validation`, { revision: 1, status: 'validated' }]]) {
            const out = await training.request({ method, path, body, requestedBy: 1 });
            expect(out).toMatchObject({ ok: false, reason: 'refused' });
            expect(out.error).toContain('"review": true');
        }
        expect(seen).toEqual([]);
        expect((await training.request({ method: 'GET', path: '/cases', requestedBy: 1 })).ok).toBe(true);
    });

    test('removing a module removes its rights', async () => {
        const s = service();
        s.declare('ai', [], [], { read: true, review: true });
        const kept = s.forModule('ai').training;
        s.unregisterModule('ai');
        expect(await kept.request({ method: 'GET', path: '/cases', requestedBy: 1 })).toMatchObject({ ok: false, reason: 'refused' });
        expect(seen).toEqual([]);
    });
});

describe('what may be asked', () => {
    test('each allowed call goes to /api/v1/training with the token and the actor, and no On-Behalf-Of', async () => {
        const training = full();
        const calls = [
            ['GET', '/cases'], ['GET', '/records'], ['GET', `/records/${ID}`], ['GET', `/records/${ID}/events`],
            ['GET', `/records/${ID}/history`], ['GET', `/records/${ID}/revisions/3`],
            ['PATCH', `/records/${ID}`, { revision: 3, note: 'x', score: 7, marks: [] }],
            ['POST', `/records/${ID}/validation`, { revision: 3, status: 'rejected', note: 'blurred' }]
        ];
        for (const [method, path, body] of calls) {
            const out = await training.request({ method, path, body, requestedBy: { id: 1, username: 'someone-else' } });
            expect(out).toEqual({ ok: true, status: 200, data: { ok: 'yes' } });
        }
        expect(seen.map((r) => [r.method, r.url, r.body])).toEqual(calls.map(([m, p, b]) => [m, `/api/v1/training${p}`, b || null]));
        for (const r of seen) {
            expect(r.headers.authorization).toBe(`Bearer ${TOKEN}`);
            expect(r.headers['x-nucleo-actor']).toBe('alice');   // looked up by id: what the module's object says is not used
            expect(r.headers).not.toHaveProperty('x-nucleo-on-behalf-of');
        }
    });

    test('anything else is refused by core and never sent', async () => {
        const training = full();
        const calls = [
            ['POST', '/records'], ['POST', `/records/${ID}/append`], ['POST', `/records/${ID}/complete`], ['POST', '/check'],
            ['POST', '/images'], ['POST', '/images/chunks'], ['DELETE', `/records/${ID}`], ['PUT', `/records/${ID}`],
            ['get', '/cases'], ['GET', 'cases'], ['GET', '/cases/'], ['GET', '/cases?x=1'], ['GET', '/records/123'],
            ['GET', `/records/${ID}/revisions/0`], ['GET', `/records/${ID}/revisions/1.5`], ['GET', `/records/${ID}/../../check`],
            ['GET', `/records/${ID}%2F..`], ['GET', '/records/..'], ['GET', `/records/${ID}\n`], ['GET', '/../apps'], ['GET', `/images/${SHA}`]
        ];
        for (const [method, path] of calls) {
            expect([method, path, await training.request({ method, path, requestedBy: 1 })]).toEqual([method, path, expect.objectContaining({ ok: false, reason: 'invalid_params' })]);
        }
        expect(seen).toEqual([]);
    });

    test('the list takes its filters and subject.<key>, written safely into the address', async () => {
        const out = await full().request({
            method: 'GET', path: '/records', requestedBy: 1,
            query: { case: 'crystal_drop', key: 'plate123/A1_1/b5.jpg#jsmith', 'subject.barcode': 'CE 1&limit=500', limit: 50, full: true, complete: false, status: undefined, after: null }
        });
        expect(out.ok).toBe(true);
        expect(seen[0].url).toBe('/api/v1/training/records?case=crystal_drop&key=plate123%2FA1_1%2Fb5.jpg%23jsmith&subject.barcode=CE%201%26limit%3D500&limit=50&full=true&complete=false');
    });

    test('other filters, lists of values and long values are refused', async () => {
        const training = full();
        for (const [path, query] of [
            ['/records', { actor: 'bob' }], ['/records', { 'subject.': 'x' }], ['/records', { 'subject.a&b': 'x' }],
            ['/records', { status: ['a', 'b'] }], ['/records', { status: { $ne: 1 } }], ['/records', { key: 'k'.repeat(513) }],
            ['/records', { limit: Infinity }], ['/records', 'case=x'], [`/records/${ID}`, { full: 1 }], [`/records/${ID}/events`, { key: 'x' }]
        ]) {
            expect(await training.request({ method: 'GET', path, query, requestedBy: 1 })).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        expect(seen).toEqual([]);
    });

    test('an edit may say "review": true, which is not sent on', async () => {
        const body = { revision: 3, review: true, score: 5 };
        expect((await full().request({ method: 'PATCH', path: `/records/${ID}`, body, requestedBy: 1 })).ok).toBe(true);
        expect(seen[0].body).toEqual({ revision: 3, score: 5 });
        expect(body.review).toBe(true);   // the module's own object is not touched
    });

    test('a body holds only the listed fields', async () => {
        const training = full();
        for (const [method, path, body] of [
            ['PATCH', `/records/${ID}`, { revision: 1, review: false }], ['PATCH', `/records/${ID}`, { revision: 1, review: 'true' }],
            ['PATCH', `/records/${ID}`, { revision: 1, marked_by: 'bob' }], ['PATCH', `/records/${ID}`, { revision: 1, source: {} }],
            ['PATCH', `/records/${ID}`, { revision: 1, fields: { score: 5 } }], ['PATCH', `/records/${ID}`, undefined],
            ['PATCH', `/records/${ID}`, [1]], ['POST', `/records/${ID}/validation`, { revision: 1, status: 'validated', by: 'bob' }],
            ['POST', `/records/${ID}/validation`, { revision: 1, status: 'validated', review: true }],
            ['GET', '/cases', {}]
        ]) {
            expect(await training.request({ method, path, body, requestedBy: 1 })).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        // what JSON leaves out is not sent, and cannot get past the check
        expect(await training.request({ method: 'PATCH', path: `/records/${ID}`, body: { toJSON: () => ({ revision: 1, marked_by: 'bob' }) }, requestedBy: 1 })).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(await training.request({ method: 'PATCH', path: `/records/${ID}`, body: { revision: 1, data: { blob: 'x'.repeat(64 * 1024 * 1024) } }, requestedBy: 1 })).toEqual({ ok: false, reason: 'invalid_params', error: 'body is too large' });
        expect(seen).toEqual([]);
    });
});

describe('who is acting', () => {
    const ask = (requestedBy, method = 'GET', path = '/cases', body) => full().request({ method, path, body, requestedBy });

    test('a name that is not plain text is percent-encoded, "%" included', async () => {
        expect((await ask(2)).ok).toBe(true);
        expect(seen[0].headers['x-nucleo-actor']).toBe('Jos%C3%A9%20Pe%C3%B1a%20100%25');
        expect(decodeURIComponent(seen[0].headers['x-nucleo-actor'])).toBe(USERS[2].username);
    });

    test('nobody, an unknown user, one who cannot sign in or an unsendable name: nothing is sent', async () => {
        expect(await ask(null)).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(await ask('alice')).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(await ask(99)).toMatchObject({ ok: false, reason: 'invalid_params' });
        for (const id of [3, 4, 5]) expect(await ask(id)).toMatchObject({ ok: false, reason: 'refused' });
        expect(seen).toEqual([]);
    });

    test('no review is sent for someone being viewed as; a review that is sent is logged', async () => {
        const body = { revision: 1, status: 'validated' };
        const out = await ask({ id: 1, viewAs: { realUserId: 9, mode: 'user' } }, 'POST', `/records/${ID}/validation`, body);
        expect(out).toMatchObject({ ok: false, reason: 'refused' });
        expect(seen).toEqual([]);
        logs.length = 0;
        await ask(1, 'POST', `/records/${ID}/validation`, body);
        expect(logs).toEqual([{ fields: { module: 'ai', userId: 1, method: 'POST', path: `/records/${ID}/validation`, status: 200 }, message: 'Nucleo training: a review was sent' }]);
    });
});

describe('what comes back', () => {
    test('Nucleo\'s error code and status are passed on, and nothing throws', async () => {
        const training = full();
        const refusal = (status, code, message) => { answer = () => [status, { error: { code, message, details: {} } }]; };
        const ask = () => training.request({ method: 'PATCH', path: `/records/${ID}`, body: { revision: 1, review: true }, requestedBy: 1 });
        refusal(409, 'revision_conflict', 'the record is at revision 2');
        expect(await ask()).toEqual({ ok: false, reason: 'error', error: 'Nucleo: the record is at revision 2', status: 409, code: 'revision_conflict' });
        refusal(404, 'training_off', 'the training store is off');
        expect(await ask()).toMatchObject({ ok: false, reason: 'not_found', status: 404, code: 'training_off' });
        refusal(403, 'forbidden', `no review for ${TOKEN}`);
        const denied = await ask();
        expect(denied).toMatchObject({ ok: false, reason: 'refused', status: 403, code: 'forbidden' });
        expect(denied.error).toContain('"training" entry');
        expect(denied.error).not.toContain(TOKEN);
        refusal(401, 'forbidden', 'bad token');
        expect(await ask()).toEqual({ ok: false, reason: 'refused', error: 'Nucleo: bad token', status: 401, code: 'forbidden' });
    });

    test('an edit Nucleo took but whose answer cannot be read is not told as simply failed', async () => {
        const s = createNucleoService({ run: async () => [USERS[1]], env: { NUCLEO_URL: url, NUCLEO_TOKEN: TOKEN }, logger, maxAnswerBytes: 100 });
        s.declare('ai', [], [], { read: true, review: true });
        const training = s.forModule('ai').training;
        answer = () => [200, { record: 'x'.repeat(500) }];
        const edit = await training.request({ method: 'PATCH', path: `/records/${ID}`, body: { revision: 1 }, requestedBy: 1 });
        expect(edit).toEqual({ ok: false, reason: 'error', status: 200, error: 'Nucleo took the change, but its answer could not be read (The answer from Nucleo is too large): read the record again' });
        const read = await training.request({ method: 'GET', path: `/records/${ID}`, requestedBy: 1 });
        expect(read).toEqual({ ok: false, reason: 'error', status: 200, error: 'The answer from Nucleo is too large' });
    });

    test('an edit of several MiB goes through whole', async () => {
        const marks = Array.from({ length: 10000 }, (_, i) => ({ image: 0, kind: 'point', x: 0.5, y: 0.5, units: 'fraction', number: i, note: 'n'.repeat(1000) }));
        expect((await full().request({ method: 'PATCH', path: `/records/${ID}`, body: { revision: 1, marks }, requestedBy: 1 })).ok).toBe(true);
        expect(seen[0].body.marks).toHaveLength(10000);
    });

    test('an image comes as its type and bytes', async () => {
        const bytes = Buffer.from([0xff, 0xd8, 0x00, 0x80, 0xff, 0xd9]);
        answer = () => [200, bytes, 'image/jpeg'];
        const training = moduleWith({ read: true });
        expect(await training.image(SHA, { max: 1024, requestedBy: 1 })).toEqual({ ok: true, type: 'image/jpeg', bytes });
        expect((await training.image(SHA, { requestedBy: 1 })).bytes).toEqual(bytes);
        expect(seen.map((r) => r.url)).toEqual([`/api/v1/training/images/${SHA}?max=1024`, `/api/v1/training/images/${SHA}`]);
        expect(seen[0].headers['x-nucleo-actor']).toBe('alice');
    });

    test('a wrong name or size is not sent; a missing image and a non-image answer are failures', async () => {
        const training = full();
        for (const [sha, max] of [['A'.repeat(64), null], ['a'.repeat(63), null], [`${SHA}/..`, null], [undefined, null], [SHA, 100], [SHA, '256&x=1']]) {
            expect(await training.image(sha, { max, requestedBy: 1 })).toMatchObject({ ok: false, reason: 'invalid_params' });
        }
        expect(await training.image(SHA)).toMatchObject({ ok: false, reason: 'invalid_params' });
        expect(seen).toEqual([]);
        answer = () => [404, { error: { code: 'not_found', message: 'no such image' } }];
        expect(await training.image(SHA, { requestedBy: 1 })).toMatchObject({ ok: false, reason: 'not_found', status: 404, code: 'not_found' });
        answer = () => [200, '<html>', 'text/html'];
        expect(await training.image(SHA, { requestedBy: 1 })).toMatchObject({ ok: false, reason: 'error' });
    });

    test('not configured and not reachable are said as such', async () => {
        expect(await moduleWith({ read: true }, {}).request({ method: 'GET', path: '/cases', requestedBy: 1 })).toMatchObject({ ok: false, reason: 'not_configured' });
        const away = moduleWith({ read: true }, { NUCLEO_URL: 'http://127.0.0.1:1', NUCLEO_TOKEN: TOKEN });
        expect(await away.image(SHA, { requestedBy: 1 })).toMatchObject({ ok: false, reason: 'unreachable' });
        expect(await full().request()).toMatchObject({ ok: false, reason: 'invalid_params' });
    });
});

describe('through the real module loader', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const express = require('express');
    const { loadModules } = require('../src/core/services/moduleLoader');

    test('each module gets its own rights from its manifest', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-training-'));
        const kept = {};
        global.keepTrainingApi = (id, coreApi) => { kept[id] = coreApi.nucleo.training; };
        for (const [id, flag] of [['trainfixa', { read: true, review: true }], ['trainfixb', undefined]]) {
            fs.mkdirSync(path.join(dir, id));
            fs.writeFileSync(path.join(dir, id, 'module.manifest.json'), JSON.stringify({ id, label: id, version: '1.0.0', mountPath: `/${id}`, backendEntry: 'backend.js', nucleoTraining: flag }));
            fs.writeFileSync(path.join(dir, id, 'backend.js'),
                `module.exports = (coreApi) => { global.keepTrainingApi('${id}', coreApi); return { router: require(${JSON.stringify(require.resolve('express'))}).Router(), moduleId: '${id}', label: '${id}' }; };`);
        }
        const quiet = ['log', 'warn', 'error'].map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
        try {
            loadModules(express(), { _nucleo: service(), authenticateToken: (req, res, next) => next(), apiBasePath: '/api' }, { dir });
        } finally {
            quiet.forEach((spy) => spy.mockRestore());
            delete global.keepTrainingApi;
            fs.rmSync(dir, { recursive: true, force: true });
        }
        const review = { method: 'POST', path: `/records/${ID}/validation`, body: { revision: 1, status: 'validated' }, requestedBy: 1 };
        expect((await kept.trainfixa.request(review)).ok).toBe(true);
        expect(await kept.trainfixb.request(review)).toMatchObject({ ok: false, reason: 'refused' });
        expect(seen).toHaveLength(1);
    });
});
