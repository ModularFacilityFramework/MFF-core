// Which version of the web app this deployment is serving now, for the pages already open: GET <api>/app-version,
// read by App_frontend/src/core/appUpdate.js, which reloads a page left over from an older version.
//
// version changes with every new frontend build (asset-manifest.json of the build being served), core update (commit
// count) and module version; a plain restart leaves it alone. assets are the build's two entry files, so a page can
// tell it is old even on its first question. Both are null while there is no complete build (one being written, or a
// development server). updating is true while a module Install/Update/Remove or Update all is not finished, a restart
// that still has to be done by hand included: a page must not reload into that.
//
// No sign-in (the login page asks too): it tells nothing beyond file names anyone can already fetch.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ENTRY = /(?:^|\/)static\/(?:js|css)\/main\.[A-Za-z0-9_.-]+\.(?:js|css)$/;

function createAppVersionService({ buildDir, revision = '', modules = () => [], job = () => null, startedAt = Date.now() }) {
    let read = { mtimeMs: null, assets: null };

    function build() {
        try {
            // no index.html: a build is being written, or there is none
            fs.statSync(path.join(buildDir, 'index.html'));
            const file = path.join(buildDir, 'asset-manifest.json');
            const { mtimeMs } = fs.statSync(file);
            if (mtimeMs !== read.mtimeMs) {
                const entries = JSON.parse(fs.readFileSync(file, 'utf8')).entrypoints;
                const assets = (Array.isArray(entries) ? entries : []).filter((e) => typeof e === 'string' && ENTRY.test(e)).sort();
                read = { mtimeMs, assets: assets.some((a) => a.endsWith('.js')) ? assets : null };
            }
            return read.assets ? read : null;
        } catch (_) {
            return null;
        }
    }

    function updating() {
        let current = null;
        try { current = job(); } catch (_) { return false; }
        if (!current) return false;
        if (['updating', 'building', 'swapping', 'restarting'].includes(current.status)) return true;
        // finished by hand: true until this process has been replaced
        return current.status === 'needs_manual_restart' && Number(current.finishedAt) >= startedAt;
    }

    function get() {
        const now = build();
        const installed = modules().map((m) => `${m.id}@${m.version}`).sort();
        return {
            version: now
                ? crypto.createHash('sha256').update(JSON.stringify([now.assets, now.mtimeMs, String(revision), installed])).digest('hex').slice(0, 16)
                : null,
            assets: now ? now.assets : null,
            updating: updating()
        };
    }

    return { get };
}

module.exports = { createAppVersionService };
