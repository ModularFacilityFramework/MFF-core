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
const { modulesDir } = require('../../services/moduleLoader');
const { getModules } = require('../../services/moduleRegistry');
const { ensureModuleDatabase } = require('../../services/moduleDatabaseProvisioner');

const MODULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const registryPath = path.join(__dirname, '..', '..', 'config', 'modulesRegistry.json');
const repoRoot = path.join(__dirname, '..', '..', '..', '..', '..');

function readRegistry() {
    if (!fs.existsSync(registryPath)) return [];
    return JSON.parse(fs.readFileSync(registryPath, 'utf8'));
}

function appendGitignore(moduleId) {
    const gitignorePath = path.join(repoRoot, '.gitignore');
    const line = `App_frontend/src/core/${moduleId}/`;
    const existing = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    if (existing.includes(line)) return;
    fs.appendFileSync(gitignorePath, `${line}\n`);
}

// A module can ship its own .eslintrc.json for its own standalone dev harness
// - CRA's build-time eslint pass picks it up too, since it's physically
// inside App_frontend/src, and resolves a second, conflicting copy of
// eslint-config-react-app ("Plugin react was conflicted"). Same fix pattern
// as appendGitignore - see App_frontend/.eslintignore's own header comment
// for why there's no safe static fallback for this one.
function appendEslintIgnore(moduleId) {
    const eslintIgnorePath = path.join(repoRoot, 'App_frontend', '.eslintignore');
    const line = `src/core/${moduleId}/`;
    const existing = fs.existsSync(eslintIgnorePath) ? fs.readFileSync(eslintIgnorePath, 'utf8') : '';
    if (existing.includes(line)) return;
    fs.appendFileSync(eslintIgnorePath, `${line}\n`);
}

const staffOnly = [authenticateToken, checkRole(['developer', 'administrator'])];

// GET /modules-management/available - registry entries not yet installed
router.get('/available', ...staffOnly, (req, res) => {
    try {
        const registry = readRegistry();
        const installedIds = new Set(getModules().map((m) => m.id));
        const available = registry.filter((m) => !installedIds.has(m.id));
        res.json({ success: true, available });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to read module registry', error: err.message });
    }
});

// POST /modules-management/:id/install
router.post('/:id/install', ...staffOnly, async (req, res) => {
    const { id } = req.params;
    if (!MODULE_ID_PATTERN.test(id)) {
        return res.status(400).json({ success: false, message: 'Invalid module id' });
    }

    const entry = readRegistry().find((m) => m.id === id);
    if (!entry) {
        return res.status(404).json({ success: false, message: `'${id}' is not in the module registry` });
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

    appendGitignore(id);
    appendEslintIgnore(id);

    try {
        await ensureModuleDatabase(id, targetPath);
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Cloned '${id}' but its database could not be provisioned: ${err.message}. ` +
                `The clone is in place - fix the issue (see docs/module-database-provisioning.md) and retry via Update, no need to re-clone.`
        });
    }

    res.json({
        success: true,
        message: `Installed '${id}' and provisioned its database. Restart the backend to pick it up, and rebuild the frontend to include its UI.`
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

    let dbMessage;
    try {
        const dbResult = await ensureModuleDatabase(id, targetPath);
        dbMessage = dbResult.provisioned
            ? 'Database provisioned.'
            : `Database backed up to ${dbResult.backupFile} before re-applying schema.`;
    } catch (err) {
        return res.status(500).json({
            success: false,
            message: `Pulled '${id}' but its database could not be updated: ${err.message}. ` +
                `See docs/module-database-provisioning.md.`,
            output: result.stdout
        });
    }

    res.json({
        success: true,
        message: `Updated '${id}'. ${dbMessage} Restart the backend to pick up backend changes, and rebuild the frontend to pick up UI changes.`,
        output: result.stdout
    });
});

module.exports = router;
