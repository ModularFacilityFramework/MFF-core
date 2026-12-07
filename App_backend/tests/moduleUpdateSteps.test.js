// A module's own update step (services/moduleUpdateSteps.js) run by the module job after the restart
// (services/moduleFinalizeJob.js): the job is not finished before the step, and keeps what failed. No database.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createUpdateSteps } = require('../src/core/services/moduleUpdateSteps');
const { createFinalizeJob } = require('../src/core/services/moduleFinalizeJob');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'steps-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const tick = () => new Promise((resolve) => setImmediate(resolve));
// the job as one process of the backend sees it
const backend = (updateSteps, { supervised = true, failures = [] } = {}) => createFinalizeJob({
    stateFile: path.join(dir, 'job.json'), frontendDir: dir, nodeEnv: 'development', updateSteps,
    supervisor: () => (supervised ? { supervised: true, unit: 'x.service' } : { supervised: false, reason: 'no systemd' }),
    exit: () => {}, restartDelayMs: 0, logFailure: (info) => failures.push(info)
});
const batch = async (job, modules, work) => {
    job.startBatch({
        action: 'update-all', modules,
        work: work || (async (api) => {
            modules.forEach((m) => api.report(m.id, { commits: { from: 'aaa', to: 'bbb' }, status: 'done' }));
            return { changed: true };
        })
    });
    for (let i = 0; i < 5; i += 1) await tick();
};

test('after the restart the step gets the commits, and the job is finishing until it answers', async () => {
    await batch(backend(createUpdateSteps()), [{ id: 'help', label: 'Help' }, { id: 'lab', label: 'Lab' }]);
    const steps = createUpdateSteps();
    let finish;
    const seen = [];
    steps.register('help', ({ from, to, log }) => { seen.push({ from, to }); log('writing'); return new Promise((resolve) => { finish = resolve; }); });
    const after = backend(steps);
    expect(after.recoverAfterRestart()).toMatchObject({ status: 'finishing', steps: [{ id: 'help', label: 'Help', status: 'pending' }] });
    expect(after.isBusy()).toBe(true);
    const running = after.runUpdateSteps();
    await tick();
    expect(after.get().steps[0].status).toBe('running');
    finish({ message: '12 pages written' });
    const done = await running;
    expect(seen).toEqual([{ from: 'aaa', to: 'bbb' }]);
    expect(done).toMatchObject({ status: 'done', failedSteps: [], steps: [{ id: 'help', status: 'done', message: '12 pages written', failed: [] }] });
    expect(done.log.join('\n')).toMatch(/help: writing/);
    expect(after.isBusy()).toBe(false);
});

test('what failed is kept, a step that throws is recorded, and the others still run', async () => {
    await batch(backend(createUpdateSteps()), [{ id: 'help' }, { id: 'lab' }, { id: 'desk' }]);
    const steps = createUpdateSteps();
    steps.register('help', async () => ({ message: '1 of 2 written', failed: [{ item: 'Lab benches', error: 'the wiki said no' }] }));
    steps.register('lab', async () => { throw new Error('boom'); });
    steps.register('desk', async () => undefined);
    const failures = [];
    const after = backend(steps, { failures });
    after.recoverAfterRestart();
    const done = await after.runUpdateSteps();
    expect(done.status).toBe('done');
    expect(done.failedSteps).toEqual(['help', 'lab']);
    expect(done.steps[0]).toMatchObject({ status: 'failed', failedCount: 1, failed: [{ item: 'Lab benches', error: 'the wiki said no' }] });
    expect(done.steps[1]).toMatchObject({ status: 'failed', message: 'boom' });
    expect(done.steps[2].status).toBe('done');
    expect(done.failedModules).toEqual([]);   // the modules themselves are updated: nothing to rebuild
    expect(failures).toHaveLength(2);
});

test('a module that failed its update has no step; with no step the job is simply done', async () => {
    await batch(backend(createUpdateSteps()), [{ id: 'help' }, { id: 'lab' }], async (api) => {
        api.report('help', { status: 'failed', step: 'pull' });
        api.report('lab', { status: 'done' });
        return { changed: true };
    });
    const steps = createUpdateSteps();
    steps.register('help', async () => ({}));
    expect(backend(steps).recoverAfterRestart()).toMatchObject({ status: 'done' });
});

test('a restart done by hand runs the step too, even after another job started before it', async () => {
    const first = backend(createUpdateSteps(), { supervised: false });
    first.start({ action: 'install', moduleId: 'help', commits: { to: 'bbb' } });
    for (let i = 0; i < 5; i += 1) await tick();
    first.start({ action: 'update', moduleId: 'lab', commits: { from: 'c', to: 'd' } });
    for (let i = 0; i < 5; i += 1) await tick();
    expect(first.get().status).toBe('needs_manual_restart');
    const steps = createUpdateSteps();
    steps.register('help', async ({ from, to }) => ({ message: `${from} ${to}` }));
    const after = backend(steps, { supervised: false });
    expect(after.recoverAfterRestart().status).toBe('finishing');
    expect((await after.runUpdateSteps()).steps).toEqual([expect.objectContaining({ id: 'help', message: 'null bbb' })]);
    // the next start of the backend runs nothing again
    const later = backend(steps);
    expect(later.recoverAfterRestart().status).toBe('done');
});

test('a removal runs no step, and a step cut off by a restart is not run again', async () => {
    const steps = createUpdateSteps();
    steps.register('help', async () => ({}));
    const job = backend(steps);
    job.start({ action: 'remove', moduleId: 'help' });
    for (let i = 0; i < 5; i += 1) await tick();
    expect(backend(steps).recoverAfterRestart().status).toBe('done');
    await batch(backend(steps), [{ id: 'help' }]);
    expect(backend(steps).recoverAfterRestart().status).toBe('finishing');
    const cut = backend(steps).recoverAfterRestart();
    expect(cut).toMatchObject({ status: 'done', failedSteps: ['help'], steps: [{ status: 'failed', message: 'The backend stopped while this was running.' }] });
});

test('a step that never answers is given up on, and only functions are registered', async () => {
    const steps = createUpdateSteps({ timeoutMs: 20 });
    expect(() => steps.register('help', 'x')).toThrow(/function/);
    steps.register('help', () => new Promise(() => {}));
    await expect(steps.run('help')).rejects.toThrow(/did not finish/);
    steps.unregisterModule('help');
    expect(steps.has('help')).toBe(false);
});
