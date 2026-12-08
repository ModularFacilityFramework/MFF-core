// After a module Install/Update/Remove, the frontend must be rebuilt (a module's
// frontend half is compiled into the bundle) and the backend restarted (modules
// are require()'d once, at startup) - previously a copy-paste command the admin
// ran in a terminal. This runs both, in the right order, with no terminal:
//
//   1. build   - the frontend is built into App_frontend/build.next, NOT build/,
//                so a failing build (e.g. a module with a compile error) never
//                takes the live site down; the old build keeps serving.
//   2. swap    - only after the build has ENDED and its files are all there,
//                build.next replaces build/ (two renames - effectively atomic
//                for Apache).
//   3. restart - only after the swap: the backend stops everything it started
//                (shutdown.js), exits and systemd restarts it. Only done when this
//                process is verifiably a systemd service with Restart=always;
//                otherwise exiting would just kill the backend, so the job ends
//                as 'needs_manual_restart' with the command to run instead.
//
// A module that registered an update step of its own (moduleUpdateSteps.js) has it
// run after the restart, when its new code is loaded: the job is 'finishing' until
// every step has answered, and keeps each one's result and failures.
//
// Runs as a background job (a build takes minutes, longer than a proxy's
// request timeout), one at a time; its state is persisted to
// App_backend/.module-job.json so the admin UI can still see the outcome after
// the backend restarts itself. Every command is a fixed argv - nothing from a
// request or a config value is ever part of a command.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { logError } = require('./logError');

const repoRoot = path.join(__dirname, '..', '..', '..', '..');
const STATE_FILE = path.join(repoRoot, 'App_backend', '.module-job.json');
const BUILD_TIMEOUT_MS = 20 * 60 * 1000;
// longer than the page's 3 s poll, so that it sees 'restarting' before the server goes
const RESTART_DELAY_MS = 5000;
const MAX_LOG_LINES = 300;
const ACTIVE = ['updating', 'building', 'swapping', 'restarting', 'finishing'];

// '0::/system.slice/mff-core-backend.service' (cgroup v2) or
// '1:name=systemd:/system.slice/mff-core-backend.service' (v1). Strictly a
// system-slice service: a process in a user session scope must never match.
function parseUnitFromCgroup(text) {
    for (const line of String(text || '').split('\n')) {
        const m = line.match(/:\/system\.slice\/([^/]+\.service)(?:\/|$)/);
        if (m) return m[1];
    }
    return null;
}

function detectSupervisor({ readFile = (p) => fs.readFileSync(p, 'utf8'), run = spawnSync } = {}) {
    let unit;
    try {
        unit = parseUnitFromCgroup(readFile('/proc/self/cgroup'));
    } catch (_) {
        return { supervised: false, reason: 'cannot read /proc/self/cgroup' };
    }
    if (!unit) return { supervised: false, reason: 'this process is not running as a systemd system service' };
    const r = run('systemctl', ['show', unit, '-p', 'Restart', '--value'], { encoding: 'utf8' });
    if (!r || r.status !== 0) return { supervised: false, unit, reason: `could not query systemd for ${unit}` };
    const policy = String(r.stdout || '').trim();
    if (policy !== 'always') {
        return { supervised: false, unit, reason: `${unit} has Restart=${policy || 'no'}, not Restart=always` };
    }
    return { supervised: true, unit };
}

// build.next -> build, keeping the old build until the new one is in place.
function swapBuild(frontendDir, fsImpl = fs) {
    const next = path.join(frontendDir, 'build.next');
    const cur = path.join(frontendDir, 'build');
    const prev = path.join(frontendDir, 'build.prev');
    if (!fsImpl.existsSync(path.join(next, 'index.html'))) {
        throw new Error('the new build has no index.html - keeping the current build');
    }
    fsImpl.rmSync(prev, { recursive: true, force: true });
    if (fsImpl.existsSync(cur)) fsImpl.renameSync(cur, prev);
    try {
        fsImpl.renameSync(next, cur);
    } catch (err) {
        if (fsImpl.existsSync(prev)) fsImpl.renameSync(prev, cur);
        throw err;
    }
    fsImpl.rmSync(prev, { recursive: true, force: true });
}

// A finished build, not part of one: index.html, the list of entry files, and every one of them with something in it.
// Returns what is wrong, or null.
function checkBuild(dir, fsImpl = fs) {
    try {
        const html = fsImpl.readFileSync(path.join(dir, 'index.html'), 'utf8');
        const entries = JSON.parse(fsImpl.readFileSync(path.join(dir, 'asset-manifest.json'), 'utf8')).entrypoints;
        if (!Array.isArray(entries) || !entries.some((e) => e.endsWith('.js'))) return 'its list of entry files is empty';
        for (const entry of entries) {
            if (fsImpl.statSync(path.join(dir, entry)).size === 0) return `${entry} is empty`;
            if (!html.includes(entry)) return `index.html does not load ${entry}`;
        }
        return null;
    } catch (err) {
        return err.message;
    }
}

function createFinalizeJob(deps = {}) {
    const {
        stateFile = STATE_FILE,
        frontendDir = path.join(repoRoot, 'App_frontend'),
        nodeEnv = process.env.NODE_ENV,
        manualRestartCommand = 'sudo systemctl restart <your backend service>',
        runBuild = defaultRunBuild,
        verifyBuild = checkBuild,
        swap = swapBuild,
        supervisor = detectSupervisor,
        exit = (code) => require('./shutdown').getShutdown().run(code, 'restart after a module job'),
        fsImpl = fs,
        now = () => Date.now(),
        restartDelayMs = RESTART_DELAY_MS,
        gitCheck = () => null,
        // What the frontend build contains (services/moduleHealth.js): starting() -> token, succeeded(token),
        // failed(token, job, message). A failure here never fails the job.
        buildHooks = null,
        // the modules' own update steps (moduleUpdateSteps.js): has(id) / run(id, { from, to, log })
        updateSteps = null,
        // the server log: the job's own log is only seen on the Modules page
        logFailure = logError
    } = deps;

    function hook(name, ...args) {
        try {
            return buildHooks && buildHooks[name] ? buildHooks[name](...args) : null;
        } catch (err) {
            addLog(`Could not record the build result: ${err.message}`);
            return null;
        }
    }

    let current = null;

    function snapshot() {
        return current ? { ...current, log: current.log.slice(-60) } : null;
    }

    function persist() {
        if (!current) return;
        const data = JSON.stringify({ ...current, log: current.log.slice(-MAX_LOG_LINES) });
        try {
            fsImpl.writeFileSync(`${stateFile}.tmp`, data);
            fsImpl.renameSync(`${stateFile}.tmp`, stateFile);
        } catch (err) {
            console.error(`module job: could not persist state: ${err.message}`);
        }
    }

    function addLog(text) {
        for (const line of String(text).split('\n')) {
            if (line.trim() === '') continue;
            // Strips ANSI colour codes from build output - the control character is the point.
            // eslint-disable-next-line no-control-regex
            current.log.push(line.replace(/\u001b\[[0-9;]*m/g, '').slice(0, 400));
        }
        if (current.log.length > MAX_LOG_LINES) current.log.splice(0, current.log.length - MAX_LOG_LINES);
    }

    function setStatus(status, extra = {}) {
        Object.assign(current, { status }, extra);
        persist();
        if (status === 'failed') {
            logFailure({ job: current.action, module: current.moduleId || undefined, failedModules: current.failedModules, reason: current.error, lastLines: (current.log || []).slice(-15) }, 'Module job failed');
        }
    }

    function isBusy() {
        return !!current && ACTIVE.includes(current.status);
    }

    // Boot-time reconciliation: a job that ended by restarting the backend is, by
    // definition, finished now - unless a module it touched has an update step to
    // run (then 'finishing', see runUpdateSteps); one that was building/swapping
    // when the process died didn't finish. Called after the modules are loaded.
    function recoverAfterRestart() {
        let saved;
        try {
            saved = JSON.parse(fsImpl.readFileSync(stateFile, 'utf8'));
        } catch (_) {
            return null;
        }
        current = saved;
        // 'needs_manual_restart' too: this start is that restart
        if (saved.status === 'restarting' || saved.status === 'needs_manual_restart') {
            const steps = (saved.after || []).filter((c) => updateSteps && updateSteps.has(c.id));
            if (steps.length && !saved.steps) {
                setStatus('finishing', { command: null, steps: steps.map((c) => ({ ...c, status: 'pending', message: '', failed: [], failedCount: 0 })) });
            } else if (saved.status === 'restarting') {
                setStatus('done', { finishedAt: now() });
            }
        } else if (saved.status === 'finishing') {
            const left = (saved.steps || []).filter((s) => s.status !== 'done');
            left.filter((s) => s.status !== 'failed').forEach((s) => Object.assign(s, { status: 'failed', message: 'The backend stopped while this was running.' }));
            current.failedSteps = left.map((s) => s.id);
            setStatus('done', { finishedAt: now() });
        } else if (ACTIVE.includes(saved.status)) {
            setStatus('failed', { finishedAt: now(), error: 'The backend stopped while this was still running.' });
        }
        return snapshot();
    }

    // The update steps of a job that is 'finishing', one after another; called once the server is listening. A step
    // that fails is recorded and never stops the others. The modules stay updated whatever happens here.
    async function runUpdateSteps() {
        if (!current || current.status !== 'finishing') return snapshot();
        const job = current;
        for (const step of job.steps) {
            const name = step.label || step.id;
            const log = (text) => { if (current === job) { addLog(`${step.id}: ${text}`); persist(); } };
            step.status = 'running';
            log('running its own update step...');
            try {
                const result = await updateSteps.run(step.id, { from: step.from, to: step.to, log });
                Object.assign(step, result, { status: result.failedCount ? 'failed' : 'done' });
                log(`${result.message || 'update step finished'}${result.failedCount ? ` (${result.failedCount} failed)` : ''}`);
            } catch (err) {
                Object.assign(step, { status: 'failed', message: String((err && err.message) || err).slice(0, 500) });
                log(`its update step failed: ${step.message}`);
            }
            if (step.status === 'failed') {
                logFailure({ job: job.action, module: step.id, name, reason: step.message, failed: step.failed.slice(0, 15) }, 'A module\'s update step failed');
            }
            persist();
        }
        job.failedSteps = job.steps.filter((s) => s.status === 'failed').map((s) => s.id);
        setStatus('done', { finishedAt: now() });
        return snapshot();
    }

    function get() {
        if (current) return snapshot();
        try {
            current = JSON.parse(fsImpl.readFileSync(stateFile, 'utf8'));
            return snapshot();
        } catch (_) {
            return null;
        }
    }

    // the update steps a job that still waits for its restart by hand has not run yet
    function stillOwed() {
        get();
        return current && current.status === 'needs_manual_restart' ? current.after || [] : [];
    }

    // `commits`: { from, to } of the module installed or updated, for its update step
    function start({ action, moduleId, commits }) {
        if (isBusy()) throw new Error('Another module operation is still building or restarting.');
        const owed = stillOwed().filter((c) => c.id !== moduleId);
        current = {
            id: `${now()}`, action, moduleId, status: 'building',
            startedAt: now(), finishedAt: null, error: null, command: null, log: [],
            after: [...owed, ...(action === 'remove' || !moduleId ? [] : [{ id: moduleId, from: (commits && commits.from) || null, to: (commits && commits.to) || null }])]
        };
        persist();
        run().catch((err) => {
            addLog(err.message);
            setStatus('failed', { finishedAt: now(), error: err.message });
        });
        return snapshot();
    }

    // `git status --porcelain` of the module folder and core, recorded in the job result: a tracked file left
    // modified would make the next pull abort, so say so here instead of leaving it as a trap.
    function recordGitCheck() {
        try {
            const check = gitCheck(current.moduleId, current.action);
            if (!check) return;
            current.gitCheck = check;
            addLog(check.message);
            persist();
        } catch (err) {
            addLog(`Git check could not run: ${err.message}`);
        }
    }

    async function run() {
        recordGitCheck();
        await finalize();
    }

    // The build / swap / restart tail shared by a single Install/Update/Remove and by "Update all".
    async function finalize() {
        current.current = null;
        setStatus('building');
        if (nodeEnv === 'production') {
            addLog('Building the frontend (this takes a few minutes)...');
            const built = hook('starting', current);
            const next = path.join(frontendDir, 'build.next');
            fsImpl.rmSync(next, { recursive: true, force: true });   // nothing left over from an earlier attempt
            const code = await runBuild({ frontendDir, onOutput: addLog, persist });
            const problem = code === 0 ? verifyBuild(next, fsImpl) : null;
            if (problem) addLog(`The new build is not complete: ${problem}`);
            if (code !== 0 || problem) {
                fsImpl.rmSync(next, { recursive: true, force: true });
                hook('failed', built, current, 'The frontend build failed.');
                setStatus('failed', {
                    finishedAt: now(),
                    error: 'The frontend build failed, so nothing was changed - the current site is still being served ' +
                        'and the backend was not restarted. See the log below, fix the cause, and retry.'
                });
                return;
            }
            setStatus('swapping');
            addLog('Build finished and checked - switching the site to the new build...');
            swap(frontendDir, fsImpl);
            hook('succeeded', built);
        } else {
            addLog(`NODE_ENV=${nodeEnv || 'unset'}: not a production deployment, skipping the production build.`);
        }

        if (current.modules) {
            const touched = current.modules.filter((m) => m.status !== 'failed')
                .map((m) => ({ id: m.id, label: m.label, from: (m.commits && m.commits.from) || null, to: (m.commits && m.commits.to) || null }));
            current.after = [...(current.after || []).filter((c) => !touched.some((t) => t.id === c.id)), ...touched];
        }

        const sup = supervisor();
        if (!sup.supervised) {
            addLog(`Not restarting automatically: ${sup.reason}.`);
            setStatus('needs_manual_restart', { finishedAt: now(), command: manualRestartCommand });
            return;
        }
        addLog(`Restarting the backend (${sup.unit} will bring it back up)...`);
        setStatus('restarting');
        setTimeout(() => exit(0), restartDelayMs);
    }

    // "Update all": `work(api)` updates the listed modules one by one (api.report(id, patch) records each module's
    // progress, api.log(text) adds a log line) and resolves { changed, failed }. Only when something changed does the
    // job go on to ONE build and ONE restart; a module that failed is listed in `modules` and never stops the others.
    function startBatch({ action, modules, work }) {
        if (isBusy()) throw new Error('Another module operation is still building or restarting.');
        const owed = stillOwed();
        current = {
            id: `${now()}`, action, moduleId: null, status: 'updating',
            startedAt: now(), finishedAt: null, error: null, command: null, log: [],
            modules: modules.map((m) => ({ ...m, status: 'pending', step: null, message: '' })),
            after: owed
        };
        persist();
        runBatch(work).catch((err) => {
            addLog(err.message);
            setStatus('failed', { finishedAt: now(), error: err.message });
        });
        return snapshot();
    }

    async function runBatch(work) {
        const api = {
            log: (text) => { addLog(text); persist(); },
            report: (id, patch) => {
                const m = current.modules.find((x) => x.id === id);
                if (m) Object.assign(m, patch);
                if (patch.step && patch.step !== 'done') current.current = { id, step: patch.step };   // for the page
                persist();
                if (patch.status === 'failed') {
                    logFailure({ job: current.action, module: id, step: patch.step, reason: patch.message }, 'Update all: a module failed');
                }
            }
        };
        const result = await work(api);
        const failed = current.modules.filter((m) => m.status === 'failed').map((m) => m.id);
        current.failedModules = failed;
        if (!result || !result.changed) {
            addLog(failed.length ? 'Nothing was changed - no build or restart needed.' : 'Every module is already up to date - no build or restart needed.');
            setStatus(failed.length ? 'failed' : 'done', {
                finishedAt: now(),
                error: failed.length ? `${failed.length} module(s) could not be updated (${failed.join(', ')}) and nothing else changed. See each module's result.` : null
            });
            return;
        }
        if (failed.length) addLog(`${failed.length} module(s) failed (${failed.join(', ')}); the others are updated. Building and restarting once.`);
        await finalize();
    }

    return { start, startBatch, get, isBusy, recoverAfterRestart, runUpdateSteps };
}

function defaultRunBuild({ onOutput }) {
    return new Promise((resolve) => {
        // The same node that runs this backend also runs the build (a service's PATH
        // rarely includes an nvm-installed node/npm). NODE_ENV is dropped so the build
        // sees what a terminal `npm run build` would. BUILD_PATH makes react-scripts
        // write to build.next/ instead of wiping the live build/ first.
        const env = { ...process.env, BUILD_PATH: 'build.next', CI: 'false' };
        delete env.NODE_ENV;
        env.PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`;
        const child = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'build.js')], {
            cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe']
        });
        const timer = setTimeout(() => {
            onOutput(`Build exceeded ${BUILD_TIMEOUT_MS / 60000} minutes - stopping it.`);
            child.kill('SIGKILL');
        }, BUILD_TIMEOUT_MS);
        child.stdout.on('data', (d) => onOutput(d.toString()));
        child.stderr.on('data', (d) => onOutput(d.toString()));
        child.on('error', (err) => { clearTimeout(timer); onOutput(err.message); resolve(1); });
        child.on('close', (code) => { clearTimeout(timer); resolve(code === null ? 1 : code); });
    });
}

// The one real instance the routes and index.js share. config is required lazily so
// tests of createFinalizeJob() don't need the app's secrets configured.
let instance;
function getFinalizeJob() {
    if (!instance) {
        const config = require('../config/app');
        instance = createFinalizeJob({
            nodeEnv: config.nodeEnv,
            updateSteps: require('./moduleUpdateSteps').getUpdateSteps(),
            buildHooks: {
                starting: () => {
                    const { modulesDir } = require('./moduleLoader');
                    const ids = fs.readdirSync(modulesDir(), { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(modulesDir(), e.name, '.git'))).map((e) => e.name);
                    return require('./moduleHealth').getModuleHealth().buildStarting(ids);
                },
                succeeded: (heads) => require('./moduleHealth').getModuleHealth().buildSucceeded(heads),
                // the modules this job was updating are the ones whose new code is not in the live site
                failed: (_heads, job, message) => {
                    const ids = job.modules ? job.modules.filter((m) => m.status !== 'failed').map((m) => m.id) : (job.action === 'remove' || !job.moduleId ? [] : [job.moduleId]);
                    require('./moduleHealth').getModuleHealth().buildFailed(ids, message);
                }
            },
            gitCheck: (moduleId) => require('./moduleInstallHygiene').checkGitClean({
                repoRoot, moduleDir: moduleId ? path.join(repoRoot, 'App_frontend', 'src', 'core', moduleId) : null
            }),
            manualRestartCommand: `sudo systemctl restart ${config.systemdServiceName}`
        });
    }
    return instance;
}

// True when any file in the module's folder (node_modules and .git skipped) was
// written after the live build was made, or there is no live build at all. Update
// uses this so a module whose first Update pulled new code but then failed (database
// step, config, ...) before the build still gets built on the next Update, even though
// that second pull says "Already up to date".
function sourceNewerThanBuild(moduleDir, frontendDir, fsImpl = fs) {
    let builtAt;
    try {
        builtAt = fsImpl.statSync(path.join(frontendDir, 'build', 'index.html')).mtimeMs;
    } catch (_) {
        return true;
    }
    const newer = (dir) => {
        let entries;
        try {
            entries = fsImpl.readdirSync(dir, { withFileTypes: true });
        } catch (_) {
            return false;
        }
        for (const e of entries) {
            if (e.name === 'node_modules' || e.name === '.git') continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (newer(full)) return true;
            } else {
                try {
                    if (fsImpl.statSync(full).mtimeMs > builtAt) return true;
                } catch (_) { /* vanished mid-walk */ }
            }
        }
        return false;
    };
    return newer(moduleDir);
}

module.exports = { checkBuild, getFinalizeJob, createFinalizeJob, parseUnitFromCgroup, detectSupervisor, swapBuild, sourceNewerThanBuild };
