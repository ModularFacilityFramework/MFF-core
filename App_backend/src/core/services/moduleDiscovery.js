// Discovers module repos live from the ModularFacilityFramework GitHub org,
// replacing a previous static modulesRegistry.json file - a module deleted
// (or renamed, or newly added) on GitHub now correctly disappears/appears
// from "Available to install" without anyone needing to remember to also
// edit a file in this repo to match.
const GITHUB_ORG = 'ModularFacilityFramework';
const MODULE_REPO_PREFIX = 'MFF-Module';
const CACHE_TTL_MS = 10 * 60 * 1000;

let cache = null; // { fetchedAt, modules, error }

async function githubApiFetch(url) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
        throw new Error(
            'GITHUB_TOKEN is not set in .env - required to list modules from the private ' +
            `${GITHUB_ORG} GitHub org. See docs/MFF-Core_module-manifest.md.`
        );
    }
    const res = await fetch(url, {
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28'
        }
    });
    if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`GitHub API ${res.status} for ${url}: ${body || res.statusText}`);
    }
    return res.json();
}

async function fetchManifest(repo) {
    const data = await githubApiFetch(
        `https://api.github.com/repos/${GITHUB_ORG}/${repo}/contents/module.manifest.json`
    );
    const content = Buffer.from(data.content, 'base64').toString('utf8');
    return JSON.parse(content);
}

/**
 * @returns {Promise<{ fetchedAt: number, modules: Array<{id,repo,label}>, error: string|null }>}
 *   error is set only when the org-level listing itself failed (e.g. no/bad
 *   GITHUB_TOKEN) - a single module repo with an unreadable manifest doesn't
 *   fail the whole list, it's just excluded (logged, not silently dropped
 *   with no trace).
 */
async function discoverModules({ forceRefresh = false } = {}) {
    if (!forceRefresh && cache && (Date.now() - cache.fetchedAt) < CACHE_TTL_MS) {
        return cache;
    }

    try {
        const repos = await githubApiFetch(
            `https://api.github.com/orgs/${GITHUB_ORG}/repos?per_page=100&type=all`
        );
        // Case-insensitive: repos have been named both MFF-Module-X and
        // MFF-Module_X across this org - match the shared prefix only.
        const moduleRepos = repos.filter((r) =>
            r.name.toLowerCase().startsWith(MODULE_REPO_PREFIX.toLowerCase())
        );

        // Concrete numbers, not a guess - this is what actually distinguishes
        // "the token can't see all the repos" (totalReposSeen is too low) from
        // "the prefix filter excluded real repos" (totalReposSeen is right but
        // matchedModuleRepos is short) from "manifests failed" (covered by the
        // per-repo 'Skipped module repo' log below).
        console.log(
            `moduleDiscovery: token can see ${repos.length} repo(s) in ${GITHUB_ORG} total, ` +
            `${moduleRepos.length} match the '${MODULE_REPO_PREFIX}' prefix: ` +
            `[${moduleRepos.map((r) => r.name).join(', ')}]`
        );

        const modules = await Promise.all(moduleRepos.map(async (r) => {
            try {
                const manifest = await fetchManifest(r.name);
                if (!manifest.id) throw new Error('module.manifest.json has no "id" field');
                return { id: manifest.id, repo: r.name, label: manifest.label || manifest.id, error: null };
            } catch (err) {
                console.error(`Skipped module repo '${r.name}' during discovery: ${err.message}`);
                return null;
            }
        }));

        cache = { fetchedAt: Date.now(), modules: modules.filter(Boolean), error: null };
    } catch (err) {
        // Fail closed but not silent: keep serving the last good list (if any)
        // rather than an empty one, while surfacing the real error so an admin
        // can see why the list might be stale instead of assuming it's current.
        cache = { fetchedAt: Date.now(), modules: cache ? cache.modules : [], error: err.message };
    }
    return cache;
}

module.exports = { discoverModules };
