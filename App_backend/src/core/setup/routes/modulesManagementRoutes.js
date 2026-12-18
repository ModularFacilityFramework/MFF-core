// Install/update actions for the Modules admin page (Setup -> Preferences -> Modules).
// Kept separate from the public, no-auth GET /api/modules registry-read
// endpoint (index.js) - everything here is developer/administrator-only,
// since it shells out to git against the server's own filesystem.
//
// Installing a module means git clone-ing its repo directly to
// App_frontend/src/core/<id>/ - the module's one and only checkout, see
// App_backend/src/core/services/moduleLoader.js's file header for why.
// Install runs `git clone` (spawnSync, real argv; Update pulls through services/modulePull.js)
// arrays, never a shell string), then hand off to moduleFinalizeJob.js, which
// builds the frontend and restarts the backend as a background job so the
// admin never needs a terminal for it - see that file for the ordering and
// the safety rules (build into a side directory first, restart only when
// systemd will bring the backend back). Every command is a fixed argv.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const router = express.Router();
const { authenticateToken, checkRole } = require('../../middleware/auth');
const { modulesDir, getDeclaredPagesLive } = require('../../services/moduleLoader');
const moduleRestrictions = require('../../services/moduleRestrictions');
const { FIXED_ACCESS_MESSAGE } = require('../../services/fixedRoles');
const PRIVATE_MESSAGE = 'This module is private: who may use it is fixed and cannot be set here';
const { getModules } = require('../../services/moduleRegistry');
const { ensureModuleDatabase, backupModuleDatabase, resetModuleDatabase, backupsDir, readModuleDbCredentials } = require('../../services/moduleDatabaseProvisioner');
const updateAll = require('../../services/moduleUpdateAll');
const { logError } = require('../../services/logError');
const { getModuleHealth, headOf } = require('../../services/moduleHealth');
const { ensureModuleConfig } = require('../../services/moduleConfigService');
const { getFinalizeJob, sourceNewerThanBuild } = require('../../services/moduleFinalizeJob');
const moduleAccess = require('../../services/moduleAccessService');
const { normalizeRequires, requirementsFrom, getRequirementsFor } = require('../../services/moduleManifestFetcher');
const { normalizeParent, parentProblem, withParent } = require('../../services/moduleParent');
const { discoverModules } = require('../../services/moduleDiscovery');
const hygiene = require('../../services/moduleInstallHygiene');
const { pullModule, describeReset } = require('../../services/modulePull');

const MODULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..');

// What schema.sql names and the module's database still has not (services/schemaFileCheck.js).
const notUpToDate = (problems) => (problems && problems.length ? ` WARNING: the schema is NOT up to date. ${problems.join(' ')}` : '');

// A module's folder is ignored by core through core's own .git/info/exclude, never by editing the tracked
// .gitignore (an edited tracked file blocks the next `git pull` of core) - see services/moduleInstallHygiene.js.
function ignoreModuleInCore(moduleId) {
    hygiene.excludeModuleInCore(repoRoot, moduleId);
}

// A module's own package.json lists real runtime deps (mariadb, dotenv, ...)
// under "dependencies", its standalone-dev-harness-only tooling
// (react-scripts, eslint, eslint-config-react-app, ...) under
// "devDependencies", and react/react-dom/react-router-dom under
// "peerDependencies" - a plain `npm install` pulls all three, which
// silently breaks three different things:
//   - the dev-only eslint packages get physically installed inside
//     App_frontend/src, where CRA's own build-time eslint pass finds a
//     second, conflicting copy of eslint-config-react-app ("Plugin react
//     was conflicted", failing the build outright);
//   - react/react-dom/react-router-dom get a second, physical copy inside
//     the module's own node_modules; CRA's webpack resolves a module
//     component's `import React from 'react'` to the *nearest*
//     node_modules, not the app's, so the module ends up rendering with a
//     different React instance than the one actually running the app -
//     hooks then fail with a null dispatcher ("Cannot read properties of
//     null (reading 'useState')"), since only the instance that's actually
//     rendering has an active dispatcher;
//   - and if this step is ever skipped entirely, the module's own
//     require()s (e.g. mariadb in its own backend/config/database.js) fail
//     at backend startup instead.
// `--omit=dev --omit=peer` installs exactly the runtime deps the module
// actually needs once it's embedded inside mff-core: devDependencies never
// get installed, and peerDependencies are left for Node's module resolution
// to find one directory up, in App_frontend's own node_modules, where the
// single shared React instance the whole app renders with already lives.
// `npm ci` (never `npm install`) so the module's tracked package-lock.json is never rewritten - an
// Install/Update that leaves a tracked file modified makes the next `git pull` abort. See
// services/moduleInstallHygiene.js installModuleDependencies for the details and the no-lockfile fallback.
function npmInstallModule(targetPath) {
    return hygiene.installModuleDependencies(targetPath);
}

function npmWarning(result) {
    return result && result.warning ? ` Warning: ${result.warning}` : '';
}

// Only spoken when something is wrong - a clean check adds nothing to the message.
function gitNote(check) {
    return check && !check.clean ? ` ${check.message}` : '';
}

function gitCheckFor(moduleId) {
    return hygiene.checkGitClean({ repoRoot, moduleDir: path.join(modulesDir(), moduleId) });
}

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

// Removed since this backend started: still in the registry until the restart, but no longer installed.
const removedModules = new Set();

// Refuses a second Install/Update/Remove while a build/restart is in flight -
// two at once would race on the same build directory and the same restart.
function refuseIfFinalizing(res) {
    if (!getFinalizeJob().isBusy()) return false;
    res.status(409).json({
        success: false,
        message: 'Another module operation is still building or restarting the app. Wait for it to finish, then retry.'
    });
    return true;
}

function finalizeMessage() {
    return ' The frontend is now being rebuilt and the backend restarted automatically - this page reloads when it is done.';
}

// GET /modules-management/available - every org repo with a module.manifest.json whose module id is not yet installed
// (no name filter; repos sharing an id are all listed, flagged duplicateId). skippedRepos = repos without a usable manifest.
// "Not yet installed" means not yet registered (not in getModules()) - that's
// not the same as "no folder exists for it". Install's own git-clone step is
// the very first thing it does, so a module that failed partway through
// (npm install failure, database provisioning failure, or a bad manifest
// that moduleLoader.js now skips at startup - see that file) leaves a real
// folder behind with nothing registered for it. Clicking Install again just
// 409s ("already installed") forever, since that check is fs.existsSync, not
// "did this actually finish". alreadyCloned tells the frontend to offer
// Update instead of Install for exactly that stuck state.
router.get('/available', ...staffOnly, async (req, res) => {
    try {
        // asked of GitHub on every load of the page: nothing here comes from an earlier one
        const { modules: registry, skipped, unread = [], reposSeen, error } = await discoverModules();
        const discoveryError = error || (unread.length
            ? `${unread.length} repo(s) could not be read, so the list may be incomplete: ${unread.map((u) => u.repo).join(', ')}. ${unread[0].reason}`
            : null);
        const installedIds = new Set(getModules().map((m) => m.id));
        const available = registry
            .filter((m) => !installedIds.has(m.id))
            .map(({ manifest, ...m }) => {
                const alreadyCloned = fs.existsSync(path.join(modulesDir(), m.id));
                // Having this module's MODULE_<ID>_DB_* credentials in core's own
                // App_backend/.env means database provisioning already finished -
                // a decent proxy for "install actually completed, just needs a
                // restart" rather than "stuck partway through". Presence-only,
                // not a connectivity check - stale credentials would still read as
                // pending, which is an acceptable cosmetic false positive since
                // both Update and Reset stay available either way.
                const pendingRestart = alreadyCloned && !!readModuleDbCredentials(m.id);
                const found = requirementsFrom(manifest || {}, m.id);
                const parent = found.parent || null;
                // the module it installs into counts as something that must be there first
                const requires = found.requires ? withParent(found.requires, parent) : found.requires;
                const requirementsError = found.error;
                const missingRequirements = requires ? requires.filter((r) => !installedIds.has(r)) : [];
                return { ...m, alreadyCloned, pendingRestart, parent, requires, requirementsError, missingRequirements };
            });
        // discoveryError: GitHub did not answer in full; the page shows it, over whatever was read just now.
        res.json({ success: true, available, discoveryError, skippedRepos: skipped || [], reposSeen: reposSeen || [] });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to discover available modules', error: err.message });
    }
});

// GET /modules-management/job - state of the most recent build/restart job. Also
// answers after the backend restarts itself (state is persisted), which is how
// the admin page learns the outcome.
// GET /modules-management/installed - EVERY installed module, for the admin screens (Preferences -> Modules and
// Access). GET /api/modules is what a user may USE and leaves out a module that restricts itself to other accounts;
// whoever runs the deployment must still see it, update it and remove it.
router.get('/installed', ...staffOnly, (req, res) => {
    try {
        res.json({
            success: true,
            modules: getModules().filter((m) => !removedModules.has(m.id)).map((m) => ({
                ...m,
                declaredPages: getDeclaredPagesLive(m.id, m.declaredPages),
                private: moduleRestrictions.isPrivate(m.id),
                restrictedByModule: moduleRestrictions.restricts(m.id),
                restrictedPages: moduleRestrictions.restrictedPages(m.id)
            }))
        });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Could not list the installed modules', error: err.message });
    }
});

router.get('/job', ...staffOnly, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, job: getFinalizeJob().get() });
});

// ── Update all ───────────────────────────────────────────────────────────────
// GET  /modules-management/update-all/preview - which installed modules have something to pull (version now -> version
//      after), for the confirm dialog. Does a `git fetch` per module, nothing else.
// POST /modules-management/update-all { modules?: [ids] } - starts at once (no confirmation step), ONE background job: backup the database of every module being
//      updated, git pull each (npm ci only when package.json / the lockfile changed), schema sync + config check for each
//      in dependency order, then ONE frontend build and ONE backend restart if anything changed. A module that fails is
//      reported and the others carry on. State: GET /job (the same .module-job.json as a single Update).
// Every installed module folder: the loaded ones, and those that were installed (they have their database credentials,
// or a recorded failure) but are NOT loaded - a module whose update failed can drop out of the registry at the next
// restart, and must still be offered a retry.
function installedModulesForUpdate() {
    const out = getModules()
        .filter((m) => MODULE_ID_PATTERN.test(m.id) && fs.existsSync(path.join(modulesDir(), m.id, '.git')))
        .map((m) => ({ id: m.id, label: m.label, version: m.version, requires: m.requires || [], parent: m.parent || null, registered: true }));
    const known = new Set(out.map((m) => m.id));
    let folders = [];
    try { folders = fs.readdirSync(modulesDir(), { withFileTypes: true }); } catch (_) { /* no frontend folder */ }
    for (const entry of folders) {
        const id = entry.name;
        const dir = path.join(modulesDir(), id);
        if (!entry.isDirectory() || known.has(id) || !MODULE_ID_PATTERN.test(id) || !fs.existsSync(path.join(dir, '.git'))) continue;
        let manifest;
        try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'module.manifest.json'), 'utf8')); } catch (_) { continue; }
        if (!readModuleDbCredentials(id) && !getModuleHealth().hasRecordedFailure(id)) continue;
        let requires = [];
        try { requires = normalizeRequires(manifest.requires, { selfId: id }); } catch (_) { /* reported by the update itself */ }
        let parent = null;
        try { parent = normalizeParent(manifest, id); } catch (_) { /* reported by the update itself */ }
        out.push({ id, label: manifest.label || id, version: manifest.version || null, requires, parent, registered: false });
    }
    return out;
}

const reasonsOf = (id) => getModuleHealth().reasons(id);

function checkAllUpdates(mods) {
    return updateAll.checkUpdates({ modules: mods, moduleDirOf: (id) => path.join(modulesDir(), id), reasonsOf });
}

// GET /modules-management/health - installed modules whose last update is NOT finished (no network access):
// { modules: [{ id, label, registered, reasons: [{ code: 'failed'|'deps'|'build'|'loaded', message }] }] }
router.get('/health', ...staffOnly, (req, res) => {
    try {
        const modules = installedModulesForUpdate()
            .map((m) => ({ id: m.id, label: m.label || m.id, registered: m.registered, reasons: reasonsOf(m.id) }))
            .filter((m) => m.reasons.length > 0);
        res.json({ success: true, modules });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Could not check the state of the installed modules', error: err.message });
    }
});

// Requests (REQ-<id> in a pulled commit message) installed by an update of this module. Never stops the update.
async function markRequestsInstalled(id, dir, before, after) {
    const service = require('../../services/requestsService').getShared();
    if (!service) return [];
    let version = null;
    try { version = JSON.parse(fs.readFileSync(path.join(dir, 'module.manifest.json'), 'utf8')).version || null; } catch (_) { /* no readable manifest: no version */ }
    return service.markPulled({ moduleId: id, dir, before, after, version });
}

function updateAllDeps() {
    const dirOf = (id) => path.join(modulesDir(), id);
    const git = updateAll.defaultGit;
    let coreRepaired = false;
    return {
        backup: (id) => backupModuleDatabase(id),
        pull: async (id) => {
            const dir = dirOf(id);
            if (!coreRepaired) { hygiene.repairCoreGitignore(repoRoot); coreRepaired = true; }
            const repair = hygiene.repairModuleFolder(dir, { backupDir: backupsDir(id) });
            if (repair.blocking.length > 0) {
                throw new Error(`it has local changes that were not made by Install/Update (${repair.blocking.join(', ')}); commit or discard them in App_frontend/src/core/${id}`);
            }
            const pulled = await pullModule(dir, { git });
            if (!pulled.ok) throw new Error(pulled.error);
            const { before, after } = pulled;
            // The module may now require a module that is not installed (same check as a single Update).
            const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'module.manifest.json'), 'utf8'));
            const installed = new Set(getModules().map((m) => m.id));
            const missing = normalizeRequires(manifest.requires, { selfId: id }).filter((r) => !installed.has(r));
            if (missing.length > 0) throw new Error(`it now requires module(s) that are not installed: ${missing.join(', ')}`);
            const misplaced = parentProblem(id, normalizeParent(manifest, id), getModules());
            if (misplaced) throw new Error(misplaced);
            let depsChanged = !fs.existsSync(path.join(dir, 'node_modules'));
            if (before !== after) {
                const diff = await git(dir, ['diff', '--name-only', before, after]);
                depsChanged = depsChanged || !diff.ok || diff.stdout.split('\n').some((f) => ['package.json', 'package-lock.json', 'npm-shrinkwrap.json'].includes(f.trim()));
            }
            return { before, after, depsChanged, note: pulled.reset ? describeReset(pulled.reset) : null };
        },
        // not blocking: the page keeps being told what is going on
        installDeps: async (id) => { await hygiene.installModuleDependencies(dirOf(id), { run: hygiene.runNpm }); getModuleHealth().depsInstalled(id); },
        schema: async (id) => {
            const dbResult = await ensureModuleDatabase(id, dirOf(id), { skipBackup: true });
            if (dbResult.provisioned) return { changed: true, message: `Database provisioned.${notUpToDate(dbResult.problems)}` };
            const sum = dbResult.schemaSummary;
            const added = sum ? sum.columnsAdded.length : 0;
            const failed = sum ? sum.errors : [];
            const manual = sum ? sum.columnsSkipped : [];
            const problems = (sum && sum.problems) || [];
            const wrong = failed.length || manual.length || problems.length;
            return {
                changed: added > 0,
                message: (added > 0 ? `Schema: added ${added} new column(s).` : wrong ? '' : 'Schema up to date.') +
                    notUpToDate(problems) +
                    (failed.length ? ` WARNING: ${failed.length} column(s) could not be added: ${failed.map((e) => `${e.table}.${e.column} (${e.error})`).join('; ')}.` : '') +
                    (manual.length ? ` ${manual.length} column(s) need a manual change: ${manual.map((e) => `${e.table}.${e.column}`).join(', ')}.` : '')
            };
        },
        // the requests whose REQ-<id> is in the commits just pulled: done, installed in production (module, version, date)
        installed: (id, { before, after }) => markRequestsInstalled(id, dirOf(id), before, after),
        config: async (id) => {
            const manifest = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'module.manifest.json'), 'utf8'));
            const r = ensureModuleConfig(id, manifest);
            return {
                changed: r.generated.length > 0,
                message: r.missingRequired.length > 0 ? `Still needs these config values: ${r.missingRequired.map((m) => m.key).join(', ')} (MODULE_${id.toUpperCase()}_<KEY> in App_backend/.env).` : ''
            };
        }
    };
}

router.post('/update-all', ...staffOnly, async (req, res) => {
    if (refuseIfFinalizing(res)) return;
    try {
        const mods = installedModulesForUpdate();
        const { updates, unchecked } = await checkAllUpdates(mods);
        // The dialog lists exactly what it will update; if the caller names modules, only those (that still have an update).
        const wanted = Array.isArray(req.body && req.body.modules) ? new Set(req.body.modules.map(String)) : null;
        const chosen = wanted ? updates.filter((u) => wanted.has(u.id)) : updates;
        if (chosen.length === 0) {
            const message = unchecked.length ? 'Nothing to update among the modules that could be checked.' : 'Every installed module is already up to date.';
            return res.json({ success: true, job: null, updates: [], unchecked, message });
        }
        const requiresById = new Map(mods.map((m) => [m.id, withParent(m.requires, m.parent)]));   // parents first
        const deps = updateAllDeps();
        const job = getFinalizeJob().startBatch({
            action: 'update-all',
            modules: chosen.map((u) => ({ id: u.id, label: u.label, from: u.from, to: u.to, behind: u.behind, retry: !!u.retry, reasons: u.reasons || [] })),
            work: (api) => updateAll.runUpdateAll({
                modules: chosen,
                requiresOf: (id) => requiresById.get(id) || [],
                deps,
                report: (id, patch) => {
                    api.report(id, patch);
                    if (patch.status === 'failed') getModuleHealth().recordFailure(id, patch.step, patch.message);
                    if (patch.status === 'done') getModuleHealth().clearFailure(id);
                },
                log: api.log
            })
        });
        res.json({
            success: true, job, updates: chosen, unchecked,
            message: `Updating ${chosen.length} module(s): ${chosen.map((u) => u.id).join(', ')}.${finalizeMessage()}`
        });
    } catch (err) {
        logError({ reason: err.message }, 'Update all: could not start');
        res.status(500).json({ success: false, message: 'Could not start Update all', error: err.message });
    }
});

// POST /modules-management/:id/install
router.post('/:id/install', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    if (refuseIfFinalizing(res)) return;

    let entry;
    try {
        const { modules, error: discoveryError } = await discoverModules();
        if (discoveryError) {
            return res.status(500).json({ success: false, message: `Failed to discover modules from GitHub: ${discoveryError}` });
        }
        // Install targets the repo the admin clicked (body.repo), never "the first match by id": two repos may declare
        // the same module id. Without body.repo the id must be declared by exactly one repo.
        const sameId = modules.filter((m) => m.id === id);
        const wantedRepo = req.body && typeof req.body.repo === 'string' ? req.body.repo : '';
        if (wantedRepo) {
            entry = sameId.find((m) => m.repo === wantedRepo);
            if (!entry) {
                return res.status(404).json({ success: false, message: `Repo '${wantedRepo}' on GitHub does not declare module id '${id}' (or has no module.manifest.json)` });
            }
        } else if (sameId.length > 1) {
            return res.status(409).json({
                success: false,
                message: `More than one repo declares module id '${id}': ${sameId.map((m) => m.repo).join(', ')}. Say which repo to install.`
            });
        } else {
            entry = sameId[0];
        }
    } catch (err) {
        return res.status(500).json({ success: false, message: `Failed to discover modules from GitHub: ${err.message}` });
    }
    if (!entry) {
        return res.status(404).json({ success: false, message: `'${id}' was not found among this org's module repos on GitHub` });
    }

    // Runs before anything touches disk, so a refusal here leaves nothing to clean up.
    const { requires, parent, error: requirementsError } = getRequirementsFor(entry);
    if (requirementsError) {
        return res.status(409).json({
            success: false,
            message: `'${id}''s requirements could not be verified: ${requirementsError}. Try again, ` +
                `or check the module's repo and manifest.`
        });
    }
    const installedIds = new Set(getModules().map((m) => m.id));
    // A part of another module is refused first, by name, when that module is not there
    const misplaced = parentProblem(id, parent, getModules());
    if (misplaced) return res.status(409).json({ success: false, message: misplaced });
    const missing = requires.filter((r) => !installedIds.has(r));
    if (missing.length > 0) {
        return res.status(409).json({
            success: false,
            message: `'${id}' cannot be installed - it requires the following module(s), which are not ` +
                `currently installed: ${missing.join(', ')}. Install those first, then retry.`
        });
    }

    const targetPath = path.join(modulesDir(), id);
    if (fs.existsSync(targetPath)) {
        return res.status(409).json({ success: false, message: `'${id}' is already installed` });
    }

    const repoUrl = `git@github.com:ModularFacilityFramework/${entry.repo}.git`;
    const result = spawnSync('git', ['clone', repoUrl, targetPath], { encoding: 'utf8' });
    if (result.status !== 0) {
        return res.status(500).json({ success: false, message: 'git clone failed', error: result.stderr });
    }

    try {
        ignoreModuleInCore(id);
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but could not exclude it from core's git status: ${err.message}. ` +
                `The clone is in place - fix the issue and retry via Update, no need to re-clone.`
        });
    }

    hygiene.repairCoreGitignore(repoRoot);
    hygiene.repairModuleFolder(targetPath);
    let npmResult;
    try {
        npmResult = npmInstallModule(targetPath);
        getModuleHealth().depsInstalled(id);
    } catch (err) {
        getModuleHealth().recordFailure(id, 'npm', err.message);
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but its dependencies could not be installed: ${err.message}. ` +
                `The clone is in place - fix the issue and retry via Update, no need to re-clone.`
        });
    }

    let schemaNote = '';
    try {
        const installed = await ensureModuleDatabase(id, targetPath);
        schemaNote = notUpToDate(installed.problems || installed.schemaSummary?.problems);
    } catch (err) {
        getModuleHealth().recordFailure(id, 'database', err.message);
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but its database could not be provisioned: ${err.message}. ` +
                `The clone is in place - fix the issue (see docs/MFF-Core_module-database-provisioning.md) and retry via Update, no need to re-clone.`
        });
    }

    // ensureModuleConfig() reads the same manifest.json already validated above -
    // generates any secret-type config keys the module declared, and reports back
    // any required key still missing (a fact only a human knows, e.g. a hostname)
    // so the admin sees exactly what's needed instead of the module silently not
    // working. See docs/MFF-Core_module-manifest.md's "config" field.
    let configResult = { generated: [], missingRequired: [] };
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(targetPath, 'module.manifest.json'), 'utf8'));
        configResult = ensureModuleConfig(id, manifest);
    } catch (err) {
        // A missing/unparsable manifest would already have failed npm install/DB
        // provisioning above - this catch only guards ensureModuleConfig() itself
        // misbehaving on a malformed `config` array, which must not block an
        // otherwise-successful install.
        configResult.configError = err.message;
    }

    const missingNote = configResult.missingRequired.length > 0
        ? ` Still needs these config values before it will work: ${configResult.missingRequired.map((m) => m.key).join(', ')} (see MODULE_${id.toUpperCase()}_<KEY> in App_backend/.env).`
        : '';

    getModuleHealth().clearFailure(id);
    const gitCheck = gitCheckFor(id);
    const job = getFinalizeJob().start({ action: 'install', moduleId: id, commits: { to: headOf(targetPath) } });
    res.json({
        success: true,
        message: `Installed '${id}', its dependencies, and provisioned its database.${schemaNote}${missingNote}${npmWarning(npmResult)}${gitNote(gitCheck)}${finalizeMessage()}`,
        job,
        gitCheck,
        configGenerated: configResult.generated,
        configMissingRequired: configResult.missingRequired
    });
});

// POST /modules-management/:id/update
router.post('/:id/update', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    if (refuseIfFinalizing(res)) return;

    const targetPath = path.join(modulesDir(), id);
    if (!fs.existsSync(targetPath)) {
        return res.status(404).json({ success: false, message: `'${id}' is not installed` });
    }

    // Was an earlier update left unfinished? Asked before anything is touched: then build + restart run again even if
    // the pull below brings nothing new.
    const unfinished = reasonsOf(id);

    // A checkout left dirty by an earlier Install/Update (the npm-rewritten package-lock.json, a .gitignore line
    // appended to core's tracked file) would make this pull abort. Repair exactly those, safely, first; anything a
    // person edited is never touched - it is reported instead of failing with git's own cryptic message.
    const coreRepair = hygiene.repairCoreGitignore(repoRoot);
    const folderRepair = hygiene.repairModuleFolder(targetPath, { backupDir: backupsDir(id) });
    if (folderRepair.blocking.length > 0) {
        return res.status(409).json({
            success: false,
            message: `'${id}' has local changes that were not made by Install/Update (${folderRepair.blocking.join(', ')}), ` +
                `so pulling could overwrite them. Commit or discard them in App_frontend/src/core/${id}, then retry.`
        });
    }
    const pulled = await pullModule(targetPath);
    if (!pulled.ok) {
        getModuleHealth().recordFailure(id, 'pull', pulled.error);
        return res.status(500).json({ success: false, message: pulled.error, error: pulled.error });
    }
    markRequestsInstalled(id, targetPath, pulled.before, pulled.after).catch((err) => console.warn(`requests: ${id}: ${err.message}`));
    const result = { stdout: pulled.output };
    const resetNote = pulled.reset ? ` ${describeReset(pulled.reset)}` : '';
    const repairNote = [
        folderRepair.restored.length ? ` Restored ${folderRepair.restored.join(', ')} (an earlier install had rewritten it; the discarded change is saved under backups/modules/${id}).` : '',
        coreRepair.repaired ? ' Core\'s .gitignore was restored (the module ignore lines moved to .git/info/exclude).' : '',
        resetNote
    ].join('');

    // Re-validates against the manifest just pulled (already on disk, no
    // remote fetch needed) - the upstream module may have added a new
    // requirement since it was last installed. The pulled code stays on
    // disk either way, same as the npm-install/DB-provision failures below -
    // this route never rolls back a successful pull, only reports what's
    // still needed.
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(targetPath, 'module.manifest.json'), 'utf8'));
        const requires = normalizeRequires(manifest.requires, { selfId: id });
        const installedIds = new Set(getModules().map((m) => m.id));
        const missing = requires.filter((r) => !installedIds.has(r));
        if (missing.length > 0) {
            getModuleHealth().recordFailure(id, 'requirements', `requires module(s) that are not installed: ${missing.join(', ')}`);
            return res.status(409).json({
                success: false,
                message: `Pulled '${id}' but it now requires the following module(s), which are not ` +
                    `currently installed: ${missing.join(', ')}. Install those first, then retry via Update.`,
                output: result.stdout
            });
        }
        const misplaced = parentProblem(id, normalizeParent(manifest, id), getModules());
        if (misplaced) {
            getModuleHealth().recordFailure(id, 'requirements', misplaced);
            return res.status(409).json({ success: false, message: `Pulled '${id}', but ${misplaced}`, output: result.stdout });
        }
    } catch (err) {
        getModuleHealth().recordFailure(id, 'requirements', err.message);
        return res.status(409).json({
            success: false,
            message: `Pulled '${id}' but its requirements could not be checked: ${err.message}.`,
            output: result.stdout
        });
    }

    let npmResult;
    try {
        npmResult = npmInstallModule(targetPath);
        getModuleHealth().depsInstalled(id);
    } catch (err) {
        getModuleHealth().recordFailure(id, 'npm', err.message);
        return res.status(500).json({
            success: false,
            message: `Pulled '${id}' but its dependencies could not be installed: ${err.message}.`,
            output: result.stdout
        });
    }

    let dbMessage;
    let dbProvisioned = false;
    try {
        const dbResult = await ensureModuleDatabase(id, targetPath);
        dbProvisioned = !!dbResult.provisioned;
        if (dbResult.provisioned) {
            dbMessage = `Database provisioned.${notUpToDate(dbResult.problems)}`;
        } else {
            const columnsAdded = dbResult.schemaSummary ? dbResult.schemaSummary.columnsAdded.length : 0;
            const failed = dbResult.schemaSummary ? dbResult.schemaSummary.errors : [];
            const skippedCols = dbResult.schemaSummary ? dbResult.schemaSummary.columnsSkipped : [];
            dbMessage = 'Database backed up before re-applying schema' +
                (columnsAdded > 0 ? `, and added ${columnsAdded} new column(s).` : '.') +
                notUpToDate(dbResult.schemaSummary?.problems) +
                (failed.length ? ` WARNING: ${failed.length} column(s) could not be added: ${failed.map((e) => `${e.table}.${e.column} (${e.error})`).join('; ')}.` : '') +
                (skippedCols.length ? ` ${skippedCols.length} column(s) need a manual change: ${skippedCols.map((e) => `${e.table}.${e.column}`).join(', ')}.` : '');
        }
    } catch (err) {
        getModuleHealth().recordFailure(id, 'database', err.message);
        return res.status(500).json({
            success: false,
            message: `Pulled '${id}' but its database could not be updated: ${err.message}. ` +
                `See docs/MFF-Core_module-database-provisioning.md.`,
            output: result.stdout
        });
    }

    // Same as Install - generates any not-yet-set secret-type config keys the
    // just-pulled manifest declares, and reports any required key still missing
    // (an upstream module version can add new required config, same as it can
    // add a new `requires` entry above).
    let configResult = { generated: [], missingRequired: [] };
    try {
        const manifest = JSON.parse(fs.readFileSync(path.join(targetPath, 'module.manifest.json'), 'utf8'));
        configResult = ensureModuleConfig(id, manifest);
    } catch (err) {
        configResult.configError = err.message;
    }
    const missingNote = configResult.missingRequired.length > 0
        ? ` Still needs these config values before it will work: ${configResult.missingRequired.map((m) => m.key).join(', ')} (see MODULE_${id.toUpperCase()}_<KEY> in App_backend/.env).`
        : '';

    // Nothing to rebuild or restart when the pull brought nothing new, the module is
    // already running, no database or config value was just created, AND the live
    // build is not older than the module's files - skipping avoids a pointless
    // multi-minute build and a brief outage. The build-age check matters when an earlier
    // Update pulled the code but stopped (e.g. at the database step) before building:
    // the retry's pull says "Already up to date" while the build is still stale.
    const nothingChanged = /Already up to date/i.test(result.stdout || '')
        && getModules().some((m) => m.id === id)
        && !dbProvisioned
        && configResult.generated.length === 0
        && unfinished.length === 0
        && !sourceNewerThanBuild(targetPath, path.join(repoRoot, 'App_frontend'));
    getModuleHealth().clearFailure(id);
    const gitCheck = gitCheckFor(id);
    if (nothingChanged) {
        return res.json({
            success: true,
            gitCheck,
            message: `'${id}' is already up to date. ${dbMessage}${missingNote}${repairNote}${npmWarning(npmResult)}${gitNote(gitCheck)}`,
            output: result.stdout,
            configGenerated: configResult.generated,
            configMissingRequired: configResult.missingRequired
        });
    }

    const job = getFinalizeJob().start({ action: 'update', moduleId: id, commits: { from: pulled.before, to: pulled.after } });
    res.json({
        success: true,
        message: `Updated '${id}'. ${dbMessage}${missingNote}${repairNote}${npmWarning(npmResult)}${gitNote(gitCheck)}${finalizeMessage()}`,
        job,
        gitCheck,
        output: result.stdout,
        configGenerated: configResult.generated,
        configMissingRequired: configResult.missingRequired
    });
});

// POST /modules-management/:id/reset - recovers a module stuck partway
// through Install (folder exists, nothing registered). Refuses for a
// currently-active module - that's what /remove below is for instead, kept
// as a separate, more deliberate action rather than one route doing both.
router.post('/:id/reset', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    if (getModules().some((m) => m.id === id)) {
        return res.status(409).json({
            success: false,
            message: `'${id}' is currently registered and active - Reset is only for a stuck, unregistered ` +
                `clone (see /available). There is no uninstall flow for an active module.`
        });
    }
    const targetPath = path.join(modulesDir(), id);
    if (!fs.existsSync(targetPath)) {
        return res.status(404).json({ success: false, message: `'${id}' is not installed - nothing to reset` });
    }

    let backupFile;
    try {
        ({ backupFile } = await resetModuleDatabase(id, targetPath));
    } catch (err) {
        return res.status(500).json({ success: false, message: `Could not reset '${id}': ${err.message}` });
    }

    fs.rmSync(targetPath, { recursive: true, force: true });
    getModuleHealth().forget(id);

    res.json({
        success: true,
        message: `Reset '${id}' - its database, user, and cloned folder were removed. It can now be installed fresh.` +
            (backupFile ? ' A backup was saved before removal - download it below if you need it.' : ''),
        backupFile: backupFile ? path.basename(backupFile) : null
    });
});

// POST /modules-management/:id/remove - uninstalls a currently-active
// module: backs up its database if reachable (reuses the same
// resetModuleDatabase() helper /reset uses), drops the database/user, and
// deletes its cloned folder. Only ever acts on a module that IS currently
// registered - the mirror image of /reset's guard. Leaves the module out of
// getModules() and its folder gone, so it reappears under /available for a
// clean reinstall later, same as a module that was never installed at all.
// Then rebuilds the frontend and restarts the backend as a background job
// (moduleFinalizeJob.js) so the module actually disappears from the app.
router.post('/:id/remove', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    if (refuseIfFinalizing(res)) return;
    const active = getModules();
    if (!active.some((m) => m.id === id)) {
        return res.status(404).json({ success: false, message: `'${id}' is not currently installed/active - nothing to remove` });
    }

    // A pure scan over each installed module's own declared "requires" -
    // core never stores or hardcodes which module needs which, it only ever
    // asks each module what it itself declared, edge by edge, on demand.
    const dependents = active.filter((m) => m.id !== id && (m.parent === id || (Array.isArray(m.requires) && m.requires.includes(id))));
    if (dependents.length > 0) {
        return res.status(409).json({
            success: false,
            message: `'${id}' cannot be removed - the following installed module(s) depend on it: ` +
                `${dependents.map((d) => `'${d.id}' (${d.label})`).join(', ')}. ` +
                `Remove those first, one at a time, then retry removing '${id}'.`
        });
    }

    const targetPath = path.join(modulesDir(), id);
    let backupFile;
    try {
        ({ backupFile } = await resetModuleDatabase(id, targetPath));
    } catch (err) {
        return res.status(500).json({ success: false, message: `Could not remove '${id}': ${err.message}` });
    }

    fs.rmSync(targetPath, { recursive: true, force: true });
    removedModules.add(id);
    await moduleAccess.deleteRules(id);
    getModuleHealth().forget(id);

    const job = getFinalizeJob().start({ action: 'remove', moduleId: id });
    res.json({
        success: true,
        message: `Removed '${id}' - its database, user, and cloned folder were deleted.` +
            (backupFile ? ' A backup was saved before removal - download it below if you need it.' : '') +
            finalizeMessage(),
        job,
        backupFile: backupFile ? path.basename(backupFile) : null
    });
});

// ── Per-module access (who can see/use a module) ─────────────────────────────
// Rules live in setup_module_access and are enforced by moduleAccessService.js
// (the mount gate in moduleLoader.js + the per-user filter on GET /api/modules).
// A module with no grants is visible to developers/administrators ONLY (plus SUPERUSER_ROLE); an admin opens
// it by granting roles, groups or users. Developers/administrators always have access.

// GET /modules-management/access-summary - { <moduleId>: { users: n, groups: n, roles: n } }
// for every module that has at least one grant (the Modules table's "Access" column).
router.get('/access-summary', ...staffOnly, async (req, res) => {
    try {
        res.json({ success: true, summary: await moduleAccess.getSummary(), lockedRoles: moduleAccess.getLockedRoles() });
    } catch (err) {
        // Table not applied yet (core schema not re-applied after an upgrade): no restrictions.
        res.json({ success: true, summary: {}, lockedRoles: moduleAccess.getLockedRoles(), notReady: true });
    }
});

// GET /modules-management/:id/access - who (users, groups, roles) is currently granted this module.
router.get('/:id/access', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    try {
        res.json({
            success: true,
            ...(await moduleAccess.getGranted(id)),
            allRoles: await moduleAccess.listRoles(),
            lockedRoles: moduleAccess.getLockedRoles()
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            message: `Could not read module access (${err.message}). If core was just updated, run Setup -> Preferences -> Database -> Apply Schema.`
        });
    }
});

// ── Changing access, one grant at a time ───────────────────────────────────
const MAX_CHANGES = 500;
const SUBJECTS = ['user', 'group', 'role', 'everyone'];

// What is wrong with a change -> { status, message } | null. A page change may take away (level null) a grant of
// someone who no longer exists.
function changeProblem(change) {
    const { moduleId, pageKey, subjectType, subjectId, level } = change;
    if (typeof moduleId !== 'string' || !MODULE_ID_PATTERN.test(moduleId)) return { status: 400, message: 'Invalid module id' };
    if (!getModules().some((m) => m.id === moduleId)) return { status: 404, message: `'${moduleId}' is not an installed module` };
    if (pageKey !== null && !(declaredPagesFor(moduleId) || []).some((p) => p.key === pageKey)) {
        return { status: 404, message: `'${pageKey}' is not a declared page of '${moduleId}'` };
    }
    if (moduleRestrictions.isPrivate(moduleId)) return { status: 400, message: PRIVATE_MESSAGE };
    if (!SUBJECTS.includes(subjectType)) return { status: 400, message: 'subjectType is user, group, role or everyone' };
    if (subjectType === 'everyone' && pageKey === null) return { status: 400, message: 'A module is granted to users, groups or roles' };
    if (subjectType !== 'everyone' && !(Number.isInteger(subjectId) && subjectId > 0)) return { status: 400, message: 'subjectId must be an id' };
    if (pageKey === null) {
        if (level !== null && level !== 'write') return { status: 400, message: 'A module is granted or not' };
    } else if (level !== null && !['none', 'read', 'write'].includes(level)) {
        return { status: 400, message: 'level is none, read, write or null' };
    }
    if (level === 'read' && !getModules().find((m) => m.id === moduleId).accessLevels) {
        return { status: 400, message: `The '${moduleId}' module does not yet tell reading from changing: give write or none.` };
    }
    return null;
}

// PATCH /modules-management/grants { keepOthers, changes: [{ moduleId, pageKey?, subjectType, subjectId?, level }] }
// The one way module and page grants change (moduleAccessService.applyGrants): all of the changes, or none.
router.patch('/grants', ...staffOnly, async (req, res) => {
    const list = req.body && req.body.changes;
    if (!Array.isArray(list) || !list.length || list.length > MAX_CHANGES) {
        return res.status(400).json({ success: false, message: `changes must be a list of 1 to ${MAX_CHANGES}` });
    }
    const changes = list.map((c) => ({
        moduleId: c && c.moduleId,
        pageKey: (c && c.pageKey) || null,
        subjectType: c && c.subjectType,
        subjectId: c && c.subjectType === 'everyone' ? null : Number(c && c.subjectId),
        level: c && c.level !== undefined ? c.level : undefined
    }));
    for (const change of changes) {
        const problem = changeProblem(change);
        if (problem) return res.status(problem.status).json({ success: false, message: problem.message });
    }
    try {
        const added = changes.filter((c) => c.level !== null);
        const idsOf = (type, from = added) => from.filter((c) => c.subjectType === type).map((c) => c.subjectId);
        const missing = await moduleAccess.findMissingSubjects({ userIds: idsOf('user'), groupIds: idsOf('group'), roleIds: idsOf('role') });
        if (missing.users.length || missing.groups.length || missing.roles.length) {
            return res.status(400).json({ success: false, message: 'Some selected users, groups or roles no longer exist', missing });
        }
        if ((await moduleAccess.lockedRolesAmong(idsOf('role', changes))).length) {
            return res.status(400).json({ success: false, message: FIXED_ACCESS_MESSAGE });
        }
        const changed = await moduleAccess.applyGrants(changes, { by: req.user, keepOthers: req.body.keepOthers === true });
        res.json({ success: true, changed, message: 'Access saved.' });
    } catch (err) {
        const tableMissing = err && (err.errno === 1146 || err.errno === 1054 || /doesn't exist/.test(err.message || ''));
        res.status(500).json({
            success: false,
            message: tableMissing
                ? 'The module access tables are not up to date. Restart the backend, then save again.'
                : `Could not save access: ${err.message}`
        });
    }
});

// ── Per-page access (one page within a module) ──────────────────────────────
// Same model as per-module access above, scoped to one of a module's own declared
// module.manifest.json "pages" keys. Rules live in setup_module_page_access and are
// enforced by coreApi.requirePage() (moduleAccessService.js) plus the per-caller
// "pages" field on GET /api/modules.

const PAGE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;

function declaredPagesFor(moduleId) {
    return (getModules().find((m) => m.id === moduleId) || {}).declaredPages || null;
}

// GET /modules-management/:id/pages - this module's own declared pages, plus a grant
// summary per page (the "Access" column for each row in the page list).
router.get('/:id/pages', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    const declaredPages = declaredPagesFor(id);
    if (declaredPages === null) {
        return res.status(404).json({ success: false, message: `'${id}' is not an installed module` });
    }
    try {
        const everyone = {};
        for (const page of declaredPages) everyone[page.key] = (await moduleAccess.describePage(id, page.key)).everyoneElse;
        res.json({
            success: true,
            pages: declaredPages,
            everyone,
            summary: await moduleAccess.getPageSummary(id),
            lockedRoles: moduleAccess.getLockedRoles()
        });
    } catch (err) {
        res.json({ success: true, pages: declaredPages, summary: {}, lockedRoles: moduleAccess.getLockedRoles(), notReady: true });
    }
});

// GET /modules-management/:id/pages/:pageKey/access - who is currently granted this page.
router.get('/:id/pages/:pageKey/access', ...staffOnly, async (req, res) => {
    const { id, pageKey } = req.params;
    if (!MODULE_ID_PATTERN.test(id) || !PAGE_KEY_PATTERN.test(pageKey)) {
        return res.status(400).json({ success: false, message: 'Invalid module id or page key' });
    }
    const declaredPages = declaredPagesFor(id);
    if (declaredPages === null || !declaredPages.some((p) => p.key === pageKey)) {
        return res.status(404).json({ success: false, message: `'${pageKey}' is not a declared page of '${id}'` });
    }
    try {
        const rules = await moduleAccess.describePage(id, pageKey);
        res.json({
            success: true,
            ...(await moduleAccess.getGrantedPage(id, pageKey)),
            everyone: { stored: rules.stored, now: rules.everyoneElse },
            accessLevels: !!getModules().find((m) => m.id === id).accessLevels,
            allRoles: await moduleAccess.listRoles(),
            lockedRoles: moduleAccess.getLockedRoles()
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            message: `Could not read page access (${err.message}). If core was just updated, run Setup -> Preferences -> Database -> Apply Schema.`
        });
    }
});

// GET /modules-management/:id/download-backup/:filename
router.get('/:id/download-backup/:filename', ...staffOnly, (req, res) => {
    const { id, filename } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    const dir = backupsDir(id);
    const filePath = path.resolve(dir, filename);
    // filename is client-supplied (echoing what /reset returned, but never
    // trusted as such) - confirm it resolves to directly inside this
    // module's own backup dir before touching the filesystem with it.
    if (path.dirname(filePath) !== path.resolve(dir) || !fs.existsSync(filePath)) {
        return res.status(404).json({ success: false, message: 'Backup not found' });
    }
    res.download(filePath, filename);
});

module.exports = router;
