// Fetches a module's declared dependencies ("requires") from its own repo,
// before it's ever installed - lets Setup -> Preferences -> Modules show what a
// not-yet-installed module needs, and lets POST /:id/install refuse before
// touching disk if those needs aren't met.
const os = require('os');
const { normalizeParent } = require('./moduleParent');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // repo name -> { fetchedAt, requires, error } (keyed by repo: two repos may declare the same module id)

// Same "core is implicit, never declared" reasoning as moduleLoader.js's
// 'example' sentinel check - "core" can never be a real registry/getModules()
// id, so treating it as a real requirement would make it permanently
// unsatisfiable. Self-reference is meaningless (would be trivially satisfied
// once installed) and almost certainly a mistake, so it's dropped too, not
// treated as an error - a module shouldn't be unable to install over a typo.
function normalizeRequires(rawRequires, { selfId } = {}) {
    if (rawRequires === undefined || rawRequires === null) return [];
    if (!Array.isArray(rawRequires)) {
        throw new Error(`"requires" must be an array of module ids, got ${typeof rawRequires}`);
    }
    return rawRequires.filter((entry) => {
        if (typeof entry !== 'string' || entry.length === 0) return false;
        if (entry === 'core') return false;
        if (selfId && entry === selfId) return false;
        return true;
    });
}

// Shallow, single-branch clone into a throwaway temp dir - there's no
// server-side "fetch one file" primitive that can be assumed to work against
// an arbitrary module repo, so a minimal clone is the pragmatic option. Same
// git@github.com:... URL/auth already proven by Install's own real clone.
function fetchRemoteManifest(repoUrl, { timeoutMs = 15000 } = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-manifest-'));
    try {
        const result = spawnSync(
            'git',
            ['clone', '--depth', '1', '--no-tags', '--single-branch', repoUrl, tmpDir],
            { encoding: 'utf8', timeout: timeoutMs }
        );
        if (result.error) {
            throw new Error(result.error.message);
        }
        if (result.status !== 0) {
            throw new Error(result.stderr || 'git clone failed');
        }
        const manifestPath = path.join(tmpDir, 'module.manifest.json');
        if (!fs.existsSync(manifestPath)) {
            throw new Error('module.manifest.json not found at repo root');
        }
        return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } finally {
        // Runs on every exit path - success, non-zero clone, timeout, or a
        // JSON.parse throw on a malformed manifest - so a failed fetch never
        // leaves a clone sitting in /tmp, especially on a page that gets hit
        // repeatedly (Sync button, page loads).
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

// TTL-cached: this is a staffOnly, infrequently-visited admin page - without
// this, every page load/Sync click would shallow-clone every not-yet-
// installed registry entry. A failed fetch is cached too, at the same
// cadence as a success, so a broken/renamed repo doesn't get retried faster
// than a working one just because it errors.
function getRequirementsFor({ id, repo }, { forceRefresh = false } = {}) {
    const cached = cache.get(repo);
    if (!forceRefresh && cached && (Date.now() - cached.fetchedAt) < CACHE_TTL_MS) {
        return cached;
    }

    const repoUrl = `git@github.com:ModularFacilityFramework/${repo}.git`;
    let entry;
    try {
        const manifest = fetchRemoteManifest(repoUrl);
        entry = { fetchedAt: Date.now(), requires: normalizeRequires(manifest.requires, { selfId: id }), parent: normalizeParent(manifest, id), error: null };
    } catch (err) {
        // Fail closed, not open: absence of information is not evidence of
        // no requirements. requires: null (not []) is what tells the caller
        // this couldn't be verified, distinct from a real, confirmed [].
        entry = { fetchedAt: Date.now(), requires: null, parent: null, error: err.message };
    }
    cache.set(repo, entry);
    return entry;
}

// manifest "optionalCalls": modules this one may call on a user's behalf like a requirement, without needing them
// installed. Each entry is a module id, or { module, page } to do it only for users who hold that page of the CALLING
// module. -> [{ module, page: id | null }]. Throws on anything else, so that a typing mistake never widens access.
function normalizeOptionalCalls(raw, { selfId, requires = [], pageKeys = [] } = {}) {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) throw new Error(`"optionalCalls" must be an array, got ${typeof raw}`);
    const seen = new Set();
    return raw.map((entry) => {
        const given = typeof entry === 'string' ? { module: entry } : entry;
        const { module: target, page = null, ...rest } = given && typeof given === 'object' ? given : {};
        if (typeof target !== 'string' || !target || Object.keys(rest).length) {
            throw new Error('"optionalCalls" entries are a module id or { "module": "<id>", "page": "<page key>" }');
        }
        if (target === 'core' || target === selfId) throw new Error(`"optionalCalls" cannot name '${target}'`);
        if (requires.includes(target)) throw new Error(`'${target}' is in both "requires" and "optionalCalls": list it once`);
        if (seen.has(target)) throw new Error(`'${target}' is listed twice in "optionalCalls"`);
        seen.add(target);
        if (page !== null && !pageKeys.includes(page)) throw new Error(`"optionalCalls" page '${page}' is not one of this module's own "pages"`);
        return { module: target, page };
    });
}

module.exports = { fetchRemoteManifest, normalizeRequires, normalizeOptionalCalls, getRequirementsFor };
