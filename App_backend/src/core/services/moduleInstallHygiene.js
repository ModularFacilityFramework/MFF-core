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
const { spawnSync } = require('child_process');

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

// How a module's dependencies get installed. Never writes a tracked file.
function installModuleDependencies(moduleDir, { run = (args, cwd) => spawnSync('npm', args, { cwd, encoding: 'utf8' }) } = {}) {
    // --omit=dev --omit=peer: only the runtime deps the module needs once embedded in mff-core (devDependencies are
    // the module's own harness tooling and would break core's build; peerDependencies - react, react-dom,
    // react-router-dom - must come from core's single copy, not a second one inside the module).
    const common = ['--omit=dev', '--omit=peer', '--no-audit', '--no-fund'];
    const hasLock = LOCKFILES.some((f) => fs.existsSync(path.join(moduleDir, f)));
    if (hasLock) {
        const ci = run(['ci', ...common], moduleDir);
        if (ci.status === 0) return { mode: 'ci', warning: null };
        const reason = String(ci.stderr || ci.stdout || 'npm ci failed').split('\n').find((l) => /ERR|error/i.test(l)) || 'npm ci failed';
        const fallback = run(['install', ...common, '--no-package-lock'], moduleDir);
        if (fallback.status !== 0) throw new Error(`npm ci failed (${reason.trim()}) and so did npm install: ${fallback.stderr}`);
        return {
            mode: 'install-no-lock',
            warning: `The module's package-lock.json does not match its package.json (${reason.trim()}); its dependencies were installed without the lockfile. Its maintainer should regenerate and commit the lockfile.`
        };
    }
    const result = run(['install', ...common, '--no-package-lock'], moduleDir);
    if (result.status !== 0) throw new Error(`npm install failed: ${result.stderr}`);
    return { mode: 'install-no-lock', warning: 'The module has no package-lock.json, so its dependency versions are not pinned. Its maintainer should commit one.' };
}

// What `git status --porcelain` says for the module folder and for core, with a plain-language message.
function checkGitClean({ repoRoot, moduleDir }) {
    const report = (dir) => {
        const s = porcelain(dir);
        return { checked: s.ok, clean: s.ok ? s.entries.length === 0 : null, entries: s.entries.map((e) => `${e.code.trim() || '?'} ${e.path}`), reason: s.reason || null };
    };
    const module = moduleDir ? report(moduleDir) : null;
    const core = report(repoRoot);
    const problems = [];
    if (module && module.checked && !module.clean) problems.push(`the module folder has uncommitted changes (${module.entries.join(', ')}), so the next Update's git pull can abort`);
    if (core.checked && !core.clean) problems.push(`core's checkout has uncommitted changes (${core.entries.join(', ')}), so the next git pull of core can abort`);
    return {
        clean: problems.length === 0,
        module, core,
        message: problems.length ? `Git check: ${problems.join('; ')}. Fix this before the next pull.` : 'Git check: module folder and core checkout are clean.'
    };
}

module.exports = {
    installModuleDependencies, excludeModuleInCore, repairCoreGitignore, repairModuleFolder, checkGitClean,
    porcelain, addExclude, LOCKFILES
};
