// The numbers of core's own line in the daily report.
const fs = require('fs');

function createCoreNumbers({ pool, getModules, folders, health, hasDatabase }) {
    return async function coreNumbers(day) {
        const [signins] = await pool.query('SELECT failures FROM core_signin_failures WHERE day = ?', [day]);
        const [tickets] = await pool.query("SELECT COUNT(*) AS n FROM core_tickets WHERE status <> 'resolved'");
        // installed modules whose last install or update is not finished, as Setup -> Modules says it
        const checker = health || require('./moduleHealth').getModuleHealth();
        const installed = (folders || require('./moduleLoader').moduleFolders)().filter((f) => fs.existsSync(f.moduleDir));
        const provisioned = hasDatabase || ((id) => !!require('./moduleDatabaseProvisioner').readModuleDbCredentials(id));
        const labels = new Map(getModules().map((m) => [m.id, m.label || m.id]));
        const unfinished = installed
            // loaded, or installed and then not loading; a folder only put there is not an update
            .filter((f) => labels.has(f.name) || checker.hasRecordedFailure(f.name) || provisioned(f.name))
            .filter((f) => checker.reasons(f.name).length > 0)
            .map((f) => labels.get(f.name) || f.name)
            .sort();
        return { failures: Number(signins ? signins.failures : 0), tickets: Number(tickets.n), unfinished };
    };
}

module.exports = { createCoreNumbers };
