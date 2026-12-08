// A failed module update must be retryable. Reproduces production (24/11): Update all pulled a module, `npm ci` failed and
// the frontend build failed; the next Update all counted only new upstream commits and said "Every installed module is
// already up to date". Real routes, real git repos, a real offline `npm ci` (local tarballs); only auth, the registry,
// the database provisioner, the build itself and the restart are stand-ins.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const mockEnv = { modules: [], load: {}, root: null, health: null, job: null, npmFails: false, buildCode: 0, builds: 0, exits: 0, dbCreds: true, installs: [] };

jest.mock('../src/core/middleware/auth', () => ({ authenticateToken: (req, res, next) => next(), checkRole: () => (req, res, next) => next() }));
jest.mock('../src/core/config/database', () => ({ query: jest.fn(), getConnection: jest.fn(), end: async () => {} }));
jest.mock('../src/core/services/moduleRegistry', () => ({ getModules: () => mockEnv.modules, registerModule: () => {}, setPublicRoutes: () => {}, setQueryTokenRoutes: () => {} }));
jest.mock('../src/core/services/moduleLoader', () => ({ modulesDir: () => mockEnv.root, getLoadState: (id) => mockEnv.load[id] || null }));
jest.mock('../src/core/services/moduleDatabaseProvisioner', () => ({
    ensureModuleDatabase: async () => ({ provisioned: false, backupFile: 'x.sql.gz', schemaSummary: { columnsAdded: [], columnsSkipped: [], errors: [] } }),
    backupModuleDatabase: async () => ({ backupFile: null }), resetModuleDatabase: async () => ({}),
    backupsDir: () => require('os').tmpdir(), readModuleDbCredentials: () => (mockEnv.dbCreds ? { host: 'h' } : null)
}));
jest.mock('../src/core/services/moduleInstallHygiene', () => {
    const real = jest.requireActual('../src/core/services/moduleInstallHygiene');
    return {
        ...real,
        repairCoreGitignore: () => ({ repaired: false }), excludeModuleInCore: () => [], checkGitClean: () => ({ clean: true, message: '' }),
        installModuleDependencies: (dir) => {
            mockEnv.installs.push(require('path').basename(dir));
            if (mockEnv.npmFails) {   // what a failed `npm ci` leaves behind: node_modules already removed, nothing installed
                require('fs').rmSync(require('path').join(dir, 'node_modules'), { recursive: true, force: true });
                throw new Error('npm ci failed (npm ERR! gyp ERR!) and so did npm install');
            }
            return real.installModuleDependencies(dir);
        }
    };
});
jest.mock('../src/core/services/moduleHealth', () => {
    const real = jest.requireActual('../src/core/services/moduleHealth');
    return { ...real, getModuleHealth: () => mockEnv.health };
});
jest.mock('../src/core/services/moduleFinalizeJob', () => {
    const real = jest.requireActual('../src/core/services/moduleFinalizeJob');
    // the route compares with this checkout's own App_frontend/build: here the test's site
    return { ...real, getFinalizeJob: () => mockEnv.job, sourceNewerThanBuild: (dir) => real.sourceNewerThanBuild(dir, mockEnv.front) };
});

const express = require('express');
const request = require('supertest');
const { createModuleHealth, dependencyProblem, headOf } = jest.requireActual('../src/core/services/moduleHealth');
const { createFinalizeJob } = jest.requireActual('../src/core/services/moduleFinalizeJob');
const router = require('../src/core/setup/routes/modulesManagementRoutes');

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

jest.setTimeout(60000);

let top, core, front, work, app;

function tarball(dir, name, version) {
    const src = path.join(top, `src-${name}-${version}`);
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({ name, version }));
    fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true });
    execFileSync('npm', ['pack', '--pack-destination', path.join(dir, 'vendor')], { cwd: src, stdio: 'pipe' });
    return `file:vendor/${name}-${version}.tgz`;
}

function writeRelease(version, depVersion) {
    fs.writeFileSync(path.join(work, 'module.manifest.json'), JSON.stringify({ id: 'ai', label: 'AI', version }));
    fs.writeFileSync(path.join(work, 'package.json'), JSON.stringify({
        name: 'ai', version,
        dependencies: { 'fake-dep': tarball(work, 'fake-dep', depVersion) },
        devDependencies: { 'fake-dev': tarball(work, 'fake-dev', '1.0.0') },
        peerDependencies: { 'fake-peer': tarball(work, 'fake-peer', '1.0.0') }
    }));
    execFileSync('npm', ['install', '--package-lock-only', '--offline', '--no-audit', '--no-fund'], { cwd: work, stdio: 'pipe' });
    git(work, 'add', '-A'); git(work, 'commit', '-qm', version); git(work, 'push', '-q', 'origin', 'main');
}

function makeJob(stateDir) {
    return createFinalizeJob({
        stateFile: path.join(stateDir, 'job.json'), frontendDir: front, nodeEnv: 'production',
        runBuild: async () => {
            mockEnv.builds++;
            if (mockEnv.buildCode === 0) { fs.mkdirSync(path.join(front, 'build.next'), { recursive: true }); fs.writeFileSync(path.join(front, 'build.next', 'index.html'), 'new'); }
            return mockEnv.buildCode;
        },
        verifyBuild: () => null,   // the stand-in build writes index.html only
        supervisor: () => ({ supervised: true, unit: 'x.service' }), exit: () => { mockEnv.exits++; }, restartDelayMs: 0,
        buildHooks: {
            starting: () => mockEnv.health.buildStarting(['ai']),
            succeeded: (heads) => mockEnv.health.buildSucceeded(heads),
            failed: (_h, job, message) => mockEnv.health.buildFailed(job.modules ? job.modules.filter((m) => m.status !== 'failed').map((m) => m.id) : [job.moduleId], message)
        }
    });
}

async function settle() {
    for (let i = 0; i < 400 && mockEnv.job.isBusy() && mockEnv.job.get().status !== 'restarting'; i++) await sleep(25);
    await sleep(30);
    return mockEnv.job.get();
}
// what the real backend does when systemd brings it back: the job is finished, and the module is loaded from disk
function restartBackend(stateDir) {
    mockEnv.job = makeJob(stateDir);
    mockEnv.job.recoverAfterRestart();
    const dir = path.join(mockEnv.root, 'ai');
    const broken = dependencyProblem(dir);
    mockEnv.load.ai = { head: headOf(dir), error: broken ? 'Cannot find module \'fake-dep\'' : null };
    mockEnv.modules = broken ? [] : [{ id: 'ai', label: 'AI', version: JSON.parse(fs.readFileSync(path.join(dir, 'module.manifest.json'), 'utf8')).version, requires: [] }];
}

beforeAll(async () => {
    top = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-retry-'));
    core = path.join(top, 'core'); front = path.join(top, 'frontend'); mockEnv.front = front; work = path.join(top, 'work');
    mockEnv.root = core;
    fs.mkdirSync(core); fs.mkdirSync(path.join(front, 'build'), { recursive: true });
    const origin = path.join(top, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    fs.mkdirSync(work); execFileSync('git', ['init', '-q', '-b', 'main', work]);
    fs.writeFileSync(path.join(work, '.gitignore'), 'node_modules/\n');
    git(work, 'remote', 'add', 'origin', origin);
    writeRelease('1.0.0', '1.0.0');
    execFileSync('git', ['clone', '-q', origin, path.join(core, 'ai')]);
    mockEnv.health = createModuleHealth({
        stateFile: path.join(top, 'state.json'), frontendDir: front, moduleDirOf: (id) => path.join(core, id), production: true,
        loadState: (id) => mockEnv.load[id] || null, isRegistered: (id) => mockEnv.modules.some((m) => m.id === id),
        lastJob: () => mockEnv.job && mockEnv.job.get()
    });
    mockEnv.job = makeJob(top);
    require('../src/core/services/moduleInstallHygiene').installModuleDependencies(path.join(core, 'ai'));
    await sleep(1100);                                                  // reflog times are whole seconds
    fs.writeFileSync(path.join(front, 'build', 'index.html'), 'old');   // the live site, built after the install
    restartBackend(top);
    app = express(); app.use(express.json()); app.use('/m', router);
});
afterAll(() => fs.rmSync(top, { recursive: true, force: true }));

const preview = async () => (await request(app).get('/m/update-all/preview')).body;
const health = async () => (await request(app).get('/m/health')).body.modules;

test('a healthy module is up to date: a real npm ci (dev and peer packages omitted) is not mistaken for a broken one', async () => {
    expect(dependencyProblem(path.join(core, 'ai'))).toBeNull();
    expect(fs.existsSync(path.join(core, 'ai', 'node_modules', 'fake-dev'))).toBe(false);
    expect(fs.existsSync(path.join(core, 'ai', 'node_modules', 'fake-peer'))).toBe(false);
    expect(Object.keys(JSON.parse(fs.readFileSync(path.join(core, 'ai', 'package-lock.json'), 'utf8')).packages)).toContain('node_modules/fake-peer');
    expect(await health()).toEqual([]);
    const res = await request(app).post('/m/update-all');
    expect(res.body).toMatchObject({ job: null, updates: [], message: 'Every installed module is already up to date.' });
});

test('production sequence: pull works, npm ci fails, the build fails', async () => {
    await sleep(1100);
    writeRelease('1.1.0', '1.1.0');
    mockEnv.npmFails = true; mockEnv.buildCode = 1;
    const res = await request(app).post('/m/update-all');
    expect(res.body.job.status).toBe('updating');
    const job = await settle();
    expect(job.status).toBe('failed');
    expect(job.modules[0]).toMatchObject({ id: 'ai', status: 'failed', step: 'npm' });
    expect(mockEnv.exits).toBe(0);
    expect(git(path.join(core, 'ai'), 'rev-list', '--count', 'HEAD..@{u}').trim()).toBe('0');   // nothing left to pull
});

test('it is NOT "up to date" afterwards: the preview and the health list say why', async () => {
    const p = await preview();
    expect(p.updates).toHaveLength(1);
    expect(p.updates[0]).toMatchObject({ id: 'ai', behind: 0, retry: true });
    const codes = (await health())[0].reasons.map((r) => r.code);
    expect(codes).toEqual(['failed', 'deps', 'build', 'loaded']);
    console.log('reasons after the failed update:\n  ' + (await health())[0].reasons.map((r) => r.message).join('\n  '));
});

test('even with the recorded state gone (a job from before this fix), packages / build / loaded code still say so', async () => {
    const saved = fs.readFileSync(path.join(top, 'state.json'), 'utf8');
    const savedJob = mockEnv.job;
    fs.rmSync(path.join(top, 'state.json'));
    mockEnv.job = { get: () => null, isBusy: () => false };
    expect((await health())[0].reasons.map((r) => r.code)).toEqual(['deps', 'build', 'loaded']);
    mockEnv.job = savedJob;
    // and the old job file alone is enough to know it failed
    expect((await health())[0].reasons[0]).toMatchObject({ code: 'failed', message: expect.stringMatching(/npm/) });
    fs.writeFileSync(path.join(top, 'state.json'), saved);
});

test('a backend restart drops the broken module from the registry; it is still offered a retry', async () => {
    restartBackend(top);
    expect(mockEnv.modules).toEqual([]);
    const h = await health();
    expect(h[0]).toMatchObject({ id: 'ai', registered: false });
    expect(h[0].reasons.some((r) => /could not load it/.test(r.message))).toBe(true);
    expect((await preview()).updates.map((u) => u.id)).toEqual(['ai']);
});

test('retry that fails again: job failed, still listed', async () => {
    mockEnv.installs = [];
    await request(app).post('/m/update-all');
    const job = await settle();
    expect(mockEnv.installs).toEqual(['ai']);
    expect(job.status).toBe('failed');
    expect((await preview()).updates).toHaveLength(1);
});

test('retry with the cause fixed: install, build and restart run again although there is nothing to pull', async () => {
    mockEnv.npmFails = false; mockEnv.buildCode = 0; mockEnv.installs = [];
    const builds = mockEnv.builds;
    const res = await request(app).post('/m/update-all');
    expect(res.body.updates[0]).toMatchObject({ id: 'ai', behind: 0, retry: true });
    const job = await settle();
    expect(mockEnv.installs).toEqual(['ai']);
    expect(mockEnv.builds).toBe(builds + 1);
    expect(mockEnv.exits).toBe(1);
    expect(job.status).toBe('restarting');
    restartBackend(top);
    console.log('job log of the retry:\n  ' + mockEnv.job.get().log.join('\n  '));
    expect(await health()).toEqual([]);
    expect((await request(app).post('/m/update-all')).body.message).toBe('Every installed module is already up to date.');
});

test('only the build failed (packages fine): listed, rebuilt by the retry', async () => {
    await sleep(1100);
    writeRelease('1.2.0', '1.2.0');
    mockEnv.buildCode = 1;
    await request(app).post('/m/update-all');
    expect((await settle()).status).toBe('failed');
    expect((await health())[0].reasons.map((r) => r.code)).toEqual(['failed', 'build', 'loaded']);
    mockEnv.buildCode = 0;
    await request(app).post('/m/update-all');
    expect((await settle()).status).toBe('restarting');
    restartBackend(top);
    expect(await health()).toEqual([]);
});

test('the single Update of an unfinished module builds and restarts although git says "Already up to date"', async () => {
    mockEnv.load.ai = { head: '0000000000000000000000000000000000000000', error: null };   // built, never restarted
    expect((await health())[0].reasons.map((r) => r.code)).toEqual(['loaded']);
    const builds = mockEnv.builds;
    const res = await request(app).post('/m/ai/update');
    expect(res.body.job).toBeTruthy();
    await settle();
    expect(mockEnv.builds).toBe(builds + 1);
    restartBackend(top);
    const again = await request(app).post('/m/ai/update');
    expect(again.body.message).toMatch(/already up to date/);
    expect(again.body.job).toBeUndefined();
});

test('packages behind the lockfile (right names, old version) are detected', async () => {
    const dir = path.join(core, 'ai');
    const file = path.join(dir, 'node_modules', 'fake-dep', 'package.json');
    fs.writeFileSync(file, JSON.stringify({ name: 'fake-dep', version: '1.0.0' }));
    mockEnv.health.forget('ai');
    expect(dependencyProblem(dir)).toMatch(/fake-dep is 1\.0\.0, the lockfile says 1\.2\.0/);
});

test('a manual `npm run build` made after the code arrived counts: no false "build behind"', async () => {
    mockEnv.job = { get: () => null, isBusy: () => false };
    mockEnv.health.forget('ai');
    const dir = path.join(core, 'ai');
    require('../src/core/services/moduleInstallHygiene').installModuleDependencies(dir);
    await sleep(1100);
    fs.writeFileSync(path.join(front, 'build', 'index.html'), 'manual');
    expect(await health()).toEqual([]);
});

// The module's history is replaced on origin (a force-push): `git pull` alone would answer "divergent branches".
async function replaceHistory(version, depVersion) {
    await sleep(1100);
    git(work, 'checkout', '-q', '--orphan', `clean-${version}`);
    git(work, 'add', '-A'); git(work, 'commit', '-qm', 'history replaced');
    git(work, 'branch', '-qM', 'main');
    git(work, 'push', '-qf', 'origin', 'main');
    writeRelease(version, depVersion);
}

test('Update all after a force-push: the module is reset to origin, built and restarted', async () => {
    mockEnv.job = makeJob(top);
    mockEnv.npmFails = false; mockEnv.buildCode = 0;
    restartBackend(top);
    await replaceHistory('2.0.0', '2.0.0');
    const builds = mockEnv.builds;
    await request(app).post('/m/update-all');
    const job = await settle();
    expect(job.status).toBe('restarting');
    expect(job.log.join('\n')).toMatch(/ai: The folder and origin\/main had diverged .* refs\/mff-backup\//);
    expect(mockEnv.builds).toBe(builds + 1);
    expect(git(path.join(core, 'ai'), 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'HEAD'));
    restartBackend(top);
    expect(await health()).toEqual([]);
});

test('single Update after a force-push, and with a local change in the way', async () => {
    mockEnv.job = makeJob(top);
    mockEnv.npmFails = false; mockEnv.buildCode = 0;
    restartBackend(top);
    await replaceHistory('2.1.0', '2.1.0');
    const manifest = path.join(core, 'ai', 'module.manifest.json');
    const was = fs.readFileSync(manifest, 'utf8');
    fs.writeFileSync(manifest, `${was}\n`);
    const refused = await request(app).post('/m/ai/update');
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/local changes .*module\.manifest\.json/);
    fs.writeFileSync(manifest, was);
    const done = await request(app).post('/m/ai/update');
    expect(done.status).toBe(200);
    expect(done.body.message).toMatch(/had diverged/);
    expect((await settle()).status).toBe('restarting');
});
