// Bringing a module's checkout up to its origin, for Update and Update all. Normally a fast-forward. When the history
// on origin was replaced (a force-push), the branches have diverged and `git pull` can only fail, so the checkout is
// moved to origin's branch instead - only when nothing in the folder would be overwritten, and after keeping the old
// position under refs/mff-backup/ (with any commit that existed only here).
const fs = require('fs');
const path = require('path');
const { defaultGit } = require('./moduleUpdateAll');
const { getLogger } = require('./logger');

const log = getLogger('modulePull');

const TIMEOUT_MS = 180000;
const NAMED = 10;

const names = (list) => list.slice(0, NAMED).join(', ') + (list.length > NAMED ? ` and ${list.length - NAMED} more` : '');
const nulList = (text) => String(text).split('\0').filter(Boolean);

// What moving to `target` would overwrite: changed tracked files, and files git does not track (ignored ones too -
// `reset --hard` replaces those without a word) that the target has under the same name.
async function localChanges(dir, target, run) {
    const status = await run(['status', '--porcelain', '--untracked-files=no']);
    const added = await run(['diff', '-z', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', target]);
    if (!status.ok || !added.ok) throw new Error(`git could not tell whether the folder has local changes: ${(status.stderr || added.stderr).trim()}`);
    const changed = status.stdout.split('\n').filter((l) => l.length > 3).map((l) => l.slice(3));
    const inTheWay = nulList(added.stdout).filter((file) => fs.existsSync(path.join(dir, file)));
    return [...new Set([...changed, ...inTheWay])];
}

// -> { ok: true, before, after, output, reset: null | { branch, backupRef, setAside } }
// -> { ok: false, error }
async function pullModule(dir, { git = defaultGit, now = () => new Date() } = {}) {
    const run = (args) => git(dir, args, TIMEOUT_MS);
    const failed = (what, r) => ({ ok: false, error: `${what} failed: ${String(r.stderr).trim().slice(0, 400)}` });

    const head = await run(['rev-parse', 'HEAD']);
    if (!head.ok) return failed('git rev-parse', head);
    const before = head.stdout.trim();
    const fetched = await run(['fetch', '--quiet']);
    if (!fetched.ok) return failed('git fetch', fetched);
    const upstream = await run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (!upstream.ok) return failed('git pull', { stderr: 'the checked-out branch does not follow a branch of origin' });
    const branch = upstream.stdout.trim();
    const counted = await run(['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    if (!counted.ok) return failed('git rev-list', counted);
    const [ahead, behind] = counted.stdout.trim().split(/\s+/).map(Number);

    if (!behind) return { ok: true, before, after: before, output: 'Already up to date.', reset: null };

    let reset = null;
    if (!ahead) {
        const merged = await run(['merge', '--ff-only', '@{u}']);
        if (!merged.ok) return failed('git pull', merged);
    } else {
        let changes;
        try { changes = await localChanges(dir, '@{u}', run); } catch (err) { return { ok: false, error: err.message }; }
        if (changes.length) {
            return {
                ok: false,
                error: `git pull failed: this folder and ${branch} have diverged, and it has local changes that updating would overwrite: ${names(changes)}. Move or commit them in ${dir}, then retry.`
            };
        }
        const stamp = now().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
        const backupRef = `refs/mff-backup/${stamp}-${before.slice(0, 7)}`;
        const kept = await run(['update-ref', backupRef, before]);
        if (!kept.ok) return failed('keeping the old position (git update-ref)', kept);
        const moved = await run(['reset', '--hard', '@{u}']);
        if (!moved.ok) return failed('git reset', moved);
        reset = { branch, backupRef, setAside: ahead };
        log.warn({ dir, before, ...reset }, describeReset(reset));
    }

    const now2 = await run(['rev-parse', 'HEAD']);
    if (!now2.ok) return failed('git rev-parse', now2);
    const after = now2.stdout.trim();
    return { ok: true, before, after, output: reset ? describeReset(reset) : `Updated ${before.slice(0, 7)} -> ${after.slice(0, 7)}.`, reset };
}

// One sentence for the job log and the Update answer.
function describeReset({ branch, backupRef, setAside }) {
    return `The folder and ${branch} had diverged (its history was replaced), so it was reset to ${branch}. The old position (${setAside} commit(s) not on ${branch}) is kept as ${backupRef}.`;
}

module.exports = { pullModule, describeReset };
