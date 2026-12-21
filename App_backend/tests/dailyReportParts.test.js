// Each module's part of the daily report (services/dailyReportParts.js): what is taken from an answer, the time limit,
// and that a module which fails or says nothing never stops the report.
const { createDailyReportParts, normalizePart } = require('../src/core/services/dailyReportParts');

const quiet = { warn: () => {} };
const when = { day: '2030-03-04', from: new Date(2030, 2, 4), to: new Date(2030, 2, 5) };

test('a module is asked about the day and its answer is taken', async () => {
    const parts = createDailyReportParts({ logger: quiet });
    let asked;
    parts.register('jobs', (day) => {
        asked = day;
        return {
            light: 'problem', sentence: '  3 jobs\n failed. ', needs: [{ text: 'Look at them', link: { label: 'Open', path: '/jobs?part=failed' } }, { text: '' }],
            figures: [{ label: 'Failed', value: 3 }],
            graph: { type: 'bars', title: 'Jobs per day', labels: ['2030-03-03', '2030-03-04'], series: [{ name: 'done', values: [4, 5] }, { name: 'failed', values: [0, 3], bad: true }] },
            links: [{ label: 'Jobs', path: '/jobs' }], extra: 'not kept'
        };
    }, { area: 'computing' });
    expect(parts.registered()).toEqual([{ moduleId: 'jobs', area: 'computing' }]);
    const answer = await parts.collect('jobs', when);
    expect(asked).toEqual({ day: '2030-03-04', from: when.from, to: when.to, jobStates: null });
    expect(answer).toEqual({
        state: 'answered',
        part: {
            light: 'problem', sentence: '3 jobs failed.', needs: [{ text: 'Look at them', link: { label: 'Open', path: '/jobs?part=failed' } }],
            figures: [{ label: 'Failed', value: '3' }],
            graph: { type: 'bars', title: 'Jobs per day', labels: ['03/03', '04/03'], series: [{ name: 'done', values: [4, 5], bad: false }, { name: 'failed', values: [0, 3], bad: true }] },
            links: [{ label: 'Jobs', path: '/jobs' }]
        }
    });
});

test('only pages of MFF are linked, and a graph that does not add up is left out', () => {
    const bad = ['https://elsewhere.example/x', '//elsewhere.example', '/\\elsewhere.example', 'jobs', '/a b', '/a\nb'];
    for (const path of bad) {
        const { part, dropped } = normalizePart({ light: 'ok', sentence: 'Fine.', links: [{ label: 'Open', path }], needs: [{ text: 'x', link: { label: 'Open', path } }] });
        expect([path, part.links, part.needs[0].link]).toEqual([path, [], null]);
        expect(dropped.length).toBeGreaterThan(0);
    }
    const graphs = [
        { type: 'bars', labels: ['a', 'b'], series: [{ name: 's', values: [1] }] },
        { type: 'line', labels: ['a'], values: [1] },
        { type: 'meters', rows: [{ name: 'disc', percent: 'full' }] },
        { type: 'nights', labels: ['a'], lights: ['red'] },
        { type: 'pie' }
    ];
    for (const graph of graphs) expect(normalizePart({ light: 'ok', sentence: 'Fine.', graph }).part.graph).toBeNull();
    expect(normalizePart({ light: 'ok', sentence: 'Fine.', graph: { type: 'meters', title: 'Discs', rows: [{ name: 'a', percent: 120.4, light: 'watch' }] } }).part.graph.rows)
        .toEqual([{ name: 'a', percent: 100, light: 'watch' }]);
    expect(normalizePart({ light: 'ok', sentence: 'Fine.', graph: { type: 'line', labels: ['a', 'b'], values: [1, 2], goal: 9 } }).part.graph.goal).toBe(9);
    expect(normalizePart({ light: 'ok', sentence: 'Fine.', graph: { type: 'nights', labels: ['2030-03-04'], lights: ['ok'] } }).part.graph.labels).toEqual(['04/03']);
});

test('nothing to say, a failure, a wrong answer and no answer in time are told apart, and none throws', async () => {
    const parts = createDailyReportParts({ timeoutMs: 20, logger: quiet });
    parts.register('quiet', () => null);
    parts.register('broken', () => { throw new Error('database down'); });
    parts.register('wrong', async () => ({ light: 'red', sentence: 'x' }));
    parts.register('slow', () => new Promise(() => {}));
    expect(await parts.collect('quiet', when)).toEqual({ state: 'nothing' });
    expect(await parts.collect('never-registered', when)).toEqual({ state: 'nothing' });
    expect(await parts.collect('broken', when)).toEqual({ state: 'failed', reason: 'database down' });
    expect((await parts.collect('wrong', when)).state).toBe('failed');
    expect((await parts.collect('slow', when)).reason).toMatch(/no answer within/);
    parts.unregisterModule('broken');
    expect(await parts.collect('broken', when)).toEqual({ state: 'nothing' });
});

test('every module can report, Desk too, and an unknown area is "other"', () => {
    const parts = createDailyReportParts({ logger: quiet });
    expect(parts.register('desk', () => null)).toBe(true);
    expect(parts.register('chem', () => null, { area: 'nowhere' })).toBe(true);
    expect(parts.registered()).toEqual([{ moduleId: 'desk', area: 'other' }, { moduleId: 'chem', area: 'other' }]);
    expect(() => parts.register('chem', 'not a function')).toThrow();
});

test('job states come from SLURM only, reach every part, and carry nothing but the job\'s state', async () => {
    const parts = createDailyReportParts({ logger: quiet, jobStatesTimeoutMs: 20 });
    let given;
    parts.register('fold', ({ jobStates }) => { given = jobStates; return null; });
    expect(parts.registerJobStates('fold', async () => [])).toBe(false);
    await parts.collect('fold', when);
    expect(given).toBeNull();

    const asked = [];
    let slow = false;
    expect(parts.registerJobStates('slurm', async (ids) => {
        asked.push(ids);
        if (slow) await new Promise(() => {});
        return [{ jobId: 7, state: 'FAILED', endedAt: 1900000000, reason: 'OutOfMemory', userName: 'someone', workDir: '/x' }, { jobId: 8, state: 'PENDING', requeued: true }];
    })).toBe(true);
    await parts.collect('fold', when);
    expect(await given([7, 8, 7])).toEqual([
        { jobId: 7, state: 'FAILED', startedAt: null, endedAt: 1900000000, reason: 'OutOfMemory', requeued: false },
        { jobId: 8, state: 'PENDING', startedAt: null, endedAt: null, reason: null, requeued: true }
    ]);
    expect(asked).toEqual([[7, 8]]);
    expect(await given([])).toEqual([]);
    await expect(given(['7; rm'])).rejects.toThrow('job numbers');
    await expect(given(Array.from({ length: 1001 }, (_v, i) => i + 1))).rejects.toThrow('job numbers');
    slow = true;
    await expect(given([7])).rejects.toThrow('in time');
    parts.unregisterModule('slurm');
    await expect(given([7])).rejects.toThrow('SLURM is not there');
});
