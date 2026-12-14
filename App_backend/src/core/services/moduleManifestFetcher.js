// Fetches a module's declared dependencies ("requires") from its own repo,
// before it's ever installed - lets Setup -> Preferences -> Modules show what a
// not-yet-installed module needs, and lets POST /:id/install refuse before
// touching disk if those needs aren't met.
const os = require('os');
const { normalizeParent } = require('./moduleParent');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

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

// What a manifest needs installed first. Fails closed, not open: requires: null (not []) tells the caller this could
// not be verified, distinct from a real, confirmed [].
function requirementsFrom(manifest, id) {
    try {
        return { requires: normalizeRequires(manifest.requires, { selfId: id }), parent: normalizeParent(manifest, id), error: null };
    } catch (err) {
        return { requires: null, parent: null, error: err.message };
    }
}

// The same, read now from the repo itself over SSH: what Install checks before it touches disk, which also shows
// that this server can clone the repo.
function getRequirementsFor({ id, repo }) {
    let manifest;
    try {
        manifest = fetchRemoteManifest(`git@github.com:ModularFacilityFramework/${repo}.git`);
    } catch (err) {
        return { requires: null, parent: null, error: err.message };
    }
    return requirementsFrom(manifest, id);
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

module.exports = { fetchRemoteManifest, normalizeRequires, normalizeOptionalCalls, requirementsFrom, getRequirementsFor };
