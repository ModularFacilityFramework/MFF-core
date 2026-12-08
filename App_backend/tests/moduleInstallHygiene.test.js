// Module Install/Update must never leave a tracked file modified (it makes the next `git pull` abort). These
// tests use real git and real npm in temp folders: the production failures were a package-lock.json rewritten by
// `npm install` and a line appended to core's tracked .gitignore.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const hygiene = require('../src/core/services/moduleInstallHygiene');

const tmp = [];
function mkdir(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); tmp.push(d); return d; }
function sh(cwd, cmd, args) {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
}
function initRepo(dir) {
    sh(dir, 'git', ['init', '-q']);
    sh(dir, 'git', ['config', 'user.email', 't@example.org']);
    sh(dir, 'git', ['config', 'user.name', 'T']);
}
function commitAll(dir, msg = 'c') { sh(dir, 'git', ['add', '-A']); sh(dir, 'git', ['commit', '-q', '-m', msg]); }
const status = (dir) => sh(dir, 'git', ['status', '--porcelain']).trim();
afterAll(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });

// A module with NO dependencies and an old (lockfileVersion 1) lock: offline-safe, and exactly the case where a
// plain `npm install` rewrites the tracked lock while `npm ci` does not.
function makeModule() {
    const dir = mkdir('mff-mod-');
    initRepo(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'm', version: '1.0.0', dependencies: {} }, null, 2));
    fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name: 'm', version: '1.0.0', lockfileVersion: 1, requires: true, dependencies: {} }, null, 2));
    fs.writeFileSync(path.join(dir, '.gitignore'), '');
    commitAll(dir);
    return dir;
}

describe('npm step never dirties the module checkout', () => {
    test('the old `npm install` DID rewrite the tracked lockfile (the production bug)', () => {
        const dir = makeModule();
        sh(dir, 'npm', ['install', '--omit=dev', '--omit=peer', '--no-audit', '--no-fund']);
        expect(status(dir)).toMatch(/package-lock\.json/);
    });
    test('with an npm that does not block, installModuleDependencies returns a promise with the same answer', async () => {
        const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'mff-npm-'));
        fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
        const seen = [];
        const result = hygiene.installModuleDependencies(dir, { run: async (args) => { seen.push(args[0]); return { status: args[0] === 'ci' ? 1 : 0, stderr: 'npm ERR! out of date' }; } });
        expect(typeof result.then).toBe('function');
        await expect(result).resolves.toMatchObject({ mode: 'install-no-lock' });
        expect(seen).toEqual(['ci', 'install']);
        await expect(hygiene.installModuleDependencies(dir, { run: async () => ({ status: 1, stderr: 'boom' }) })).rejects.toThrow(/boom/);
        await expect(hygiene.runNpm(['--version'], dir)).resolves.toMatchObject({ status: 0 });
    });

    test('installModuleDependencies uses npm ci with the committed lockfile and leaves the checkout clean', () => {
        const dir = makeModule();
        const r = hygiene.installModuleDependencies(dir);
        expect(r).toEqual({ mode: 'ci', warning: null });
        hygiene.repairModuleFolder(dir);               // adds node_modules to .git/info/exclude if the module lacks it
        expect(status(dir)).toBe('');
    });
    test('a lockfile that does not match package.json falls back to install --no-package-lock, with a warning, still clean', () => {
        const dir = makeModule();
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'm', version: '1.0.0', dependencies: { 'left-pad-not-in-lock': '1.0.0' } }));
        sh(dir, 'git', ['commit', '-qam', 'drift']);
        const calls = [];
        const r = hygiene.installModuleDependencies(dir, {
            run: (args) => { calls.push(args[0]); return args[0] === 'ci' ? { status: 1, stderr: 'npm ERR! package.json and package-lock.json are not in sync' } : { status: 0 }; }
        });
        expect(calls).toEqual(['ci', 'install']);
        expect(r.mode).toBe('install-no-lock');
        expect(r.warning).toMatch(/does not match/);
    });
    test('no lockfile: install --no-package-lock (never creates one), with a warning', () => {
        const dir = mkdir('mff-nolock-');
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0' }));
        const seen = [];
        const r = hygiene.installModuleDependencies(dir, { run: (args) => { seen.push(args); return { status: 0 }; } });
        expect(seen[0]).toEqual(expect.arrayContaining(['install', '--no-package-lock', '--omit=dev', '--omit=peer']));
        expect(r.warning).toMatch(/no package-lock/);
    });
    test('both installs failing is an error', () => {
        const dir = makeModule();
        expect(() => hygiene.installModuleDependencies(dir, { run: () => ({ status: 1, stderr: 'boom' }) })).toThrow(/boom/);
    });
});

describe('repairModuleFolder recovers a checkout already dirtied by an old install', () => {
    test('restores only the lockfile, saves what it discards, leaves a clean checkout', () => {
        const dir = makeModule();
        sh(dir, 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund']);       // dirties package-lock.json
        expect(status(dir)).toMatch(/package-lock\.json/);
        const backup = mkdir('mff-bk-');
        const r = hygiene.repairModuleFolder(dir, { backupDir: backup, now: () => 123 });
        expect(r.restored).toEqual(['package-lock.json']);
        expect(r.blocking).toEqual([]);
        expect(fs.readdirSync(backup)).toEqual(['discarded-package-lock.json-123.patch']);
        expect(fs.readFileSync(path.join(backup, 'discarded-package-lock.json-123.patch'), 'utf8')).toMatch(/lockfileVersion/);
        expect(status(dir)).toBe('');
    });
    test('a file a person edited is never discarded - it is reported as blocking', () => {
        const dir = makeModule();
        fs.writeFileSync(path.join(dir, 'README.md'), 'mine');
        sh(dir, 'git', ['add', 'README.md']); sh(dir, 'git', ['commit', '-qm', 'readme']);
        fs.writeFileSync(path.join(dir, 'README.md'), 'edited by a person');
        const r = hygiene.repairModuleFolder(dir, {});
        expect(r.blocking).toEqual(['README.md']);
        expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toBe('edited by a person');
    });
    test('node_modules can never show up as untracked, even if the module forgot to ignore it', () => {
        const dir = makeModule();
        fs.mkdirSync(path.join(dir, 'node_modules/x'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'node_modules/x/i.js'), '1');
        expect(status(dir)).toMatch(/node_modules/);
        hygiene.repairModuleFolder(dir, {});
        expect(status(dir)).toBe('');
    });
    test('a pull succeeds after the repair, where it aborted before', () => {
        const upstream = makeModule();
        const clone = mkdir('mff-clone-');
        fs.rmSync(clone, { recursive: true, force: true });
        sh(os.tmpdir(), 'git', ['clone', '-q', upstream, clone]);
        // upstream changes the lockfile (a module release)
        const lock = JSON.parse(fs.readFileSync(path.join(upstream, 'package-lock.json'), 'utf8')); lock.version = '2.0.0';
        fs.writeFileSync(path.join(upstream, 'package-lock.json'), JSON.stringify(lock, null, 2));
        sh(upstream, 'git', ['commit', '-qam', 'release']);
        // the clone was dirtied by an old `npm install`
        sh(clone, 'npm', ['install', '--omit=dev', '--no-audit', '--no-fund']);
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).not.toBe(0);
        hygiene.repairModuleFolder(clone, {});
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).toBe(0);
        expect(status(clone)).toBe('');
    });
});

describe('core: module ignore rules never edit the tracked .gitignore', () => {
    function makeCore() {
        const dir = mkdir('mff-core-');
        initRepo(dir);
        fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n# Installed modules\nApp_frontend/src/core/*/module.manifest.json\n');
        fs.mkdirSync(path.join(dir, 'App_frontend/src/core/setup'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'App_frontend/src/core/setup/a.js'), '1');
        commitAll(dir);
        return dir;
    }
    function addModuleCheckout(core, id) {
        const m = path.join(core, 'App_frontend/src/core', id);
        fs.mkdirSync(m, { recursive: true });
        initRepo(m);
        fs.writeFileSync(path.join(m, 'x.js'), '1');
        commitAll(m);
        return m;
    }
    test('without the rule a module checkout shows up in core; excludeModuleInCore hides it and .gitignore is untouched', () => {
        const core = makeCore();
        addModuleCheckout(core, 'finance');
        expect(status(core)).toMatch(/App_frontend\/src\/core\/finance/);
        expect(hygiene.excludeModuleInCore(core, 'finance')).toEqual(['App_frontend/src/core/finance/']);
        expect(status(core)).toBe('');
        expect(hygiene.excludeModuleInCore(core, 'finance')).toEqual([]);     // idempotent
        expect(sh(core, 'git', ['diff', '--stat', '--', '.gitignore'])).toBe('');
    });
    test('repairCoreGitignore: lines an old install appended move to .git/info/exclude and the file is restored', () => {
        const core = makeCore();
        addModuleCheckout(core, 'finance'); addModuleCheckout(core, 'slurm');
        fs.appendFileSync(path.join(core, '.gitignore'), 'App_frontend/src/core/finance/\nApp_frontend/src/core/slurm/\n');
        expect(status(core)).toMatch(/\.gitignore/);
        const r = hygiene.repairCoreGitignore(core);
        expect(r).toEqual({ repaired: true, moved: ['App_frontend/src/core/finance/', 'App_frontend/src/core/slurm/'] });
        expect(status(core)).toBe('');          // .gitignore restored AND both modules still ignored
        expect(hygiene.repairCoreGitignore(core).repaired).toBe(false);          // idempotent
    });
    test('repairCoreGitignore leaves a .gitignore that a person edited alone', () => {
        const core = makeCore();
        fs.appendFileSync(path.join(core, '.gitignore'), 'App_frontend/src/core/finance/\nmy-own-rule/\n');
        const before = fs.readFileSync(path.join(core, '.gitignore'), 'utf8');
        const r = hygiene.repairCoreGitignore(core);
        expect(r.repaired).toBe(false);
        expect(fs.readFileSync(path.join(core, '.gitignore'), 'utf8')).toBe(before);
    });
    test('a core pull of a changed .gitignore works after the repair (it aborted when the line was appended)', () => {
        const upstream = makeCore();
        const clone = mkdir('mff-corecl-'); fs.rmSync(clone, { recursive: true, force: true });
        sh(os.tmpdir(), 'git', ['clone', '-q', upstream, clone]);
        sh(clone, 'git', ['config', 'user.email', 't@example.org']); sh(clone, 'git', ['config', 'user.name', 'T']);
        fs.appendFileSync(path.join(upstream, '.gitignore'), '*.tmp\n'); sh(upstream, 'git', ['commit', '-qam', 'ignore tmp']);
        fs.appendFileSync(path.join(clone, '.gitignore'), 'App_frontend/src/core/finance/\n');
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).not.toBe(0);
        hygiene.repairCoreGitignore(clone);
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).toBe(0);
    });
});

describe('checkGitClean', () => {
    test('clean module + clean core is reported clean, silently', () => {
        const core = mkdir('mff-c1-'); initRepo(core); fs.writeFileSync(path.join(core, 'a'), '1'); commitAll(core);
        const mod = makeModule();
        const r = hygiene.checkGitClean({ repoRoot: core, moduleDir: mod });
        expect(r.clean).toBe(true);
        expect(r.module.entries).toEqual([]);
    });
    test('a dirty module folder and a dirty core are named, with the files', () => {
        const core = mkdir('mff-c2-'); initRepo(core); fs.writeFileSync(path.join(core, 'a'), '1'); commitAll(core);
        fs.writeFileSync(path.join(core, 'a'), '2');
        const mod = makeModule();
        fs.writeFileSync(path.join(mod, 'package-lock.json'), '{}');
        const r = hygiene.checkGitClean({ repoRoot: core, moduleDir: mod });
        expect(r.clean).toBe(false);
        expect(r.module.entries).toEqual(['M package-lock.json']);
        expect(r.core.entries).toEqual(['M a']);
        expect(r.message).toMatch(/the module folder has modified tracked files \(M package-lock\.json\).*next Update of this module restores the lockfile/);
        expect(r.message).toMatch(/core's checkout has modified tracked files \(M a\).*commit, stash or discard them on the server/);
    });
    test('something that is not a git checkout is "not checked", never an error', () => {
        const dir = mkdir('mff-nogit-');
        const r = hygiene.checkGitClean({ repoRoot: dir, moduleDir: null });
        expect(r.core.checked).toBe(false);
        expect(r.clean).toBe(true);
    });
});

describe('the finalize job records the git check in its result', () => {
    test('gitCheck lands on the job state and its log; a throwing check never fails the job', async () => {
        const { createFinalizeJob } = require('../src/core/services/moduleFinalizeJob');
        const stateFile = path.join(mkdir('mff-job-'), 'job.json');
        const mk = (gitCheck) => createFinalizeJob({
            stateFile, nodeEnv: 'development', gitCheck,
            supervisor: () => ({ supervised: false, reason: 'test' }), exit: () => {}
        });
        const check = { clean: false, message: 'Git check: the module folder has uncommitted changes (M package-lock.json), so the next Update\'s git pull can abort. Fix this before the next pull.' };
        const job = mk(() => check);
        job.start({ action: 'update', moduleId: 'finance' });
        await new Promise((r) => setTimeout(r, 30));
        const got = job.get();
        expect(got.gitCheck).toEqual(check);
        expect(got.log.join('\n')).toContain('Git check:');
        const job2 = mk(() => { throw new Error('nope'); });
        job2.start({ action: 'update', moduleId: 'finance' });
        await new Promise((r) => setTimeout(r, 30));
        expect(job2.get().status).toBe('needs_manual_restart');
    });
});


// ---- core's checkout: what is hidden at startup, and what the git check warns about -------------------------------
function makeCoreRepo() {
    const dir = mkdir('mff-corex-');
    initRepo(dir);
    fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'rules\n');
    fs.mkdirSync(path.join(dir, 'App_frontend/src/core/setup'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'App_frontend/src/core/setup/a.js'), '1');
    commitAll(dir);
    return dir;
}
const put = (dir, rel, text = 'x') => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const MODULES = ['abcfold', 'alphapulldown', 'cryoem', 'slurm', 'xchem'];
const coreCloneOf = (upstream) => {
    const clone = mkdir('mff-corecl2-'); fs.rmSync(clone, { recursive: true, force: true });
    sh(os.tmpdir(), 'git', ['clone', '-q', upstream, clone]);
    sh(clone, 'git', ['config', 'user.email', 't@example.org']); sh(clone, 'git', ['config', 'user.name', 'T']);
    return clone;
};

describe('excludeInstalledModules (backend start)', () => {
    const modulesDir = (core) => path.join(core, 'App_frontend/src/core');
    function dirtyProductionLike() {
        const core = makeCoreRepo();
        for (const m of MODULES) { put(core, `App_frontend/src/core/${m}/x.js`); put(core, `App_frontend/src/core/${m}/module.manifest.json`, '{}'); }
        put(core, 'CLAUDE.md.bak-20261113', 'old');
        put(core, '.claude/settings.json.bak-20261113', 'old');
        return core;
    }
    test('every installed module folder and the Claude backups stop showing as untracked; core\'s own folders are never hidden', () => {
        const core = dirtyProductionLike();
        expect(status(core)).toMatch(/abcfold/); expect(status(core)).toMatch(/CLAUDE\.md\.bak-20261113/);
        const r = hygiene.excludeInstalledModules(core, modulesDir(core));
        expect(r.modules.sort()).toEqual(MODULES);
        expect(status(core)).toBe('');
        expect(isIgnoredHere(core, 'App_frontend/src/core/setup/a.js')).toBe(false);
        expect(isIgnoredHere(core, '.claude/settings.json.bak-20261113')).toBe(true);
    });
    test('a real edit to the tracked CLAUDE.md is still reported (only the .bak-* files are hidden)', () => {
        const core = dirtyProductionLike();
        hygiene.excludeInstalledModules(core, modulesDir(core));
        fs.appendFileSync(path.join(core, 'CLAUDE.md'), 'edited\n');
        expect(status(core)).toBe('M CLAUDE.md');
    });
    test('idempotent, and a module installed later is picked up at the next start', () => {
        const core = dirtyProductionLike();
        hygiene.excludeInstalledModules(core, modulesDir(core));
        expect(hygiene.excludeInstalledModules(core, modulesDir(core))).toEqual({ modules: [], patterns: [] });
        put(core, 'App_frontend/src/core/finance/x.js');
        expect(hygiene.excludeInstalledModules(core, modulesDir(core)).modules).toEqual(['finance']);
        expect(status(core)).toBe('');
    });
    test('not a git checkout, or no modules folder: does nothing, never throws', () => {
        expect(hygiene.excludeInstalledModules(mkdir('mff-nogit2-'), '/nonexistent')).toEqual({ modules: [], patterns: [] });
    });
});
function isIgnoredHere(dir, rel) { return spawnSync('git', ['check-ignore', '-q', rel], { cwd: dir }).status === 0; }

describe('checkGitClean only warns about what can really stop a pull', () => {
    test('untracked files that the incoming commits do not add are NOT a warning', () => {
        const upstream = makeCoreRepo(); const clone = coreCloneOf(upstream);
        for (const m of MODULES) put(clone, `App_frontend/src/core/${m}/x.js`);
        put(clone, 'CLAUDE.md.bak-20261113');
        const r = hygiene.checkGitClean({ repoRoot: clone, moduleDir: null });
        expect(r.clean).toBe(true);
        expect(r.core.incomingKnown).toBe(true);
        expect(r.core.harmless.length).toBe(MODULES.length + 1);
        expect(r.message).toMatch(/nothing can block the next git pull/);
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).toBe(0);   // and it really does not
    });
    test('an untracked file the incoming commit adds IS a warning, naming the file and saying nothing is deleted', () => {
        const upstream = makeCoreRepo(); const clone = coreCloneOf(upstream);
        put(upstream, 'docs/new.md', 'from upstream'); commitAll(upstream, 'adds docs/new.md');
        put(clone, 'docs/new.md', 'local copy'); put(clone, 'unrelated.txt');
        const r = hygiene.checkGitClean({ repoRoot: clone, moduleDir: null });
        expect(r.clean).toBe(false);
        expect(r.core.clashing).toEqual(['docs/new.md']);
        expect(r.core.harmless).toEqual(['unrelated.txt']);   // docs/ itself clashes, so only the other file is harmless
        expect(r.message).toMatch(/untracked files that the incoming commits also add \(docs\/new\.md\).*Nothing is deleted automatically/);
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).not.toBe(0);   // the warning is true
    });
    test('an untracked FOLDER: only an incoming file that really exists locally is a clash; a folder sharing only a name is harmless', () => {
        const upstream = makeCoreRepo(); const clone = coreCloneOf(upstream);
        put(upstream, 'tools/run.sh', 'up'); commitAll(upstream, 'adds tools/run.sh');
        put(clone, 'tools/other.sh');
        let r = hygiene.checkGitClean({ repoRoot: clone, moduleDir: null });
        expect(r.clean).toBe(true);
        expect(spawnSync('git', ['pull'], { cwd: clone, encoding: 'utf8' }).status).toBe(0);
        const upstream2 = makeCoreRepo(); const clone2 = coreCloneOf(upstream2);
        put(upstream2, 'tools/run.sh', 'up'); commitAll(upstream2, 'adds tools/run.sh');
        put(clone2, 'tools/run.sh', 'local'); put(clone2, 'tools/other.sh');
        r = hygiene.checkGitClean({ repoRoot: clone2, moduleDir: null });
        expect(r.core.clashing).toEqual(['tools/run.sh']);
        expect(r.clean).toBe(false);
        expect(spawnSync('git', ['pull'], { cwd: clone2, encoding: 'utf8' }).status).not.toBe(0);
    });
    test('a modified tracked file is a warning and says what the app will (not) do about it', () => {
        const upstream = makeCoreRepo(); const clone = coreCloneOf(upstream);
        fs.appendFileSync(path.join(clone, 'CLAUDE.md'), 'edit\n');
        let r = hygiene.checkGitClean({ repoRoot: clone, moduleDir: null });
        expect(r.clean).toBe(false);
        expect(r.message).toMatch(/core's checkout has modified tracked files \(M CLAUDE\.md\), so the next git pull can abort\. The app does not touch these: commit, stash or discard them on the server/);
        sh(clone, 'git', ['checkout', 'CLAUDE.md']);
        fs.appendFileSync(path.join(clone, '.gitignore'), 'App_frontend/src/core/finance/\n');
        r = hygiene.checkGitClean({ repoRoot: clone, moduleDir: null });
        expect(r.message).toMatch(/\.gitignore.*moved to \.git\/info\/exclude and the file is restored at the next backend restart/);
    });
    test('no upstream (cannot tell what is incoming): untracked files are not warned about', () => {
        const core = makeCoreRepo(); put(core, 'whatever.txt');
        const r = hygiene.checkGitClean({ repoRoot: core, moduleDir: null });
        expect(r.core.incomingKnown).toBe(false);
        expect(r.clean).toBe(true);
    });
});
