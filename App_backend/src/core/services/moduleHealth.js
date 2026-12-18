// Is an installed module really up to date? "No new commits upstream" is not enough: an Update can pull the code and then
// fail (npm ci, schema, frontend build), leaving a checkout whose packages, built site or running backend are still on
// the old code. This says, for one module, every reason its last update is not finished, so "Update all" and the single
// Update run install + build + restart again, and the Modules page says so instead of "up to date".
//
//   failed  - its last Install/Update step failed (recorded here, or - for a job from before this file existed - in the
//             last job's own per-module results)
//   deps    - the packages in its node_modules are not what its package.json / lockfile at HEAD ask for
//   build   - (production) the live site was built before its code moved to the current HEAD
//   loaded  - the running backend loaded an older commit, or could not load it at all
//
// State lives in App_backend/.module-state.json: per module the commit the live build contains, the fingerprint of the
// package files whose install last succeeded, and the last failure.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const PACKAGE_FILES = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'];

function gitOut(dir, args) {
    if (!fs.existsSync(path.join(dir, '.git'))) return null;
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 20000 });
    return r.status === 0 ? r.stdout.trim() : null;
}

const headOf = (dir) => gitOut(dir, ['rev-parse', 'HEAD']);

// When HEAD last moved in THIS clone (pull, checkout, clone), from the reflog - not the commit's own date. ms or null.
function headMovedAt(dir) {
    const out = gitOut(dir, ['reflog', '-1', '--date=unix', '--format=%gd', 'HEAD']);
    const m = out && out.match(/@\{(\d+)\}/);
    return m ? Number(m[1]) * 1000 : null;
}

function readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function packageFingerprint(dir) {
    const hash = crypto.createHash('sha256');
    for (const f of PACKAGE_FILES) {
        try { hash.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f))); } catch (_) { /* no such file */ }
    }
    return hash.digest('hex');
}

// What is wrong with the installed packages, or null. Only what Install/Update really installs is checked (runtime
// dependencies: never dev, peer or optional ones). `installedFingerprint` = the package files whose install last
// succeeded; when it matches, version differences from the lockfile are accepted (the install ran without the lockfile
// because it did not match package.json), but a missing dependency is still reported.
function dependencyProblem(dir, installedFingerprint) {
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg) return null;
    const skipped = { ...(pkg.peerDependencies || {}), ...(pkg.optionalDependencies || {}) };
    const direct = Object.keys(pkg.dependencies || {}).filter((n) => !(n in skipped));
    const missing = direct.filter((n) => !fs.existsSync(path.join(dir, 'node_modules', n, 'package.json')));
    if (missing.length > 0) return `its packages are not installed (missing: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''})`;
    if (installedFingerprint && installedFingerprint === packageFingerprint(dir)) return null;
    const lock = readJson(path.join(dir, 'npm-shrinkwrap.json')) || readJson(path.join(dir, 'package-lock.json'));
    for (const [key, want] of Object.entries((lock && lock.packages) || {})) {
        if (!key.startsWith('node_modules/') || want.dev || want.peer || want.optional || want.devOptional || want.link || !want.version) continue;
        const have = readJson(path.join(dir, key, 'package.json'));
        const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);
        if (!have) return `its installed packages are behind its lockfile (${name} ${want.version} is not installed)`;
        if (have.version !== want.version) return `its installed packages are behind its lockfile (${name} is ${have.version}, the lockfile says ${want.version})`;
    }
    return null;
}

function createModuleHealth({
    stateFile,
    frontendDir,
    moduleDirOf,
    production = false,
    loadState = () => null,     // id -> { head, error } as recorded by moduleLoader at backend start, or null
    isRegistered = () => true,
    wasInstalled = () => true,  // false: its code is on disc but it was never installed (no database yet, nothing loaded)
    lastJob = () => null,       // the persisted module job, for a failure that happened before this file existed
    now = () => Date.now()
}) {
    const read = () => (readJson(stateFile) || { modules: {} });
    const entryOf = (id) => read().modules[id] || {};
    function patch(id, values) {
        const state = read();
        state.modules[id] = { ...(state.modules[id] || {}), ...values };
        write(state);
    }
    function write(state) {
        try {
            fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state, null, 2));
            fs.renameSync(`${stateFile}.tmp`, stateFile);
        } catch (err) {
            console.error(`module health: could not save ${stateFile}: ${err.message}`);
        }
    }

    const recordFailure = (id, step, message) => patch(id, { failure: { step, message: String(message || '').slice(0, 600), at: now() }, updatedAt: now() });
    const clearFailure = (id) => patch(id, { failure: null, updatedAt: now() });
    const depsInstalled = (id) => patch(id, { deps: packageFingerprint(moduleDirOf(id)) });
    function forget(id) {
        const state = read();
        delete state.modules[id];
        write(state);
    }

    function failureOf(id) {
        const entry = entryOf(id);
        if (entry.failure) return entry.failure;
        const job = lastJob();
        const m = job && Array.isArray(job.modules) ? job.modules.find((x) => x.id === id && x.status === 'failed') : null;
        // Anything recorded here after that job started is newer news than the job.
        if (m && !(entry.updatedAt >= job.startedAt)) return { step: m.step, message: m.message, at: job.finishedAt || job.startedAt };
        return null;
    }

    function buildProblem(id, dir, head) {
        if (!production || !head || entryOf(id).built === head) return null;
        let builtAt;
        try { builtAt = fs.statSync(path.join(frontendDir, 'build', 'index.html')).mtimeMs; } catch (_) { return 'there is no built site that contains this module'; }
        const movedAt = headMovedAt(dir);
        // A build made after the code arrived (also a manual `npm run build` on the server) contains it.
        return movedAt && movedAt > builtAt ? 'the live site was built before the latest code of this module arrived' : null;
    }

    function loadedProblem(id, head) {
        const loaded = loadState(id);
        if (loaded && loaded.error) return `the running backend could not load it: ${loaded.error}`;
        if (!loaded) return isRegistered(id) ? null : 'the running backend has not loaded it yet';
        return loaded.head && head && loaded.head !== head ? 'the running backend is still running an older version of it' : null;
    }

    // [{ code, message }] - empty when the module is really up to date with its own checkout.
    function reasons(id) {
        const dir = moduleDirOf(id);
        if (!fs.existsSync(dir)) return [];
        const out = [];
        const failure = failureOf(id);
        // Code on disc that was never installed is simply "not installed", not an unfinished update: only a real
        // failed Install/Update job (recorded with its own error) says more than that.
        if (!failure && !wasInstalled(id)) return [];
        if (failure) {
            const message = String(failure.message || '');
            out.push({ code: 'failed', message: message.startsWith(`${failure.step} failed`) ? `last update: ${message}` : `last update failed (${failure.step}): ${message}` });
        }
        const head = headOf(dir);
        const deps = dependencyProblem(dir, entryOf(id).deps);
        if (deps) out.push({ code: 'deps', message: deps });
        const build = buildProblem(id, dir, head);
        if (build) out.push({ code: 'build', message: build });
        const loaded = loadedProblem(id, head);
        if (loaded) out.push({ code: 'loaded', message: loaded });
        return out;
    }

    // The frontend build contains every module folder as it is when the build STARTS.
    function buildStarting(ids) {
        const heads = {};
        for (const id of ids) {
            const head = headOf(moduleDirOf(id));
            if (head) heads[id] = head;
        }
        return heads;
    }
    function buildSucceeded(heads) {
        const state = read();
        for (const [id, head] of Object.entries(heads || {})) {
            const entry = state.modules[id] || {};
            state.modules[id] = { ...entry, built: head, failure: entry.failure && entry.failure.step === 'build' ? null : (entry.failure || null) };
        }
        write(state);
    }
    function buildFailed(ids, message) {
        for (const id of ids) {
            if (!entryOf(id).failure) recordFailure(id, 'build', message);
        }
    }

    return { reasons, failureOf, recordFailure, clearFailure, depsInstalled, forget, buildStarting, buildSucceeded, buildFailed, hasRecordedFailure: (id) => !!failureOf(id) };
}

// The one real instance (routes + the finalize job). Everything is required lazily to avoid a require cycle.
let instance;
function getModuleHealth() {
    if (!instance) {
        const repoRoot = path.join(__dirname, '..', '..', '..', '..');
        const loader = require('./moduleLoader');
        const config = require('../config/app');
        instance = createModuleHealth({
            stateFile: path.join(repoRoot, 'App_backend', '.module-state.json'),
            frontendDir: path.join(repoRoot, 'App_frontend'),
            moduleDirOf: (id) => path.join(loader.modulesDir(), id),
            production: config.nodeEnv === 'production',
            loadState: (id) => loader.getLoadState(id),
            isRegistered: (id) => require('./moduleRegistry').getModules().some((m) => m.id === id),
            wasInstalled: (id) => require('./moduleRegistry').getModules().some((m) => m.id === id) || !!require('./moduleDatabaseProvisioner').readModuleDbCredentials(id),
            lastJob: () => require('./moduleFinalizeJob').getFinalizeJob().get()
        });
    }
    return instance;
}

module.exports = { createModuleHealth, getModuleHealth, dependencyProblem, packageFingerprint, headOf, headMovedAt };
