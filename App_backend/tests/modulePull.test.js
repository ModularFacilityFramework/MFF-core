// Updating a module's checkout, with real git: a fast-forward, and a remote whose history was replaced (force-push).
require('./testEnv').ensureTestEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { pullModule } = require('../src/core/services/modulePull');

jest.setTimeout(30000);

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const put = (dir, file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const commit = (dir, message) => { git(dir, 'add', '-A', '-f'); git(dir, 'commit', '-qm', message); };

let top, work, clone;

// Replaces everything on origin with one new commit holding `files`, like a cleaned-up history.
function forcePush(files) {
    git(work, 'checkout', '-q', '--orphan', 'clean');
    git(work, 'rm', '-qrf', '.');
    for (const [file, text] of Object.entries(files)) put(work, file, text);
    commit(work, 'rewritten');
    git(work, 'branch', '-qM', 'main');
    git(work, 'push', '-qf', 'origin', 'main');
}

beforeEach(() => {
    top = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-pull-'));
    const origin = path.join(top, 'origin.git');
    work = path.join(top, 'work');
    clone = path.join(top, 'clone');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    execFileSync('git', ['init', '-q', '-b', 'main', work]);
    git(work, 'remote', 'add', 'origin', origin);
    put(work, '.gitignore', '*.local\n');
    put(work, 'code.js', 'one\n');
    commit(work, 'one');
    git(work, 'push', '-q', 'origin', 'main');
    execFileSync('git', ['clone', '-q', origin, clone]);
});
afterEach(() => fs.rmSync(top, { recursive: true, force: true }));

test('nothing new, then an ordinary new commit', async () => {
    expect(await pullModule(clone)).toMatchObject({ ok: true, output: 'Already up to date.', reset: null });
    put(work, 'code.js', 'two\n'); commit(work, 'two'); git(work, 'push', '-q', 'origin', 'main');
    const r = await pullModule(clone);
    expect(r).toMatchObject({ ok: true, reset: null });
    expect(r.after).not.toBe(r.before);
    expect(read(clone, 'code.js')).toBe('two\n');
});

test('history replaced on origin: reset to it, the old position kept, files git does not track left alone', async () => {
    const before = git(clone, 'rev-parse', 'HEAD');
    put(clone, 'settings.local', 'mine\n');
    put(clone, 'notes.txt', 'mine\n');
    forcePush({ '.gitignore': '*.local\n', 'code.js': 'clean\n' });
    expect(() => git(clone, 'pull', '-q')).toThrow();   // what the updater did before
    const r = await pullModule(clone);
    expect(r.ok).toBe(true);
    expect(r.reset).toMatchObject({ branch: 'origin/main', setAside: 1 });
    expect(r.output).toMatch(/had diverged .* kept as refs\/mff-backup\//);
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'HEAD'));
    expect(git(clone, 'rev-parse', r.reset.backupRef)).toBe(before);
    expect(read(clone, 'code.js')).toBe('clean\n');
    expect([read(clone, 'settings.local'), read(clone, 'notes.txt')]).toEqual(['mine\n', 'mine\n']);
    expect(await pullModule(clone)).toMatchObject({ ok: true, output: 'Already up to date.' });
});

test('only the commit messages were rewritten on origin (same files, new hashes): Update moves to them, nothing of the folder changes', async () => {
    put(work, 'code.js', 'two\n'); commit(work, 'two\n\nCo-Authored-By: Someone <someone@example.org>'); git(work, 'push', '-q', 'origin', 'main');
    await pullModule(clone);
    const before = git(clone, 'rev-parse', 'HEAD');
    put(clone, 'node_modules/dep/index.js', 'built here\n');         // ignored by the module's own .gitignore in real life; untracked here
    git(work, 'tag', 'v1');
    execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'filter-branch', '-f', '--msg-filter', "grep -v '^Co-Authored-By' || true", '--tag-name-filter', 'cat', '--', '--all'],
        { env: { ...process.env, FILTER_BRANCH_SQUELCH_WARNING: '1' }, stdio: 'ignore' });
    git(work, 'push', '-qf', 'origin', 'main');
    expect(git(work, 'rev-parse', 'HEAD')).not.toBe(before);
    expect(() => git(clone, 'pull', '-q')).toThrow();                 // a plain pull cannot do it
    const r = await pullModule(clone);
    expect(r).toMatchObject({ ok: true, reset: { branch: 'origin/main', setAside: 1 } });
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'HEAD'));
    expect(git(clone, 'diff', before, 'HEAD')).toBe('');              // the same files
    expect(git(clone, 'log', '-1', '--format=%B')).not.toMatch(/Co-Authored-By/);
    expect(git(clone, 'rev-parse', r.reset.backupRef)).toBe(before);
    expect(read(clone, 'node_modules/dep/index.js')).toBe('built here\n');
    expect(await pullModule(clone)).toMatchObject({ ok: true, output: 'Already up to date.' });
});

test('history replaced and a tracked file edited here: refused by name, nothing touched', async () => {
    const before = git(clone, 'rev-parse', 'HEAD');
    put(clone, 'code.js', 'edited on the server\n');
    forcePush({ 'code.js': 'clean\n' });
    const r = await pullModule(clone);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/local changes .*: code\.js\./);
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(before);
    expect(read(clone, 'code.js')).toBe('edited on the server\n');
});

test('history replaced and an untracked or ignored file in the way: refused by name', async () => {
    put(clone, 'extra/new.js', 'mine\n');
    put(clone, 'secret.local', 'mine\n');
    forcePush({ 'code.js': 'clean\n', 'extra/new.js': 'theirs\n', 'secret.local': 'theirs\n' });
    const r = await pullModule(clone);
    expect(r.ok).toBe(false);
    expect(r.error).toContain('extra/new.js');
    expect(r.error).toContain('secret.local');
    expect([read(clone, 'extra/new.js'), read(clone, 'secret.local')]).toEqual(['mine\n', 'mine\n']);
});

test('a commit that exists only here is kept under the backup ref', async () => {
    put(clone, 'local.js', 'a local commit\n'); commit(clone, 'local');
    const mine = git(clone, 'rev-parse', 'HEAD');
    expect(await pullModule(clone)).toMatchObject({ ok: true, output: 'Already up to date.' });   // origin has nothing new
    put(work, 'code.js', 'two\n'); commit(work, 'two'); git(work, 'push', '-q', 'origin', 'main');
    const r = await pullModule(clone);
    expect(r.ok).toBe(true);
    expect(git(clone, 'show', `${r.reset.backupRef}:local.js`)).toBe('a local commit');
    expect(git(clone, 'rev-parse', r.reset.backupRef)).toBe(mine);
});

test('an unreachable remote is an error, not a reset', async () => {
    git(clone, 'remote', 'set-url', 'origin', path.join(top, 'gone.git'));
    const r = await pullModule(clone);
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/git fetch failed/) });
});
