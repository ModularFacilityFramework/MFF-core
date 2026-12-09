// The screen timing log: what the browser measures of an action on a program's screen is written, one JSON line per
// action, to App_backend/logs/screen-stats-DDMMYYYY.jsonl, without tokens, paths or data. core's own time and the time
// spent on Nucleo are told to the browser in Server-Timing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createScreenStatsService, fileName } = require('../src/core/services/screenStatsService');
const { createScreensRouter } = require('../src/core/routes/screensRoutes');

const user = { id: 7, username: 'jsmith', roles: ['facility_user'] };
let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-screen-stats-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const listed = async (u, module, app, screen) => {
    if (module === 'crystaleye' && app === 'crystaleye' && ['main', 'setup'].includes(screen)) return {};
    throw new Error('not listed');
};
const make = (overrides = {}) => createScreenStatsService({ authorize: listed, dir, now: () => new Date(2026, 11, 9, 14, 59, 3), logger: { warn() {} }, ...overrides });
const readLines = () => {
    const file = path.join(dir, 'screen-stats-09122026.jsonl');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

const entry = (extra = {}) => ({
    module: 'crystaleye', app: 'crystaleye', screen: 'main', action: 'well.open', event: 'clicked', totalMs: 812.34,
    steps: [{ kind: 'step', name: 'well.open', sentMs: 4.2, replyMs: 210.5, ok: true, bytes: 1800, coreMs: 190.1, nucleoMs: 170.9 },
        { kind: 'read', name: 'well.image', sentMs: 215, replyMs: 260, ok: true, bytes: 900, coreMs: 30, nucleoMs: 20, screenMs: 5 }],
    images: [{ drawnMs: 790.5, ok: true, bytes: 204800, cached: false, coreMs: 410, nucleoMs: 380 }],
    ...extra
});

test('the file is named screen-stats-DDMMYYYY.jsonl, day first', () => {
    expect(fileName(new Date(2026, 11, 9))).toBe('screen-stats-09122026.jsonl');
    expect(fileName(new Date(2025, 0, 31))).toBe('screen-stats-31012025.jsonl');
});

describe('recording', () => {
    test('one JSON line per action with the user, the screen, the action and every number', async () => {
        const stats = make();
        expect(await stats.record(user, { entries: [entry(), entry({ action: 'well.next' })] })).toEqual({ accepted: 2 });
        const lines = readLines();
        expect(lines).toHaveLength(2);
        expect(lines[0]).toMatchObject({ user: 'jsmith', userId: 7, module: 'crystaleye', app: 'crystaleye', screen: 'main', action: 'well.open', event: 'clicked', totalMs: 812.3 });
        expect(lines[0].at).toMatch(/^2026-12-09T/);
        expect(lines[0].steps[0]).toEqual({ kind: 'step', name: 'well.open', sentMs: 4.2, replyMs: 210.5, ok: true, bytes: 1800, coreMs: 190.1, nucleoMs: 170.9 });
        expect(lines[0].steps[1]).toMatchObject({ kind: 'read', screenMs: 5 });
        expect(lines[0].images[0]).toEqual({ drawnMs: 790.5, ok: true, bytes: 204800, cached: false, coreMs: 410, nucleoMs: 380 });
        expect(lines[1].action).toBe('well.next');
    });

    test('a second batch is appended to the same day\'s file', async () => {
        const stats = make();
        await stats.record(user, { entries: [entry()] });
        await stats.record(user, { entries: [entry()] });
        expect(readLines()).toHaveLength(2);
    });

    test('no token, address, path or answer is ever written, whatever the browser sends', async () => {
        const stats = make();
        await stats.record(user, {
            token: 'SECRET-TOKEN', entries: [entry({
                token: 'SECRET-TOKEN', url: 'http://nucleo/api?token=SECRET-TOKEN', path: '/data/secret/file.jpg', answer: { result: 'PRIVATE' },
                steps: [{ kind: 'step', name: 'well.open?token=SECRET-TOKEN', sentMs: 1, replyMs: 2, args: { path: '/data/x' }, url: 'http://x/?token=SECRET-TOKEN', result: 'PRIVATE' }],
                images: [{ drawnMs: 5, src: 'http://x/file?token=SECRET-TOKEN', token: 'SECRET-TOKEN' }]
            })]
        });
        const text = fs.readFileSync(path.join(dir, 'screen-stats-09122026.jsonl'), 'utf8');
        for (const secret of ['SECRET-TOKEN', 'http://', '/data/', 'PRIVATE', 'token=']) expect(text).not.toContain(secret);
        expect(Object.keys(readLines()[0].steps[0]).sort()).toEqual(['kind', 'name', 'ok', 'replyMs', 'sentMs']);
        expect(readLines()[0].steps[0].name).toBe('');           // not a name: left out, not cleaned up
    });

    test('a screen the module does not list, or this user may not use, is not recorded', async () => {
        const stats = make();
        expect(await stats.record(user, { entries: [entry({ screen: 'secret' }), entry({ app: 'other' }), entry({ module: 'x' })] })).toEqual({ accepted: 0 });
        expect(readLines()).toEqual([]);
    });

    test('bad numbers and bad shapes are dropped, an entry with nothing measured is not written', async () => {
        const stats = make();
        const out = await stats.record(user, {
            entries: [
                entry({ steps: [{ kind: 'step', name: 'a', sentMs: -5, replyMs: 'x', bytes: Infinity }], images: [] }),
                entry({ steps: [], images: [] }), null, 'x', 5,
                entry({ totalMs: 1e12 })
            ]
        });
        expect(out.accepted).toBe(2);
        const lines = readLines();
        expect(lines[0].steps[0]).toEqual({ kind: 'step', name: 'a', ok: true });
        expect(lines[1].totalMs).toBe(3600000);
    });

    test('a name is a plain name or it is left out', async () => {
        const stats = make();
        await stats.record(user, { entries: [entry({ action: 'a\nb"{}<script>', event: 'x'.repeat(200) }), entry({ action: 'plate.wells_2', event: 'double_clicked' })] });
        const [bad, good] = readLines();
        expect([bad.action, bad.event]).toEqual(['', '']);
        expect([good.action, good.event]).toEqual(['plate.wells_2', 'double_clicked']);
    });

    test('at most 300 entries a minute per user, and 50 per batch', async () => {
        let t = new Date(2026, 11, 9, 14, 0, 0).getTime();
        const stats = make({ now: () => new Date(t) });
        const batch = { entries: Array.from({ length: 80 }, () => entry()) };
        let accepted = 0;
        for (let i = 0; i < 8; i += 1) accepted += (await stats.record(user, batch)).accepted;
        expect(accepted).toBe(300);                       // 6 batches of 50, then nothing
        t += 61000;
        expect((await stats.record(user, { entries: [entry()] })).accepted).toBe(1);
        expect((await stats.record({ ...user, id: 8 }, { entries: [entry()] })).accepted).toBe(1);   // another user has their own allowance
    });

    test('a log that cannot be written never breaks the answer', async () => {
        const stats = make({ dir: path.join(dir, 'file-not-a-folder', 'x') });
        fs.writeFileSync(path.join(dir, 'file-not-a-folder'), 'x');
        expect(await stats.record(user, { entries: [entry()] })).toEqual({ accepted: 0 });
    });

    test('a body without entries records nothing', async () => {
        const stats = make();
        for (const body of [undefined, null, {}, { entries: 'x' }]) expect(await stats.record(user, body)).toEqual({ accepted: 0 });
    });
});

describe('the routes', () => {
    const serviceStub = (timing) => ({
        quick: async (u, m, a, screen, name, args, project, top, t) => { Object.assign(t, timing); return { ok: true, result: { name } }; },
        file: async (u, m, a, screen, root, p, max, top, t) => { Object.assign(t, timing); return { type: 'image/jpeg', bytes: Buffer.from('JPEG') }; }
    });
    const appFor = (service, stats) => {
        const app = express();
        const authenticate = (req, res, next) => { req.user = user; next(); };
        app.use('/api/screens', createScreensRouter({ service, authenticate, authenticateFromQuery: authenticate, stats, logger: { warn() {} } }));
        return app;
    };

    test('quick and file answer with Server-Timing: core, and the part spent on Nucleo and on fetching the screen', async () => {
        const app = appFor(serviceStub({ nucleoMs: 170.25, screenMs: 12 }), make());
        const quick = await request(app).post('/api/screens/crystaleye/crystaleye/quick').send({ screen: 'main', name: 'well.open', args: {} });
        expect(quick.status).toBe(200);
        expect(quick.headers['server-timing']).toMatch(/^core;dur=\d+(\.\d+)?, nucleo;dur=170\.3, screen;dur=12\.0$/);
        const file = await request(app).get('/api/screens/crystaleye/crystaleye/file?screen=main&root=r&path=a.jpg');
        expect(file.headers['server-timing']).toMatch(/^core;dur=\d/);
        expect(file.headers['server-timing']).toContain('nucleo;dur=170.3');
    });

    test('POST stats writes the lines and answers ok; a bad body is still ok', async () => {
        const app = appFor(serviceStub({}), make());
        const done = await request(app).post('/api/screens/stats').send({ entries: [entry()] });
        expect(done.body).toEqual({ ok: true, accepted: 1 });
        expect(readLines()).toHaveLength(1);
        const bad = await request(app).post('/api/screens/stats').send({ entries: 'nope' });
        expect(bad.status).toBe(200);
        expect(bad.body).toEqual({ ok: true, accepted: 0 });
    });

    test('a stats service that throws still answers ok', async () => {
        const app = appFor(serviceStub({}), { record: async () => { throw new Error('boom'); } });
        const res = await request(app).post('/api/screens/stats').send({ entries: [entry()] });
        expect(res.body).toEqual({ ok: true, accepted: 0 });
    });
});
