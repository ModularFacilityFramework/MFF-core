const fs = require('fs');
const os = require('os');
const path = require('path');
const { createFinalizeJob, parseUnitFromCgroup, detectSupervisor, swapBuild, sourceNewerThanBuild, checkBuild } = require('../src/core/services/moduleFinalizeJob');

function tmp() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'mff-finalize-'));
}
const settle = () => new Promise((r) => setImmediate(r));

function makeJob(overrides = {}) {
    const dir = tmp();
    const calls = [];
    const deps = {
        stateFile: path.join(dir, 'job.json'),
        frontendDir: dir,
        nodeEnv: 'production',
        manualRestartCommand: 'sudo systemctl restart X',
        runBuild: async () => { calls.push('build'); return 0; },
        verifyBuild: () => null,
        swap: () => { calls.push('swap'); },
        supervisor: () => ({ supervised: true, unit: 'x.service' }),
        exit: (c) => calls.push(`exit:${c}`),
        restartDelayMs: 0,
        ...overrides
    };
    return { job: createFinalizeJob(deps), calls, dir, deps };
}

describe('parseUnitFromCgroup', () => {
    test('cgroup v2 and v1 system services', () => {
        expect(parseUnitFromCgroup('0::/system.slice/mff-core-backend.service\n')).toBe('mff-core-backend.service');
        expect(parseUnitFromCgroup('1:name=systemd:/system.slice/a-b.service/sub\n')).toBe('a-b.service');
    });
    test('never matches a user session or a plain terminal', () => {
        expect(parseUnitFromCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.scope')).toBeNull();
        expect(parseUnitFromCgroup('0::/user.slice/user-1000.slice/session-3.scope')).toBeNull();
        expect(parseUnitFromCgroup('')).toBeNull();
    });
});

describe('detectSupervisor', () => {
    const cg = () => '0::/system.slice/mff-core-backend.service\n';
    test('supervised only with Restart=always', () => {
        expect(detectSupervisor({ readFile: cg, run: () => ({ status: 0, stdout: 'always\n' }) }))
            .toEqual({ supervised: true, unit: 'mff-core-backend.service' });
        expect(detectSupervisor({ readFile: cg, run: () => ({ status: 0, stdout: 'on-failure\n' }) }).supervised).toBe(false);
        expect(detectSupervisor({ readFile: cg, run: () => ({ status: 1, stdout: '' }) }).supervised).toBe(false);
    });
    test('not supervised outside a system service or when /proc is unreadable', () => {
        expect(detectSupervisor({ readFile: () => '0::/user.slice/x.scope', run: () => { throw new Error('no'); } }).supervised).toBe(false);
        expect(detectSupervisor({ readFile: () => { throw new Error('nope'); } }).supervised).toBe(false);
    });
});

describe('swapBuild', () => {
    test('replaces build with build.next and removes the old one', () => {
        const dir = tmp();
        fs.mkdirSync(path.join(dir, 'build')); fs.writeFileSync(path.join(dir, 'build', 'index.html'), 'old');
        fs.mkdirSync(path.join(dir, 'build.next')); fs.writeFileSync(path.join(dir, 'build.next', 'index.html'), 'new');
        swapBuild(dir);
        expect(fs.readFileSync(path.join(dir, 'build', 'index.html'), 'utf8')).toBe('new');
        expect(fs.existsSync(path.join(dir, 'build.next'))).toBe(false);
        expect(fs.existsSync(path.join(dir, 'build.prev'))).toBe(false);
    });
    test('works when there is no existing build yet', () => {
        const dir = tmp();
        fs.mkdirSync(path.join(dir, 'build.next')); fs.writeFileSync(path.join(dir, 'build.next', 'index.html'), 'new');
        swapBuild(dir);
        expect(fs.readFileSync(path.join(dir, 'build', 'index.html'), 'utf8')).toBe('new');
    });
    test('refuses an incomplete new build and leaves the current one untouched', () => {
        const dir = tmp();
        fs.mkdirSync(path.join(dir, 'build')); fs.writeFileSync(path.join(dir, 'build', 'index.html'), 'old');
        fs.mkdirSync(path.join(dir, 'build.next'));
        expect(() => swapBuild(dir)).toThrow(/no index.html/);
        expect(fs.readFileSync(path.join(dir, 'build', 'index.html'), 'utf8')).toBe('old');
    });
    test('restores the old build if the final rename fails', () => {
        const dir = tmp();
        fs.mkdirSync(path.join(dir, 'build')); fs.writeFileSync(path.join(dir, 'build', 'index.html'), 'old');
        fs.mkdirSync(path.join(dir, 'build.next')); fs.writeFileSync(path.join(dir, 'build.next', 'index.html'), 'new');
        const failing = { ...fs, renameSync: (a, b) => { if (b.endsWith(`${path.sep}build`) && a.endsWith('build.next')) throw new Error('boom'); return fs.renameSync(a, b); } };
        expect(() => swapBuild(dir, failing)).toThrow('boom');
        expect(fs.readFileSync(path.join(dir, 'build', 'index.html'), 'utf8')).toBe('old');
    });
});

describe('finalize job', () => {
    test('production, supervised: build -> swap -> restart, in that order', async () => {
        const { job, calls } = makeJob();
        job.start({ action: 'install', moduleId: 'm' });
        await settle(); await settle();
        await new Promise((r) => setTimeout(r, 10));
        expect(calls).toEqual(['build', 'swap', 'exit:0']);
        expect(job.get().status).toBe('restarting');
    });

    test('a failed build changes nothing: no swap, no restart, status failed', async () => {
        const { job, calls } = makeJob({ runBuild: async () => 1 });
        job.start({ action: 'update', moduleId: 'm' });
        await settle(); await settle();
        expect(calls).toEqual([]);
        const s = job.get();
        expect(s.status).toBe('failed');
        expect(s.error).toMatch(/nothing was changed/);
        expect(job.isBusy()).toBe(false);
    });

    test('a failing swap fails the job without restarting', async () => {
        const { job, calls } = makeJob({ swap: () => { throw new Error('swap broke'); } });
        job.start({ action: 'install', moduleId: 'm' });
        await settle(); await settle();
        expect(job.get().status).toBe('failed');
        expect(job.get().error).toBe('swap broke');
        expect(calls).not.toContain('exit:0');
    });

    test('unsupervised: finishes as needs_manual_restart with the command, never exits', async () => {
        const { job, calls } = makeJob({ supervisor: () => ({ supervised: false, reason: 'no systemd' }) });
        job.start({ action: 'remove', moduleId: 'm' });
        await settle(); await settle();
        const s = job.get();
        expect(s.status).toBe('needs_manual_restart');
        expect(s.command).toBe('sudo systemctl restart X');
        expect(calls).toEqual(['build', 'swap']);
    });

    test('non-production skips the build and swap but still restarts', async () => {
        const { job, calls } = makeJob({ nodeEnv: 'development' });
        job.start({ action: 'install', moduleId: 'm' });
        await settle(); await settle();
        await new Promise((r) => setTimeout(r, 10));
        expect(calls).toEqual(['exit:0']);
    });

    test('only one job at a time', async () => {
        let release;
        const { job } = makeJob({ runBuild: () => new Promise((r) => { release = () => r(0); }) });
        job.start({ action: 'install', moduleId: 'a' });
        expect(job.isBusy()).toBe(true);
        expect(() => job.start({ action: 'install', moduleId: 'b' })).toThrow(/Another module operation/);
        release();
        await settle(); await settle();
    });

    test('state survives a restart: restarting -> done; an interrupted build -> failed', async () => {
        const first = makeJob();
        first.job.start({ action: 'install', moduleId: 'm' });
        await settle(); await settle();
        await new Promise((r) => setTimeout(r, 10));
        const after = createFinalizeJob({ ...first.deps, exit: () => {} });
        expect(after.recoverAfterRestart().status).toBe('done');

        const dir = tmp();
        const stateFile = path.join(dir, 'job.json');
        fs.writeFileSync(stateFile, JSON.stringify({ id: '1', status: 'building', log: [] }));
        const crashed = createFinalizeJob({ stateFile, frontendDir: dir, exit: () => {} });
        const r = crashed.recoverAfterRestart();
        expect(r.status).toBe('failed');
        expect(r.error).toMatch(/stopped while/);
    });

    test('get() returns null when nothing ever ran', () => {
        const dir = tmp();
        expect(createFinalizeJob({ stateFile: path.join(dir, 'none.json'), frontendDir: dir }).get()).toBeNull();
    });
});

describe('sourceNewerThanBuild', () => {
    function layout() {
        const root = tmp();
        const frontendDir = path.join(root, 'App_frontend');
        const moduleDir = path.join(frontendDir, 'src', 'core', 'm');
        fs.mkdirSync(path.join(frontendDir, 'build'), { recursive: true });
        fs.mkdirSync(path.join(moduleDir, 'sub'), { recursive: true });
        const index = path.join(frontendDir, 'build', 'index.html');
        fs.writeFileSync(index, 'x');
        const file = path.join(moduleDir, 'sub', 'Comp.js');
        fs.writeFileSync(file, 'x');
        const at = (p, secondsAgo) => {
            const t = new Date(Date.now() - secondsAgo * 1000);
            fs.utimesSync(p, t, t);
        };
        return { frontendDir, moduleDir, index, file, at };
    }

    test('module file written after the build: needs a rebuild', () => {
        const l = layout();
        l.at(l.index, 600);
        l.at(l.file, 300);
        expect(sourceNewerThanBuild(l.moduleDir, l.frontendDir)).toBe(true);
    });

    test('build is newer than every module file: nothing to rebuild', () => {
        const l = layout();
        l.at(l.file, 600);
        l.at(l.index, 300);
        expect(sourceNewerThanBuild(l.moduleDir, l.frontendDir)).toBe(false);
    });

    test('node_modules and .git are ignored', () => {
        const l = layout();
        l.at(l.file, 600);
        l.at(l.index, 300);
        fs.mkdirSync(path.join(l.moduleDir, 'node_modules', 'x'), { recursive: true });
        fs.writeFileSync(path.join(l.moduleDir, 'node_modules', 'x', 'new.js'), 'x');
        fs.mkdirSync(path.join(l.moduleDir, '.git'), { recursive: true });
        fs.writeFileSync(path.join(l.moduleDir, '.git', 'FETCH_HEAD'), 'x');
        expect(sourceNewerThanBuild(l.moduleDir, l.frontendDir)).toBe(false);
    });

    test('no live build at all: needs a build', () => {
        const l = layout();
        fs.rmSync(l.index);
        expect(sourceNewerThanBuild(l.moduleDir, l.frontendDir)).toBe(true);
    });
});

describe('the restart comes only after a finished, complete build', () => {
    const later = () => new Promise((r) => setTimeout(r, 20));

    test('nothing is swapped or restarted while the build is still running', async () => {
        let end;
        const { job, calls } = makeJob({ runBuild: () => new Promise((resolve) => { end = resolve; }) });
        job.start({ action: 'update', moduleId: 'x' });
        await later();
        expect(calls).toEqual([]);
        expect(job.get().status).toBe('building');
        end(0);
        await later();
        expect(calls).toEqual(['swap', 'exit:0']);
    });

    test('a build that is not complete is neither switched to nor restarted into', async () => {
        const { job, calls } = makeJob({ verifyBuild: () => 'static/js/main.js is empty' });
        job.start({ action: 'update', moduleId: 'x' });
        await later();
        expect(calls).toEqual(['build']);
        expect(job.get().status).toBe('failed');
        expect(job.get().log.join(' ')).toMatch(/not complete: static\/js\/main\.js is empty/);
    });

    test('checkBuild wants index.html, the entry files list and every entry file', () => {
        const dir = tmp();
        expect(checkBuild(dir)).toMatch(/index\.html/);
        fs.mkdirSync(path.join(dir, 'static', 'js'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), '<script src="/MFF/static/js/main.a.js"></script>');
        fs.writeFileSync(path.join(dir, 'asset-manifest.json'), JSON.stringify({ entrypoints: ['static/js/main.a.js'] }));
        expect(checkBuild(dir)).toMatch(/main\.a\.js/);
        fs.writeFileSync(path.join(dir, 'static', 'js', 'main.a.js'), '');
        expect(checkBuild(dir)).toBe('static/js/main.a.js is empty');
        fs.writeFileSync(path.join(dir, 'static', 'js', 'main.a.js'), 'x');
        expect(checkBuild(dir)).toBeNull();
    });

    test('Update all records which module and step it is at', async () => {
        const { job } = makeJob();
        let go;
        job.startBatch({
            action: 'update-all', modules: [{ id: 'a' }, { id: 'b' }],
            work: async (api) => { api.report('b', { status: 'running', step: 'npm' }); await new Promise((r) => { go = r; }); return { changed: false }; }
        });
        await later();
        expect(job.get().current).toEqual({ id: 'b', step: 'npm' });
        go();
    });
});
