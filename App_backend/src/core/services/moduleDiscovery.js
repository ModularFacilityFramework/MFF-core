// Discovers module repos live from the ModularFacilityFramework GitHub org, so a module added, renamed or deleted on
// GitHub appears/disappears from "Available to install" without anyone editing a file in this repo.
//
// No preconceived idea of what may be online: EVERY repo of the org is looked at (all pages of the listing), whatever
// it is called. A repo is a module candidate when its default branch has a valid module.manifest.json (with an "id");
// a repo without one is skipped and logged by name. Nothing is de-duplicated: two repos declaring the same manifest id
// are both listed, each with its repo name and duplicateId: true, and Install targets the repo that was chosen.
//
// Nothing is kept: every call asks GitHub again, so a repo added, moved or changed is seen on the next page load, and
// a GitHub failure or rate limit is reported instead of an older list.
const GITHUB_ORG = 'ModularFacilityFramework';
const PER_PAGE = 100;
const MAX_PAGES = 50;          // safety stop: 5000 repos
const MANIFEST_CONCURRENCY = 8; // manifests are read a few at a time (GitHub's secondary rate limit dislikes 100 at once)
const REQUEST_TIMEOUT_MS = 15000;

class GithubHttpError extends Error {
    constructor(status, url, body) {
        super(`GitHub API ${status} for ${url}: ${body}`);
        this.status = status;
    }
}

async function githubApiFetch(url) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
        throw new Error(
            'GITHUB_TOKEN is not set in .env - required to list modules from the private ' +
            `${GITHUB_ORG} GitHub org. See docs/MFF-Core_module-manifest.md.`
        );
    }
    const res = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
        }
    });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new GithubHttpError(res.status, url, body || res.statusText);
    }
    return res.json();
}

// Every repo of the org: follows the pages until one comes back short (or empty).
async function listOrgRepos() {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
        const batch = await githubApiFetch(`https://api.github.com/orgs/${GITHUB_ORG}/repos?per_page=${PER_PAGE}&type=all&page=${page}`);
        if (!Array.isArray(batch)) throw new Error('GitHub did not return a list of repos');
        all.push(...batch);
        if (batch.length < PER_PAGE) return all;
    }
    throw new Error(`The org has more than ${MAX_PAGES * PER_PAGE} repos; stopped listing after ${MAX_PAGES} pages`);
}

// module.manifest.json from the repo's default branch (no ref = default branch).
async function fetchManifest(repo) {
    const data = await githubApiFetch(`https://api.github.com/repos/${GITHUB_ORG}/${encodeURIComponent(repo)}/contents/module.manifest.json`);
    if (!data || typeof data.content !== 'string') throw new Error('module.manifest.json is not a file');
    return JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) { const i = next; next += 1; out[i] = await fn(items[i]); }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    return out;
}

/**
 * @returns {Promise<{ modules: Array<{id, repo, label, duplicateId: boolean, archived: boolean, manifest: object}>,
 *   skipped: Array<{repo, reason}>, unread: Array<{repo, reason}>, reposSeen: string[], error: string|null }>}
 *   error: the org listing itself failed (no/bad GITHUB_TOKEN, rate limit...), and nothing is listed. unread: repos
 *   whose manifest GitHub did not give (rate limit, server error, no answer), so they may be modules. skipped: repos
 *   that really have no usable manifest. None of these is silent: each is logged.
 */
async function discoverModules() {
    try {
        const repos = await listOrgRepos();
        const reposSeen = repos.map((r) => r.name);

        const results = await mapLimit(repos, MANIFEST_CONCURRENCY, async (r) => {
            try {
                const manifest = await fetchManifest(r.name);
                if (!manifest || typeof manifest.id !== 'string' || !manifest.id) return { skipped: { repo: r.name, reason: 'module.manifest.json has no "id" field' } };
                return { module: { id: manifest.id, repo: r.name, label: manifest.label || manifest.id, archived: !!r.archived, manifest } };
            } catch (err) {
                if (err instanceof GithubHttpError && err.status === 404) return { skipped: { repo: r.name, reason: 'no module.manifest.json on the default branch' } };
                if (err instanceof SyntaxError) return { skipped: { repo: r.name, reason: 'module.manifest.json is not valid JSON' } };
                return { unread: { repo: r.name, reason: err.message } };
            }
        });

        const found = results.filter((x) => x.module).map((x) => x.module);
        const skipped = results.filter((x) => x.skipped).map((x) => x.skipped);
        const unread = results.filter((x) => x.unread).map((x) => x.unread);
        const idCount = new Map();
        found.forEach((m) => idCount.set(m.id, (idCount.get(m.id) || 0) + 1));
        const modules = found.map((m) => ({ ...m, duplicateId: idCount.get(m.id) > 1 }));

        console.log(
            `moduleDiscovery: ${GITHUB_ORG} has ${repos.length} repo(s): [${reposSeen.join(', ')}]. ` +
            `Taken as modules (${modules.length}): [${modules.map((m) => `${m.repo} (id ${m.id}${m.duplicateId ? ', DUPLICATE id' : ''})`).join(', ')}]. ` +
            `Skipped (${skipped.length}): [${skipped.map((s) => `${s.repo}: ${s.reason}`).join('; ')}]`
        );
        skipped.forEach((s) => console.warn(`moduleDiscovery: skipped repo '${s.repo}': ${s.reason}`));
        unread.forEach((s) => console.warn(`moduleDiscovery: could not read repo '${s.repo}': ${s.reason}`));
        const dupIds = [...idCount].filter(([, n]) => n > 1).map(([id]) => id);
        if (dupIds.length) console.warn(`moduleDiscovery: more than one repo declares the module id(s): ${dupIds.join(', ')}`);

        return { modules, skipped, unread, reposSeen, error: null };
    } catch (err) {
        console.warn(`moduleDiscovery: ${err.message}`);
        return { modules: [], skipped: [], unread: [], reposSeen: [], error: err.message };
    }
}

module.exports = { discoverModules };
