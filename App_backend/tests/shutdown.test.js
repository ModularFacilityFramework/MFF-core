// Stopping the backend (services/shutdown.js): everything it started ends within seconds, nothing is started again.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createShutdown, processesToStop, readServiceGroup } = require('../src/core/services/shutdown');

const p = (pid, ppid, state = 'S') => ({ pid, ppid, state });

test('what is stopped: descendants and the rest of the service, never itself, an ancestor or a zombie', () => {
    const list = [p(1, 0), p(10, 1), p(11, 10), p(12, 11), p(20, 12), p(21, 20), p(22, 12, 'Z'), p(30, 1), p(99, 1)];
    // 12 is us (npm 10 -> sh 11 -> node 12); 30 is a worker whose parent has gone, still in the service's cgroup
    expect(processesToStop(12, list, [10, 11, 12, 20, 21, 30]).sort()).toEqual([20, 21, 30]);
    expect(processesToStop(12, list, []).sort()).toEqual([20, 21]);
});

test('the service\'s processes are read only for a system service', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-cg-'));
    const own = path.join(dir, 'cgroup');
    fs.mkdirSync(path.join(dir, 'system.slice', 'x.service', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'system.slice', 'x.service', 'cgroup.procs'), '10\n11\n');
    fs.writeFileSync(path.join(dir, 'system.slice', 'x.service', 'sub', 'cgroup.procs'), '12\n');
    fs.writeFileSync(own, '0::/system.slice/x.service\n');
    expect(readServiceGroup({ own, root: dir })).toEqual([10, 11, 12]);
    fs.writeFileSync(own, '0::/user.slice/user-1000.slice/session-1.scope\n');
    expect(readServiceGroup({ own, root: dir })).toEqual([]);
});

function fake(overrides = {}) {
    const events = [];
    let alive = [p(5, 1), p(6, 5), p(7, 5)];
    let time = 0;
    const shutdown = createShutdown({
        self: 5,
        processes: () => alive,
        group: () => [],
        kill: (pid, signal) => { events.push(`${signal}:${pid}`); if (signal === 'SIGKILL' || pid === 6) alive = alive.filter((x) => x.pid !== pid); },
        sleep: (ms) => { time += ms; },
        now: () => time,
        exit: (code) => events.push(`exit:${code}`),
        log: () => {},
        ...overrides
    });
    return { shutdown, events, time: () => time };
}

test('handlers first, then SIGTERM, SIGKILL for what stays, then exit - once', async () => {
    const { shutdown, events, time } = fake();
    shutdown.register('cryo', ({ reason }) => { events.push(`handler:${reason}:${shutdown.isShuttingDown()}`); });
    shutdown.register('bad', () => { throw new Error('boom'); });
    expect(shutdown.isShuttingDown()).toBe(false);
    await Promise.all([shutdown.run(0, 'test'), shutdown.run(0, 'again')]);
    expect(events).toEqual(['handler:test:true', 'SIGTERM:6', 'SIGTERM:7', 'SIGKILL:7', 'exit:0']);
    expect(time()).toBeLessThanOrEqual(2500);
});

test('a handler that never ends does not hold up the stop; a removed module\'s handler is not called', async () => {
    const { shutdown, events } = fake({ hooksMs: 20 });
    shutdown.register('slow', () => new Promise(() => {}));
    shutdown.register('gone', () => events.push('gone'));
    shutdown.unregisterModule('gone');
    await shutdown.run(0, 'test');
    expect(events).toContain('exit:0');
    expect(events).not.toContain('gone');
});

test('for real: SIGTERM ends a backend whose workers ignore SIGTERM and are respawned, within seconds', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-stop-'));
    const pids = path.join(dir, 'pids');
    // a worker that ignores SIGTERM, with a child of its own that does too
    fs.writeFileSync(path.join(dir, 'worker.js'), `
        const fs = require('fs'); process.on('SIGTERM', () => {});
        fs.appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
        if (!process.argv[2]) require('child_process').spawn(process.execPath, [__filename, 'child'], { stdio: 'ignore' });
        setInterval(() => {}, 1000);`);
    fs.writeFileSync(path.join(dir, 'backend.js'), `
        const { createShutdown } = require(${JSON.stringify(require.resolve('../src/core/services/shutdown'))});
        const { spawn } = require('child_process');
        createShutdown({ group: () => [] }).install();
        const start = () => spawn(process.execPath, [${JSON.stringify(path.join(dir, 'worker.js'))}], { stdio: 'ignore', detached: true }).on('exit', start);
        start(); start();
        setInterval(() => {}, 1000);`);
    const started = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []);
    const alive = (pid) => {
        try { return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch (_) { return false; }
    };
    const backend = spawn(process.execPath, [path.join(dir, 'backend.js')], { stdio: 'ignore' });
    try {
        for (let i = 0; i < 200 && started().length < 4; i += 1) await new Promise((r) => setTimeout(r, 50));
        expect(started()).toHaveLength(4);
        const at = Date.now();
        const ended = new Promise((resolve) => backend.on('exit', (code) => resolve(code)));
        backend.kill('SIGTERM');
        expect(await ended).toBe(0);
        const took = Date.now() - at;
        await new Promise((r) => setTimeout(r, 500));
        expect(started()).toHaveLength(4);                       // none was started again
        expect(started().filter(alive)).toEqual([]);
        expect(took).toBeLessThan(5000);
        process.stdout.write(`backend with 4 stubborn workers stopped in ${took} ms\n`);
    } finally {
        for (const pid of [...started(), backend.pid]) { try { process.kill(pid, 'SIGKILL'); } catch (_) { /* gone */ } }
    }
}, 30000);
