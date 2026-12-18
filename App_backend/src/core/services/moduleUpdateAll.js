// "Update all" for the Modules page: one background job that updates every installed module that has something new,
// then lets moduleFinalizeJob do ONE frontend build and ONE backend restart. The pieces that touch git, npm, the
// databases and the filesystem are passed in (deps), so the ordering and the failure handling here are testable.
//
// Order, for the modules that have an update (a module that fails a step is reported and left out of the later steps;
// the others carry on):
//   1. backup   - a dump of each module's database, before anything of it is changed
//   2. pull     - git pull each one, dependencies first; its `npm ci` runs only when package.json or the lockfile changed
//   3. schema   - each module's schema sync and config check (what Update / Apply Schema do), dependencies first
//   4. (caller) - one build + one restart, only if at least one module actually changed
const { execFile } = require('child_process');

// Selected ids ordered so a module comes after the modules it requires (among the selected ones). A cycle or an unknown
// requirement never blocks: the remaining ids keep their given order.
function orderByDependency(ids, requiresOf) {
    const wanted = new Set(ids);
    const done = new Set();
    const out = [];
    const visiting = new Set();
    const visit = (id) => {
        if (done.has(id) || visiting.has(id)) return;
        visiting.add(id);
        for (const r of requiresOf(id) || []) if (wanted.has(r)) visit(r);
        visiting.delete(id);
        done.add(id);
        out.push(id);
    };
    ids.forEach(visit);
    return out;
}

function defaultGit(cwd, args, timeoutMs = 60000) {
    return new Promise((resolve) => {
        execFile('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || '') });
        });
    });
}

// Which of the given installed modules need an update? [{ id, label, from, to, behind, retry?, reasons?, noPull? }] -
// `from` is the version running now, `to` the version in the remote manifest (or null when it could not be read). A module
// needs one when it has something to pull, OR `reasonsOf(id)` says its last update is unfinished (a step failed, or its
// packages, built site or loaded code are behind its checkout - services/moduleHealth.js): then `retry` is true,
// `reasons` says why, and install + build + restart run again. A module whose remote cannot be reached or that has no
// upstream is listed in `unchecked` with the reason, never silently skipped (and still retried if unfinished, without a pull).
async function checkUpdates({ modules, moduleDirOf, git = defaultGit, reasonsOf = () => [] }) {
    const updates = [];
    const unchecked = [];
    await Promise.all(modules.map(async (m) => {
        const dir = moduleDirOf(m.id);
        const reasons = reasonsOf(m.id).map((r) => r.message);
        const retry = reasons.length > 0 ? { retry: true, reasons } : {};
        const entry = (to, behind) => ({ id: m.id, label: m.label || m.id, from: m.version || null, to, behind, ...retry });
        const cannotCheck = (reason) => {
            unchecked.push({ id: m.id, reason });
            if (reasons.length) updates.push({ ...entry(m.version || null, 0), noPull: true });
        };
        const fetched = await git(dir, ['fetch', '--quiet']);
        if (!fetched.ok) { cannotCheck(`git fetch failed: ${fetched.stderr.trim().slice(0, 200)}`); return; }
        const behind = await git(dir, ['rev-list', '--count', 'HEAD..@{u}']);
        if (!behind.ok) { cannotCheck('no upstream branch to compare with'); return; }
        const count = parseInt(behind.stdout.trim(), 10) || 0;
        if (count === 0 && reasons.length === 0) return;
        let to = null;
        const shown = await git(dir, ['show', '@{u}:module.manifest.json']);
        if (shown.ok) { try { to = JSON.parse(shown.stdout).version || null; } catch (_) { /* unreadable manifest: version unknown */ } }
        updates.push(entry(to, count));
    }));
    const order = new Map(modules.map((m, i) => [m.id, i]));
    updates.sort((a, b) => order.get(a.id) - order.get(b.id));
    return { updates, unchecked };
}

// deps: backup(id), pull(id) -> { before, after, depsChanged, note? }, installDeps(id), schema(id) -> { message? },
// config(id) -> { message? }. report(id, patch) records per-module progress; log(text) adds a line to the job log.
// Returns { changed, failed: [ids] } - `changed` is true when at least one module's code moved or its database/config changed
// (even if that module then failed a later step).
async function runUpdateAll({ modules, requiresOf, deps, report, log }) {
    const ids = orderByDependency(modules.map((m) => m.id), requiresOf);
    const ok = new Set(ids);
    const failed = [];
    const changedIds = new Set();
    const byId = new Map(modules.map((m) => [m.id, m]));
    const pulled = new Map();   // id -> { before, after } of what was really pulled
    const fail = (id, step, err) => {
        ok.delete(id);
        failed.push(id);
        const message = `${step} failed: ${err && err.message ? err.message : err}`;
        report(id, { status: 'failed', step, message });
        log(`${id}: ${message}`);
    };

    log('Step 1/3: backing up the databases of the modules being updated...');
    for (const id of ids) {
        report(id, { status: 'running', step: 'backup' });
        try {
            await deps.backup(id);
            log(`${id}: database backed up`);
        } catch (err) { fail(id, 'backup', err); }   // a module whose database cannot be backed up is not touched
    }

    log('Step 2/3: pulling the modules (dependencies first)...');
    for (const id of ids.filter((i) => ok.has(i))) {
        report(id, { status: 'running', step: 'pull' });
        let step = 'pull';
        try {
            const { retry, noPull } = byId.get(id);
            if (retry) log(`${id}: its last update is not finished (${(byId.get(id).reasons || []).join('; ')}) - installing, building and restarting again`);
            const r = noPull ? null : await deps.pull(id);
            if (r && r.before !== r.after) { changedIds.add(id); pulled.set(id, { before: r.before, after: r.after }); }
            if (r) report(id, { commits: { from: r.before, to: r.after } });
            if (r && r.note) log(`${id}: ${r.note}`);
            if (noPull) log(`${id}: not pulled (the remote could not be checked)`);
            else log(`${id}: pulled${r && r.before !== r.after ? ` ${String(r.before).slice(0, 7)} -> ${String(r.after).slice(0, 7)}` : ' (already up to date)'}`);
            if (retry || (r && r.depsChanged)) {
                step = 'npm';
                report(id, { step });
                await deps.installDeps(id);
                log(`${id}: dependencies installed (${retry ? 'retry of an unfinished update' : 'package.json / lockfile changed'})`);
                if (retry) changedIds.add(id);   // build + restart again, even though nothing new was pulled
            } else {
                log(`${id}: dependencies unchanged - npm skipped`);
            }
        } catch (err) { fail(id, step, err); }
    }

    log('Step 3/3: schema sync and config (dependencies first)...');
    for (const id of ids.filter((i) => ok.has(i))) {
        report(id, { step: 'schema' });
        try {
            const s = await deps.schema(id);
            const c = await deps.config(id);
            if ((s && s.changed) || (c && c.changed)) changedIds.add(id);
            const message = [s && s.message, c && c.message].filter(Boolean).join(' ');
            report(id, { status: 'done', step: 'done', message: message || 'Updated.' });
            log(`${id}: ${message || 'updated'}`);
            // the requests (REQ-<id> in its commit messages) this update installed: marked done, requesters told
            if (deps.installed && pulled.get(id)) {
                try {
                    const marked = await deps.installed(id, pulled.get(id));
                    if (marked && marked.length) log(`${id}: requests installed: ${marked.map((m) => m.code).join(', ')}`);
                } catch (err) { log(`${id}: could not mark the requests it installed: ${err.message}`); }
            }
        } catch (err) { fail(id, 'schema', err); }
    }
    // A module whose code was pulled counts as changed even when a later step failed: its new files are on disk.
    return { changed: changedIds.size > 0, failed };
}

module.exports = { orderByDependency, checkUpdates, runUpdateAll, defaultGit };
