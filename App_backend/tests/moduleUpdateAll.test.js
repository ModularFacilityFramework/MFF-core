// "Update all": ordering (backup -> pull -> schema, dependencies first), npm only when package files changed, a failing
// module reported while the others carry on, and ONE build + ONE restart at the end only when something changed. Plus a
// real-git check of which modules have updates.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { orderByDependency, checkUpdates, runUpdateAll } = require('../src/core/services/moduleUpdateAll');
const { createFinalizeJob } = require('../src/core/services/moduleFinalizeJob');

describe('orderByDependency', () => {
    const req = { alpha: ['abc'], abc: ['slurm'], slurm: [], solo: [] };
    test('a module comes after the modules it requires', () => {
        const out = orderByDependency(['alpha', 'solo', 'abc', 'slurm'], (id) => req[id]);
        expect(out.indexOf('slurm')).toBeLessThan(out.indexOf('abc'));
        expect(out.indexOf('abc')).toBeLessThan(out.indexOf('alpha'));
        expect(new Set(out)).toEqual(new Set(['alpha', 'solo', 'abc', 'slurm']));
    });
    test('requirements outside the selection and cycles never block', () => {
        expect(orderByDependency(['a', 'b'], (id) => (id === 'a' ? ['b', 'zzz'] : ['a'])).sort()).toEqual(['a', 'b']);
    });
});

function harness(over = {}) {
    const calls = [];
    const rec = (n) => (id) => { calls.push(`${n}:${id}`); };
    const deps = {
        backup: async (id) => { calls.push(`backup:${id}`); return { backupFile: `${id}.sql.gz` }; },
        pull: async (id) => { calls.push(`pull:${id}`); return { before: 'aaaaaaa', after: 'bbbbbbb', depsChanged: false }; },
        installDeps: async (id) => { calls.push(`npm:${id}`); },
        schema: async (id) => { calls.push(`schema:${id}`); return { changed: false, message: 'Schema up to date.' }; },
        config: async (id) => { calls.push(`config:${id}`); return { changed: false, message: '' }; },
        ...over
    };
    const reports = {};
    const logs = [];
    return { calls, deps, reports, logs, report: (id, p) => { reports[id] = { ...(reports[id] || {}), ...p }; }, log: (t) => logs.push(t), rec };
}
const mods = (ids) => ids.map((id) => ({ id }));
const requiresOf = (id) => ({ alpha: ['slurm'], slurm: [] }[id] || []);

describe('runUpdateAll', () => {
    test('every backup comes first, then every pull, then every schema sync; dependencies first', async () => {
        const h = harness();
        const r = await runUpdateAll({ modules: mods(['alpha', 'slurm']), requiresOf, deps: h.deps, report: h.report, log: h.log });
        expect(h.calls).toEqual(['backup:slurm', 'backup:alpha', 'pull:slurm', 'pull:alpha', 'schema:slurm', 'config:slurm', 'schema:alpha', 'config:alpha']);
        expect(r).toEqual({ changed: true, failed: [] });
        expect(h.reports.slurm.status).toBe('done');
    });
    test('npm runs only for a module whose package files changed', async () => {
        const h = harness({ pull: async (id) => ({ before: 'a', after: 'b', depsChanged: id === 'alpha' }) });
        await runUpdateAll({ modules: mods(['alpha', 'slurm']), requiresOf, deps: h.deps, report: h.report, log: h.log });
        expect(h.calls.filter((c) => c.startsWith('npm:'))).toEqual(['npm:alpha']);
    });
    test('a pull conflict is reported and the others carry on (and are still built)', async () => {
        const h = harness({ pull: async (id) => { if (id === 'slurm') throw new Error('merge conflict'); return { before: 'a', after: 'b', depsChanged: false }; } });
        const r = await runUpdateAll({ modules: mods(['alpha', 'slurm']), requiresOf: () => [], deps: h.deps, report: h.report, log: h.log });
        expect(r).toEqual({ changed: true, failed: ['slurm'] });
        expect(h.reports.slurm).toMatchObject({ status: 'failed', step: 'pull' });
        expect(h.reports.slurm.message).toMatch(/merge conflict/);
        expect(h.calls).toContain('schema:alpha');
        expect(h.calls).not.toContain('schema:slurm');
    });
    test('a database that cannot be backed up is left completely untouched', async () => {
        const h = harness({ backup: async (id) => { if (id === 'slurm') throw new Error('disk full'); return {}; } });
        const r = await runUpdateAll({ modules: mods(['slurm']), requiresOf: () => [], deps: h.deps, report: h.report, log: h.log });
        expect(r).toEqual({ changed: false, failed: ['slurm'] });
        expect(h.calls).toEqual([]);
        expect(h.reports.slurm).toMatchObject({ status: 'failed', step: 'backup' });
    });
    test('a schema error fails that module but its pulled code still counts as changed', async () => {
        const h = harness({ schema: async () => { throw new Error('bad ddl'); } });
        const r = await runUpdateAll({ modules: mods(['solo']), requiresOf: () => [], deps: h.deps, report: h.report, log: h.log });
        expect(r).toEqual({ changed: true, failed: ['solo'] });
        expect(h.reports.solo).toMatchObject({ status: 'failed', step: 'schema' });
    });
    test('nothing moved: changed is false', async () => {
        const h = harness({ pull: async () => ({ before: 'a', after: 'a', depsChanged: false }) });
        expect((await runUpdateAll({ modules: mods(['solo']), requiresOf: () => [], deps: h.deps, report: h.report, log: h.log })).changed).toBe(false);
    });
});

describe('batch job: one build, one restart, state recorded', () => {
    const settle = async (job, until) => { for (let i = 0; i < 200 && !until(job.get()); i++) await new Promise((r) => setTimeout(r, 5)); };
    function make(over = {}) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-ua-'));
        const calls = [];
        const job = createFinalizeJob({
            stateFile: path.join(dir, 'job.json'), frontendDir: dir, nodeEnv: 'production',
            runBuild: async () => { calls.push('build'); return 0; }, verifyBuild: () => null, swap: () => calls.push('swap'),
            supervisor: () => ({ supervised: true, unit: 'x.service' }), exit: (c) => calls.push(`exit:${c}`), restartDelayMs: 0, ...over
        });
        return { job, calls, dir };
    }
    const start = (job, work) => job.startBatch({ action: 'update-all', modules: [{ id: 'a' }, { id: 'b' }], work });

    test('changed: exactly one build, one swap, one restart; per-module results kept', async () => {
        const { job, calls, dir } = make();
        const snap = start(job, async (api) => { api.report('a', { status: 'done' }); api.report('b', { status: 'failed', message: 'x' }); return { changed: true, failed: ['b'] }; });
        expect(snap.status).toBe('updating');
        expect(job.isBusy()).toBe(true);
        await settle(job, (s) => s.status === 'restarting');
        await new Promise((r) => setTimeout(r, 20));
        expect(calls).toEqual(['build', 'swap', 'exit:0']);
        const saved = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
        expect(saved.action).toBe('update-all');
        expect(saved.modules.map((m) => [m.id, m.status])).toEqual([['a', 'done'], ['b', 'failed']]);
        expect(saved.failedModules).toEqual(['b']);
    });
    test('nothing changed and nothing failed: done, no build, no restart', async () => {
        const { job, calls } = make();
        start(job, async () => ({ changed: false, failed: [] }));
        await settle(job, (s) => s.status === 'done');
        expect(job.get().status).toBe('done');
        expect(calls).toEqual([]);
    });
    test('nothing changed and a module failed: failed with the list, no build, no restart', async () => {
        const { job, calls } = make();
        start(job, async (api) => { api.report('a', { status: 'failed' }); return { changed: false, failed: ['a'] }; });
        await settle(job, (s) => s.status === 'failed');
        expect(job.get().error).toMatch(/a/);
        expect(calls).toEqual([]);
    });
    test('nothing else can start while it runs (same job file as every other module job)', async () => {
        const { job } = make();
        let release;
        start(job, () => new Promise((r) => { release = () => r({ changed: false, failed: [] }); }));
        expect(() => job.start({ action: 'update', moduleId: 'a' })).toThrow(/still/);
        expect(() => start(job, async () => ({ changed: false }))).toThrow(/still/);
        release();
        await settle(job, (s) => s.status === 'done');
    });
    test('the work throwing fails the job and releases it', async () => {
        const { job } = make();
        start(job, async () => { throw new Error('boom'); });
        await settle(job, (s) => s.status === 'failed');
        expect(job.get().error).toBe('boom');
        expect(job.isBusy()).toBe(false);
    });
    test('a backend that died mid-update is reported as failed on the next start', () => {
        const { job, dir } = make();
        fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ id: '1', action: 'update-all', status: 'updating', log: [], modules: [] }));
        expect(job.recoverAfterRestart().status).toBe('failed');
    });
});

describe('checkUpdates with real git repos', () => {
    const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
    test('lists only modules behind their upstream, with the version in the remote manifest', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-gitua-'));
        const mk = (id, version) => {
            const origin = path.join(root, `${id}.git`);
            execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
            const work = path.join(root, 'work', id);
            fs.mkdirSync(work, { recursive: true });
            execFileSync('git', ['init', '-q', '-b', 'main', work]);
            fs.writeFileSync(path.join(work, 'module.manifest.json'), JSON.stringify({ id, version }));
            git(work, 'add', '.'); git(work, 'commit', '-qm', 'one'); git(work, 'remote', 'add', 'origin', origin); git(work, 'push', '-qu', 'origin', 'main');
            const clone = path.join(root, 'core', id);
            execFileSync('git', ['clone', '-q', origin, clone]);
            return { work, clone };
        };
        const a = mk('alpha', '1.0.0'); mk('beta', '2.0.0');
        fs.writeFileSync(path.join(a.work, 'module.manifest.json'), JSON.stringify({ id: 'alpha', version: '1.1.0' }));
        git(a.work, 'commit', '-qam', 'two'); git(a.work, 'push', '-q');
        const nogit = path.join(root, 'core', 'nogit'); fs.mkdirSync(nogit, { recursive: true });
        const r = await checkUpdates({
            modules: [{ id: 'alpha', label: 'Alpha', version: '1.0.0' }, { id: 'beta', label: 'Beta', version: '2.0.0' }, { id: 'nogit', label: 'N', version: '0' }],
            moduleDirOf: (id) => path.join(root, 'core', id)
        });
        expect(r.updates).toEqual([{ id: 'alpha', label: 'Alpha', from: '1.0.0', to: '1.1.0', behind: 1 }]);
        expect(r.unchecked.map((u) => u.id)).toEqual(['nogit']);
    });
});

describe('routes are developer/administrator only, like every other module action', () => {
    test('Update all and its preview use the same auth + role guard as the single Update', () => {
        const { ensureTestEnv } = require('./testEnv');
        ensureTestEnv();
        const router = require('../src/core/setup/routes/modulesManagementRoutes');
        const find = (method, p) => router.stack.find((l) => l.route && l.route.path === p && l.route.methods[method]).route.stack.map((s) => s.handle);
        const single = find('post', '/:id/update');
        for (const [m, p] of [['post', '/update-all'], ['get', '/update-all/preview']]) {
            const h = find(m, p);
            expect(h[0]).toBe(single[0]);   // authenticateToken
            expect(h[1]).toBe(single[1]);   // checkRole(['developer','administrator'])
            expect(h.length).toBe(3);
        }
    });
});
