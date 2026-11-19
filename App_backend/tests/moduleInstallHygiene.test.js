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
        expect(r.message).toMatch(/module folder has uncommitted changes \(M package-lock\.json\)/);
        expect(r.message).toMatch(/core's checkout has uncommitted changes \(M a\)/);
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
