// Module Install/Update must never leave a tracked file modified - in the module's own checkout or in core's.
// A dirty tracked file makes the next `git pull` abort ("Your local changes would be overwritten"), and the admin
// then has no way out from the app. Two things used to write tracked files, both found in production:
//   1. `npm install` in the module folder rewrites the module's tracked package-lock.json (finance: 3495 added /
//      15038 removed lines). Fixed at the source: `npm ci` installs exactly what the committed lockfile says and
//      never writes the lockfile; with no usable lockfile `npm install --no-package-lock` does not write one either.
//   2. Install used to append a line to core's tracked .gitignore (one per module), which blocked core's own
//      `git pull`. Fixed at the source: the line goes into core's .git/info/exclude - git's per-clone ignore file,
//      which is never tracked and never part of any diff.
// On top of preventing both, this file (a) repairs a checkout that is already dirty from exactly these causes -
// restoring only what is provably generated, saving what it discards, and refusing to touch anything a person
// edited - and (b) reports `git status --porcelain` for the module folder and core after every Install/Update.
const fs = require('fs');
const path = require('path');
const { spawnSync, execFile } = require('child_process');

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json'];
const MODULE_IGNORE_LINE = /^App_frontend\/src\/core\/[a-z][a-z0-9_]*\/$/;

function git(cwd, args) {
    return spawnSync('git', args, { cwd, encoding: 'utf8' });
}

function isGitRepo(dir) {
    return fs.existsSync(path.join(dir, '.git'));
}

// The real location of a path inside .git (works for worktrees/submodules where .git is a file).
function gitPath(dir, rel) {
    const r = git(dir, ['rev-parse', '--git-path', rel]);
    if (r.status !== 0) return null;
    const p = r.stdout.trim();
    return path.isAbsolute(p) ? p : path.join(dir, p);
}

function readExclude(dir) {
    const file = gitPath(dir, 'info/exclude');
    if (!file) return { file: null, lines: [] };
    try { return { file, lines: fs.readFileSync(file, 'utf8').split('\n') }; } catch (_) { return { file, lines: [] }; }
}

// Adds ignore rules to this clone's own .git/info/exclude. Returns the rules actually added.
function addExclude(dir, patterns) {
    const { file, lines } = readExclude(dir);
    if (!file) return [];
    const toAdd = patterns.filter((p) => !lines.includes(p));
    if (toAdd.length === 0) return [];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const existing = lines.join('\n');
    const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(file, `${sep}${toAdd.join('\n')}\n`);
    return toAdd;
}

function isIgnored(dir, rel) {
    return git(dir, ['check-ignore', '-q', rel]).status === 0;
}

// Parsed `git status --porcelain`: [{ code: ' M', path: 'package-lock.json' }]. ok=false when git cannot tell.
function porcelain(dir) {
    if (!isGitRepo(dir)) return { ok: false, entries: [], reason: 'not a git checkout' };
    const r = git(dir, ['status', '--porcelain']);
    if (r.status !== 0) return { ok: false, entries: [], reason: (r.stderr || 'git status failed').trim() };
    const entries = r.stdout.split('\n').filter((l) => l.length > 3).map((l) => ({ code: l.slice(0, 2), path: l.slice(3) }));
    return { ok: true, entries };
}

// Core: a module's folder is ignored through .git/info/exclude, never by editing the tracked .gitignore.
function excludeModuleInCore(repoRoot, moduleId) {
    if (!isGitRepo(repoRoot)) return [];
    const rule = `App_frontend/src/core/${moduleId}/`;
    if (isIgnored(repoRoot, rule)) return [];
    return addExclude(repoRoot, [rule]);
}

// Core, at every backend start: hide from core's git EVERY installed module folder (a folder under
// App_frontend/src/core that core does not track - not only the ones touched by an Install/Update since the
// per-module rule was introduced), and the Claude-file backups an earlier admin script left in checkouts.
// Everything goes into .git/info/exclude (per clone, never tracked, never part of a diff). Returns what was added.
const CLAUDE_BACKUP_PATTERNS = ['CLAUDE.md.bak-*', '.claude/*.bak-*'];
function excludeInstalledModules(repoRoot, modulesDir) {
    if (!isGitRepo(repoRoot) || !fs.existsSync(modulesDir)) return { modules: [], patterns: [] };
    const rel = path.relative(repoRoot, modulesDir).split(path.sep).join('/');
    const modules = [];
    for (const entry of fs.readdirSync(modulesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^[a-z][a-z0-9_]*$/.test(entry.name)) continue;
        const dir = `${rel}/${entry.name}`;
        if (git(repoRoot, ['ls-files', '--', dir]).stdout.trim() !== '') continue;   // tracked by core itself (setup/, ...): never hide
        if (isIgnored(repoRoot, `${dir}/`)) continue;
        modules.push(entry.name);
    }
    const patterns = [...modules.map((m) => `${rel}/${m}/`), ...CLAUDE_BACKUP_PATTERNS];
    return { modules, patterns: addExclude(repoRoot, patterns) };
}

// Core: an earlier Install appended `App_frontend/src/core/<id>/` lines to the tracked .gitignore, which blocks
// `git pull`. When the ONLY difference from HEAD is such added lines, move them to .git/info/exclude (nothing is
// lost - the folders stay ignored) and restore .gitignore. Anything else in the diff is a person's edit: left alone.
function repairCoreGitignore(repoRoot) {
    if (!isGitRepo(repoRoot)) return { repaired: false, moved: [] };
    const diff = git(repoRoot, ['diff', 'HEAD', '-U0', '--', '.gitignore']);
    if (diff.status !== 0 || diff.stdout.trim() === '') return { repaired: false, moved: [] };
    const body = diff.stdout.split('\n').filter((l) => !/^(diff |index |--- |\+\+\+ |@@ )/.test(l) && l !== '');
    const removed = body.filter((l) => l.startsWith('-'));
    const added = body.filter((l) => l.startsWith('+')).map((l) => l.slice(1));
    if (removed.length > 0 || added.length === 0 || !added.every((l) => MODULE_IGNORE_LINE.test(l))) {
        return { repaired: false, moved: [], reason: '.gitignore has changes that are not module ignore lines - left as they are' };
    }
    addExclude(repoRoot, added);
    const r = git(repoRoot, ['checkout', 'HEAD', '--', '.gitignore']);
    if (r.status !== 0) return { repaired: false, moved: [], reason: (r.stderr || '').trim() };
    return { repaired: true, moved: added };
}

// Module folder: restore the npm-generated lockfile a previous Install/Update rewrote (saving the discarded
// change as a patch first), make sure node_modules can never show up as untracked, and report any OTHER
// modified tracked file - those are a person's edits and are never discarded.
function repairModuleFolder(moduleDir, { backupDir, now = () => Date.now() } = {}) {
    const out = { restored: [], savedPatches: [], blocking: [], excluded: [] };
    if (!isGitRepo(moduleDir)) return out;
    if (!isIgnored(moduleDir, 'node_modules/')) out.excluded = addExclude(moduleDir, ['node_modules/']);
    const status = porcelain(moduleDir);
    if (!status.ok) return out;
    for (const entry of status.entries) {
        if (entry.code === '??' || entry.code === '!!') continue;     // untracked never blocks a pull of other files
        if (LOCKFILES.includes(entry.path)) {
            const patch = git(moduleDir, ['diff', 'HEAD', '--', entry.path]).stdout;
            if (backupDir && patch) {
                try {
                    fs.mkdirSync(backupDir, { recursive: true });
                    const file = path.join(backupDir, `discarded-${entry.path}-${now()}.patch`);
                    fs.writeFileSync(file, patch);
                    out.savedPatches.push(file);
                } catch (_) { /* the change is reproducible by npm; never let a backup problem block recovery */ }
            }
            if (git(moduleDir, ['checkout', 'HEAD', '--', entry.path]).status === 0) out.restored.push(entry.path);
            else out.blocking.push(entry.path);
        } else {
            out.blocking.push(entry.path);
        }
    }
    return out;
}

// npm without blocking the server, for a background job: `run` for installModuleDependencies, which then returns a promise.
function runNpm(args, cwd) {
    return new Promise((resolve) => {
        execFile('npm', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
            resolve({ status: err ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || (err && err.message) || '') });
        });
    });
}
const after = (value, next) => (value && typeof value.then === 'function' ? value.then(next) : next(value));

// How a module's dependencies get installed. Never writes a tracked file.
function installModuleDependencies(moduleDir, { run = (args, cwd) => spawnSync('npm', args, { cwd, encoding: 'utf8' }) } = {}) {
    // --omit=dev --omit=peer: only the runtime deps the module needs once embedded in mff-core (devDependencies are
    // the module's own harness tooling and would break core's build; peerDependencies - react, react-dom,
    // react-router-dom - must come from core's single copy, not a second one inside the module).
    const common = ['--omit=dev', '--omit=peer', '--no-audit', '--no-fund'];
    const hasLock = LOCKFILES.some((f) => fs.existsSync(path.join(moduleDir, f)));
    if (hasLock) {
        return after(run(['ci', ...common], moduleDir), (ci) => {
            if (ci.status === 0) return { mode: 'ci', warning: null };
            const reason = String(ci.stderr || ci.stdout || 'npm ci failed').split('\n').find((l) => /ERR|error/i.test(l)) || 'npm ci failed';
            return after(run(['install', ...common, '--no-package-lock'], moduleDir), (fallback) => {
                if (fallback.status !== 0) throw new Error(`npm ci failed (${reason.trim()}) and so did npm install: ${fallback.stderr}`);
                return {
                    mode: 'install-no-lock',
                    warning: `The module's package-lock.json does not match its package.json (${reason.trim()}); its dependencies were installed without the lockfile. Its maintainer should regenerate and commit the lockfile.`
                };
            });
        });
    }
    return after(run(['install', ...common, '--no-package-lock'], moduleDir), (result) => {
        if (result.status !== 0) throw new Error(`npm install failed: ${result.stderr}`);
        return { mode: 'install-no-lock', warning: 'The module has no package-lock.json, so its dependency versions are not pinned. Its maintainer should commit one.' };
    });
}

// Files the NEXT pull would add (HEAD..upstream), after a best-effort fetch (no prompt, 20 s cap). known=false when
// there is no upstream or git cannot tell - then an untracked file is never reported as a clash.
function incomingAdditions(dir, { fetch = true } = {}) {
    if (!isGitRepo(dir)) return { known: false, paths: [] };
    if (fetch) spawnSync('git', ['fetch', '--quiet'], { cwd: dir, encoding: 'utf8', timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    const up = git(dir, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (up.status !== 0) return { known: false, paths: [] };
    const d = git(dir, ['diff', '--name-only', '--diff-filter=A', 'HEAD', '@{u}']);
    if (d.status !== 0) return { known: false, paths: [] };
    return { known: true, paths: d.stdout.split('\n').filter(Boolean) };
}

// The paths an untracked entry shares with the incoming additions. porcelain collapses an untracked folder to
// "dir/", so for a folder only the added files that really exist locally count (an added file that is not there
// does not stop the pull).
const clashingPaths = (dir, entryPath, added) => (entryPath.endsWith('/')
    ? added.filter((p) => p.startsWith(entryPath) && fs.existsSync(path.join(dir, p)))
    : added.filter((p) => p === entryPath));

// What `git status --porcelain` says, judged by what can really stop `git pull`:
//   - a modified/staged/deleted TRACKED file blocks a pull that touches it -> always reported;
//   - an UNTRACKED file blocks a pull only when the incoming commits add the same path -> reported only then;
//     other untracked files (and anything in .git/info/exclude) are harmless and are not warned about.
function checkGitClean({ repoRoot, moduleDir, fetch = true }) {
    const judge = (dir, label) => {
        const s = porcelain(dir);
        if (!s.ok) return { label, checked: false, clean: null, entries: [], tracked: [], clashing: [], harmless: [], incomingKnown: false, reason: s.reason };
        const incoming = incomingAdditions(dir, { fetch });
        const tracked = s.entries.filter((e) => e.code !== '??');
        const untracked = s.entries.filter((e) => e.code === '??');
        const clashing = incoming.known ? untracked.flatMap((e) => clashingPaths(dir, e.path, incoming.paths)) : [];
        const harmless = untracked.filter((e) => !(incoming.known && clashingPaths(dir, e.path, incoming.paths).length > 0));
        return {
            label, checked: true, clean: tracked.length === 0 && clashing.length === 0,
            entries: s.entries.map((e) => `${e.code.trim() || '?'} ${e.path}`),
            tracked: tracked.map((e) => `${e.code.trim() || '?'} ${e.path}`),
            clashing,
            harmless: harmless.map((e) => e.path),
            incomingKnown: incoming.known
        };
    };
    const module = moduleDir ? judge(moduleDir, 'the module folder') : null;
    const core = judge(repoRoot, "core's checkout");
    const problems = [];
    const describe = (r, autoFix) => {
        if (!r || !r.checked) return;
        if (r.tracked.length) {
            problems.push(`${r.label} has modified tracked files (${r.tracked.join(', ')}), so the next git pull can abort. ${autoFix(r.tracked)}`);
        }
        if (r.clashing.length) {
            problems.push(`${r.label} has untracked files that the incoming commits also add (${r.clashing.join(', ')}), so the next git pull will abort ("untracked working tree files would be overwritten"). Nothing is deleted automatically: move or delete them on the server, then pull`);
        }
    };
    describe(module, (t) => (t.every((e) => /package-lock\.json|npm-shrinkwrap\.json$/.test(e))
        ? 'The next Update of this module restores the lockfile by itself (the discarded change is saved under backups/modules)'
        : 'The app does not touch these: commit, stash or discard them on the server'));
    describe(core, (t) => (t.every((e) => /\.gitignore$/.test(e))
        ? 'The module ignore lines in .gitignore are moved to .git/info/exclude and the file is restored at the next backend restart; anything else in it stays for a person to commit or discard'
        : 'The app does not touch these: commit, stash or discard them on the server'));
    const harmlessCount = (module ? module.harmless.length : 0) + core.harmless.length;
    return {
        clean: problems.length === 0,
        module, core,
        message: problems.length
            ? `Git check: ${problems.join('. ')}.`
            : `Git check: nothing can block the next git pull (module folder and core checkout have no modified tracked files${harmlessCount ? `; ${harmlessCount} untracked path(s) are not in the way` : ''}).`
    };
}

module.exports = {
    installModuleDependencies, runNpm, excludeModuleInCore, excludeInstalledModules, repairCoreGitignore, incomingAdditions, CLAUDE_BACKUP_PATTERNS, repairModuleFolder, checkGitClean,
    porcelain, addExclude, LOCKFILES
};
