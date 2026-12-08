// Ending this backend, for a module job's restart and for `systemctl stop/restart` (SIGTERM). Whatever core or a
// module started is stopped here, in seconds: a child left behind keeps systemd waiting its whole stop timeout (90 s)
// with nothing serving.
//
//   1. isShuttingDown() turns true and the modules' handlers run (coreApi.onShutdown), together, 3 s at most.
//   2. SIGTERM to every process left: the descendants of this one, and everything else in its service's cgroup (a
//      worker whose parent has gone is no longer a descendant). Never an ancestor (npm and its shell).
//   3. After 2 s, SIGKILL to what is still there, again until none is. Then the process exits.
// Steps 2 and 3 block the event loop on purpose: no 'exit' listener or timer runs, so nothing is started again.
const fs = require('fs');
const path = require('path');

const HOOKS_MS = 3000;
const TERM_MS = 2000;
const KILL_ROUNDS = 10;

// /proc/<pid>/stat is "pid (name) state ppid ..."; the name may itself hold spaces and brackets
function readProcesses(proc = '/proc') {
    let names;
    try { names = fs.readdirSync(proc); } catch (_) { return []; }
    const out = [];
    for (const name of names) {
        if (!/^\d+$/.test(name)) continue;
        try {
            const stat = fs.readFileSync(`${proc}/${name}/stat`, 'utf8');
            const [state, ppid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
            out.push({ pid: Number(name), ppid: Number(ppid), state });
        } catch (_) { /* gone meanwhile */ }
    }
    return out;
}

// The pids of this process's own system service; none when it is not run as one.
function readServiceGroup({ own = '/proc/self/cgroup', root = '/sys/fs/cgroup' } = {}) {
    let dir = null;
    try {
        for (const line of fs.readFileSync(own, 'utf8').split('\n')) {
            const m = line.match(/^(\d+):([^:]*):(\/system\.slice\/[^/]+\.service(?:\/.*)?)$/);
            if (m && (m[1] === '0' || m[2] === 'name=systemd')) { dir = path.join(root, m[1] === '0' ? '' : 'systemd', m[3]); break; }
        }
    } catch (_) { return []; }
    if (!dir) return [];
    const pids = [];
    const walk = (at) => {
        try {
            pids.push(...fs.readFileSync(path.join(at, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean).map(Number));
            for (const e of fs.readdirSync(at, { withFileTypes: true })) if (e.isDirectory()) walk(path.join(at, e.name));
        } catch (_) { /* gone meanwhile */ }
    };
    walk(dir);
    return pids;
}

function processesToStop(self, processes, group = []) {
    const byPid = new Map(processes.map((p) => [p.pid, p]));
    const keep = new Set([1, self]);
    for (let p = byPid.get(self); p && p.ppid > 1 && !keep.has(p.ppid); p = byPid.get(p.ppid)) keep.add(p.ppid);
    const children = new Map();
    for (const p of processes) children.set(p.ppid, [...(children.get(p.ppid) || []), p.pid]);
    const wanted = new Set(group);
    const queue = [self];
    const seen = new Set(queue);
    while (queue.length) {
        for (const child of children.get(queue.shift()) || []) {
            if (seen.has(child)) continue;
            seen.add(child);
            queue.push(child);
            wanted.add(child);
        }
    }
    // a zombie has ended already (our own are not collected while the event loop is blocked)
    return [...wanted].filter((pid) => !keep.has(pid) && byPid.has(pid) && !['Z', 'X'].includes(byPid.get(pid).state));
}

function createShutdown(deps = {}) {
    const {
        self = process.pid,
        processes = readProcesses,
        group = readServiceGroup,
        kill = (pid, signal) => process.kill(pid, signal),
        sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
        exit = (code) => process.exit(code),
        now = () => Date.now(),
        log = (text) => console.log(text),
        hooksMs = HOOKS_MS
    } = deps;
    const handlers = new Map();          // moduleId -> [fn]
    let down = false;
    let running = null;
    let stopped = false;

    function register(moduleId, handler) {
        if (typeof handler !== 'function') throw new Error('onShutdown: the handler must be a function');
        handlers.set(moduleId, [...(handlers.get(moduleId) || []), handler]);
    }
    const unregisterModule = (moduleId) => { handlers.delete(moduleId); };

    const find = () => processesToStop(self, processes(), group());
    const signal = (pid, name) => { try { kill(pid, name); } catch (_) { /* gone, or not ours to signal */ } };

    function stopProcesses() {
        stopped = true;
        let left = find();
        if (!left.length) return;
        log(`Shutting down: stopping ${left.length} process(es)`);
        const asked = new Set();
        const end = now() + TERM_MS;
        while (left.length && now() < end) {
            for (const pid of left) if (!asked.has(pid)) { asked.add(pid); signal(pid, 'SIGTERM'); }
            sleep(100);
            left = find();
        }
        for (let round = 0; left.length && round < KILL_ROUNDS; round += 1) {
            log(`Shutting down: killing ${left.join(', ')}`);
            for (const pid of left) signal(pid, 'SIGKILL');
            sleep(100);
            left = find();
        }
    }

    async function runHandlers(reason) {
        const all = [...handlers].flatMap(([moduleId, list]) => list.map(async (fn) => {
            try { await fn({ reason }); } catch (err) { log(`Shutting down: ${moduleId}'s handler failed: ${err.message}`); }
        }));
        if (!all.length) return;
        let timer;
        await Promise.race([Promise.all(all), new Promise((resolve) => { timer = setTimeout(resolve, hooksMs); })]);
        clearTimeout(timer);
    }

    function run(code = 0, reason = 'exit') {
        if (running) return running;
        down = true;
        log(`Shutting down (${reason})`);
        running = runHandlers(reason).then(() => {
            stopProcesses();
            exit(code);
        });
        return running;
    }

    function install(target = process) {
        // `on`, not `once`: systemd and npm may each send one, and a second must not end the process half way
        for (const name of ['SIGTERM', 'SIGINT']) target.on(name, () => { run(0, name); });
        target.on('exit', () => { down = true; if (!stopped) stopProcesses(); });   // ending any other way
    }

    return { register, unregisterModule, isShuttingDown: () => down, run, install, stopProcesses };
}

let instance;
function getShutdown() {
    if (!instance) instance = createShutdown();
    return instance;
}

module.exports = { createShutdown, getShutdown, processesToStop, readProcesses, readServiceGroup };
