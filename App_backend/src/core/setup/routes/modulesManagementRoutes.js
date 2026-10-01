// Install/update actions for the Modules admin page (Preferences -> Modules).
// Kept separate from the public, no-auth GET /api/modules registry-read
// endpoint (index.js) - everything here is developer/administrator-only,
// since it shells out to git against the server's own filesystem.
//
// Installing a module means git clone-ing its repo directly to
// App_frontend/src/core/<id>/ - the module's one and only checkout, see
// App_backend/src/core/services/moduleLoader.js's file header for why.
// These endpoints only ever run `git clone`/`git pull` (spawnSync, real
// argv arrays, never a shell string) - they never rebuild the frontend or
// restart the backend themselves. A real build takes real time and a
// restart briefly drops connections; that's a separate, deliberate step
// the admin runs themselves (see the root `npm run build` CLI), not
// something to trigger silently from a button click.
const express = require('express');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const router = express.Router();
const { authenticateToken, checkRole } = require('../../middleware/auth');
const config = require('../../config/app');
const { modulesDir } = require('../../services/moduleLoader');
const { getModules } = require('../../services/moduleRegistry');
const { ensureModuleDatabase, resetModuleDatabase, backupsDir, readModuleDbCredentials } = require('../../services/moduleDatabaseProvisioner');
const { ensureModuleConfig } = require('../../services/moduleConfigService');
const { normalizeRequires, getRequirementsFor } = require('../../services/moduleManifestFetcher');
const { discoverModules } = require('../../services/moduleDiscovery');

const MODULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..');

function appendGitignore(moduleId) {
    const gitignorePath = path.join(repoRoot, '.gitignore');
    const line = `App_frontend/src/core/${moduleId}/`;
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    if (existing.includes(line)) return;
    fs.appendFileSync(gitignorePath, `${line}\n`);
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
function npmInstallModule(targetPath) {
    const result = spawnSync('npm', ['install', '--omit=dev', '--omit=peer'], { cwd: targetPath, encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(`npm install --omit=dev --omit=peer failed: ${result.stderr}`);
    }
}

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

// Returned alongside any action that changes what's on disk but needs a
// restart/rebuild to actually take effect in the running app - as a
// standalone `command` field (PreferencesTab.js renders it in a real
// copy-to-clipboard box), not just folded into the prose message.
// config.systemdServiceName (SYSTEMD_SERVICE_NAME in this deployment's own
// .env, see config/app.js) is what makes this correct on a host running more
// than one mff-core deployment - each has its own systemd unit, and there's
// no way to detect which one this process actually is at runtime, so it has
// to be configured, not hardcoded. Confirmed as a real bug on the production
// pandda2-inspect deployment: the previous hardcoded 'mff-core-backend.service'
// pointed at a completely different deployment's unit on the same host, so
// following the shown command silently restarted the wrong backend.
function restartRebuildCommand() {
    return `sudo systemctl restart ${config.systemdServiceName} && npm run build`;
}

// GET /modules-management/available - registry entries not yet installed.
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
        const { modules: registry, error: discoveryError } = await discoverModules();
        const installedIds = new Set(getModules().map((m) => m.id));
        const available = registry
            .filter((m) => !installedIds.has(m.id))
            .map((m) => {
                const alreadyCloned = fs.existsSync(path.join(modulesDir(), m.id));
                // Having this module's MODULE_<ID>_DB_* credentials in core's own
                // App_backend/.env means database provisioning already finished -
                // a decent proxy for "install actually completed, just needs a
                // restart" rather than "stuck partway through". Presence-only,
                // not a connectivity check - stale credentials would still read as
                // pending, which is an acceptable cosmetic false positive since
                // both Update and Reset stay available either way.
                const pendingRestart = alreadyCloned && !!readModuleDbCredentials(m.id);
                const { requires, error: requirementsError } = getRequirementsFor(m);
                const missingRequirements = requires ? requires.filter((r) => !installedIds.has(r)) : [];
                return { ...m, alreadyCloned, pendingRestart, requires, requirementsError, missingRequirements };
            });
        // discoveryError means the org-level GitHub listing itself failed (e.g.
        // no GITHUB_TOKEN) - the list served is whatever was last cached (maybe
        // empty), and the frontend needs to know it may be stale/incomplete
        // rather than assume it's a genuinely empty "nothing available".
        res.json({ success: true, available, discoveryError });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to discover available modules', error: err.message });
    }
});

// POST /modules-management/:id/install
router.post('/:id/install', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }

    let entry;
    try {
        // forceRefresh: Install is rare/consequential enough that trusting up
        // to 10 minutes of staleness on "does this module still exist on
        // GitHub" isn't worth it - same reasoning already applied to the
        // requirements check just below.
        const { modules, error: discoveryError } = await discoverModules({ forceRefresh: true });
        if (discoveryError) {
            return res.status(500).json({ success: false, message: `Failed to discover modules from GitHub: ${discoveryError}` });
        }
        entry = modules.find((m) => m.id === id);
    } catch (err) {
        return res.status(500).json({ success: false, message: `Failed to discover modules from GitHub: ${err.message}` });
    }
    if (!entry) {
        return res.status(404).json({ success: false, message: `'${id}' was not found among this org's module repos on GitHub` });
    }

    // Bypasses the cache (forceRefresh) - Install is a rarer, consequential
    // action (clone + npm install + database provisioning), so trusting data
    // that could be up to 10 minutes stale to gate it is a worse trade-off
    // than one extra fresh shallow clone. Runs before anything touches disk,
    // so a refusal here leaves nothing to clean up.
    const { requires, error: requirementsError } = getRequirementsFor(entry, { forceRefresh: true });
    if (requirementsError) {
        return res.status(409).json({
            success: false,
            message: `'${id}''s requirements could not be verified: ${requirementsError}. Try again, ` +
                `or check the module's repo and manifest.`
        });
    }
    const installedIds = new Set(getModules().map((m) => m.id));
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
        appendGitignore(id);
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but could not update .gitignore: ${err.message}. ` +
                `The clone is in place - fix the issue and retry via Update, no need to re-clone.`
        });
    }

    try {
        npmInstallModule(targetPath);
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but its dependencies could not be installed: ${err.message}. ` +
                `The clone is in place - fix the issue and retry via Update, no need to re-clone.`
        });
    }

    try {
        await ensureModuleDatabase(id, targetPath);
    } catch (err) {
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

    res.json({
        success: true,
        message: `Installed '${id}', its dependencies, and provisioned its database.${missingNote} Restart the backend and rebuild the frontend to pick it up:`,
        command: restartRebuildCommand(),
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

    const targetPath = path.join(modulesDir(), id);
    if (!fs.existsSync(targetPath)) {
        return res.status(404).json({ success: false, message: `'${id}' is not installed` });
    }

    const result = spawnSync('git', ['-C', targetPath, 'pull'], { encoding: 'utf8' });
    if (result.status !== 0) {
        return res.status(500).json({ success: false, message: 'git pull failed', error: result.stderr });
    }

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
            return res.status(409).json({
                success: false,
                message: `Pulled '${id}' but it now requires the following module(s), which are not ` +
                    `currently installed: ${missing.join(', ')}. Install those first, then retry via Update.`,
                output: result.stdout
            });
        }
    } catch (err) {
        return res.status(409).json({
            success: false,
            message: `Pulled '${id}' but its requirements could not be checked: ${err.message}.`,
            output: result.stdout
        });
    }

    try {
        npmInstallModule(targetPath);
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Pulled '${id}' but its dependencies could not be installed: ${err.message}.`,
            output: result.stdout
        });
    }

    let dbMessage;
    try {
        const dbResult = await ensureModuleDatabase(id, targetPath);
        if (dbResult.provisioned) {
            dbMessage = 'Database provisioned.';
        } else {
            const columnsAdded = dbResult.schemaSummary ? dbResult.schemaSummary.columnsAdded.length : 0;
            dbMessage = `Database backed up to ${dbResult.backupFile} before re-applying schema` +
                (columnsAdded > 0 ? `, and added ${columnsAdded} new column(s).` : '.');
        }
    } catch (err) {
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

    res.json({
        success: true,
        message: `Updated '${id}'. ${dbMessage}${missingNote} Restart the backend and rebuild the frontend to pick it up:`,
        command: restartRebuildCommand(),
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
// Does not restart the backend or rebuild the frontend itself, same
// reasoning as every other route here - the module stays mounted in the
// currently-running process/bundle until the admin does that themselves.
router.post('/:id/remove', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }
    const active = getModules();
    if (!active.some((m) => m.id === id)) {
        return res.status(404).json({ success: false, message: `'${id}' is not currently installed/active - nothing to remove` });
    }

    // A pure scan over each installed module's own declared "requires" -
    // core never stores or hardcodes which module needs which, it only ever
    // asks each module what it itself declared, edge by edge, on demand.
    const dependents = active.filter((m) => m.id !== id && Array.isArray(m.requires) && m.requires.includes(id));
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

    res.json({
        success: true,
        message: `Removed '${id}' - its database, user, and cloned folder were deleted.` +
            (backupFile ? ' A backup was saved before removal - download it below if you need it.' : '') +
            ` It's still mounted in the currently-running app until you run this:`,
        command: restartRebuildCommand(),
        backupFile: backupFile ? path.basename(backupFile) : null
    });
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
