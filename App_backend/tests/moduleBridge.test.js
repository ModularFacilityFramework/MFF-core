// coreApi.callModule through core's REAL app (its own JSON parser and error handlers): a POST with a JSON body arrives
// as sent; data that would be dropped is refused with a clear reason; a body the parser refuses is 400 / 413, not 500,
// and is never logged. No database is used.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const request = require('supertest');
const app = require('../src/core/index');
const config = require('../src/core/config/app');
const registry = require('../src/core/services/moduleRegistry');
const { callModule } = require('../src/core/services/moduleBridge');
const { logger } = require('../src/core/services/logger');

const base = config.apiBasePath;
const received = [];
app.all(`${base}/zzbridge/jobs`, (req, res) => {
    received.push({ body: req.body, type: req.headers['content-type'], query: { ...req.query } });
    res.json({ got: req.body === undefined ? null : req.body });
});

let server;
let realPort;
const job = { workDir: '/home/someone/work', jobName: 'doppio-12' };
const call = (options, method = 'POST') => callModule('Bearer t', 'zzbridge', method, '/jobs', options);

beforeAll((done) => {
    registry.registerModule({ id: 'zzbridge', label: 'Bridge test', version: '1', mountPath: '/zzbridge' });
    realPort = config.port;
    server = app.listen(0, '127.0.0.1', () => { config.port = server.address().port; done(); });
});
afterAll((done) => { config.port = realPort; server.close(done); });
beforeEach(() => { received.length = 0; });
afterEach(() => jest.restoreAllMocks());

describe('a POST with a JSON body through callModule', () => {
    test('arrives as sent', async () => {
        const result = await call({ body: job });
        expect(result).toMatchObject({ ok: true, status: 200, data: { got: job }, error: null });
        expect(received).toEqual([{ body: job, type: 'application/json', query: {} }]);
    });

    test('as moduleLoader hands it to a module (caller added), with params; lists and PUT / PATCH too', async () => {
        await call({ body: [1, { a: null }], params: { page: 2 }, caller: 'doppio' });
        await call({ body: job, caller: 'doppio' }, 'put');
        await call({ body: job, headers: { 'x-extra': '1' } }, 'PATCH');   // an unknown option beside a body is ignored
        expect(received.map((r) => r.body)).toEqual([[1, { a: null }], job, job]);
        expect(received[0].query).toEqual({ page: '2' });
    });

    test.each([
        ['the data passed AS the options (the production fault)', { ...job }, 'workDir, jobName'],
        ['the same, with the caller core adds', { ...job, caller: 'doppio' }, 'workDir, jobName'],
        ['{ data } as other libraries take it', { data: job }, 'data'],
        ['data beside params, no body', { params: { a: 1 }, payload: job }, 'payload']
    ])('%s: refused before anything is sent, saying how to pass it', async (_name, options, names) => {
        const result = await call(options);
        expect(result).toMatchObject({ ok: false, status: 0, data: null });
        expect(result.error).toContain(`got ${names}.`);
        expect(result.error).toContain('{ body: { ... } }');
        expect(result.error).not.toContain(job.workDir);   // names only, never values
        expect(received).toEqual([]);
    });

    test('calls that send no body on purpose still work', async () => {
        for (const [options, method] of [[undefined, 'POST'], [null, 'POST'], [{}, 'POST'], [{ caller: 'doppio' }, 'POST'], [{ timeoutMs: 5000 }, 'PUT'], [{ params: { a: 1 } }, 'GET'], [{ extra: 1 }, 'GET'], [{ extra: 1 }, 'DELETE']]) {
            expect(await call(options, method)).toMatchObject({ ok: true, status: 200 });
        }
        expect(received).toHaveLength(8);
    });
});

describe('a body the JSON parser refuses', () => {
    test('turned into JSON twice: 400 with the reason, not 500; the log names the route and the calling module', async () => {
        const warn = jest.spyOn(logger, 'warn');
        const error = jest.spyOn(logger, 'error');
        const result = await call({ body: JSON.stringify(job), caller: 'doppio' });
        expect(result).toMatchObject({ ok: false, status: 400, data: { success: false, code: 'entity.parse.failed' } });
        expect(result.error).toMatch(/not valid JSON/);
        expect(received).toEqual([]);
        expect(error).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatchObject({ method: 'POST', route: `${base}/zzbridge/jobs`, status: 400, reason: 'entity.parse.failed', callingModule: 'doppio' });
        expect(warn.mock.calls[0][1]).toContain("called by module 'doppio'");
        expect(JSON.stringify(warn.mock.calls)).not.toContain(job.workDir);
    });

    test('over 1 MB: 413 with the limit', async () => {
        const result = await call({ body: { s: 'x'.repeat(2 * 1048576) }, caller: 'doppio' });
        expect(result).toMatchObject({ ok: false, status: 413, error: 'The request body is too large (the limit is 1 MB).' });
        expect(received).toEqual([]);
    });

    test('a badly formed sign-in request: nothing of the body is logged or sent back, and a token in the address is hidden', async () => {
        const spies = ['warn', 'error', 'info', 'debug'].map((level) => jest.spyOn(logger, level));
        const response = await request(app).post(`${base}/auth/login?token=SECRETQUERY`)
            .set('Content-Type', 'application/json').set('x-mff-calling-module', 'not a module idé')
            .send('{"username":"someone","password":"Hunter2-secret",}');
        expect(response.status).toBe(400);
        const everything = JSON.stringify([response.body, ...spies.map((s) => s.mock.calls)]);
        expect(everything).not.toContain('Hunter2');
        expect(everything).not.toContain('SECRETQUERY');
        expect(spies[0].mock.calls[0][0].callingModule).toBeUndefined();
    });

    test('an unsupported character set: 415', async () => {
        const response = await request(app).post(`${base}/zzbridge/jobs`).set('Content-Type', 'application/json; charset=klingon').send('{}');
        expect(response.status).toBe(415);
    });

    test('every other error goes on to the final handler unchanged', () => {
        const handler = require('../src/core/middleware/bodyErrors').createBodyErrorHandler({ logger, redactUrl: (u) => u });
        const others = [new Error('boom'), Object.assign(new Error('x'), { status: 400 }), Object.assign(new Error('x'), { type: 'entity.parse.failed', status: 500 }),
            Object.assign(new Error('x'), { type: 'stream.not.readable', status: 500 })];
        for (const err of others) {
            const next = jest.fn();
            handler(err, {}, { headersSent: false }, next);
            expect(next).toHaveBeenCalledWith(err);
        }
    });
});
