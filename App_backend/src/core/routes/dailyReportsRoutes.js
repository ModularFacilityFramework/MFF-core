// The Daily reports page: /api/daily-reports. Who may open it is Page Access's "Daily reports" (developer and
// administrator always; others as set there); what is shown of a report is only the modules the viewer can open. Who
// receives it is set by developers and administrators.
const express = require('express');
const { mayOpenCorePage } = require('../services/corePages');
const { fixedRoles, holdsFixedRole } = require('../services/fixedRoles');
const { ReportError } = require('../services/dailyReportService');

// answerWithinMs: how long "make today's report now" keeps the browser waiting before the report goes on by itself
// (web servers in front of MFF give up on a request after a while)
function createDailyReportsRouter({ reports, pool, authenticate, checkRole, superuserRole, logger = console, answerWithinMs = 25000 }) {
    const router = express.Router();
    const mayOpen = async (req, res, next) => {
        try {
            const [page] = await pool.query("SELECT allowed_roles, is_enabled FROM setup_page_access WHERE page_key = 'daily_reports'");
            if (mayOpenCorePage(page || { is_enabled: 0 }, req.user.roles || [], fixedRoles(superuserRole))) return next();
            return res.status(403).json({ success: false, message: 'You do not have access to Daily reports.' });
        } catch (err) {
            logger.error(`daily reports: could not check access: ${err.message}`);
            return res.status(500).json({ success: false, message: 'Could not check your access.' });
        }
    };
    const readers = [authenticate, mayOpen];
    const managers = [authenticate, checkRole(['developer', 'administrator'])];

    const answer = (what, work) => async (req, res) => {
        try {
            const out = await work(req, res);
            if (out) res.json({ success: true, ...out });
        } catch (err) {
            if (err instanceof ReportError) return res.status(err.status).json({ success: false, message: err.message });
            logger.error(`daily reports: could not ${what}: ${err.message}`);
            return res.status(500).json({ success: false, message: `Could not ${what}.` });
        }
        return undefined;
    };

    router.get('/', readers, answer('load the daily reports', async (req) => ({
        reports: await reports.list(req.user, req.query.search),
        recipients: await reports.recipients(),
        mayManage: holdsFixedRole(req.user, superuserRole),
        making: reports.isMaking(req.user)
    })));
    router.post('/now', readers, answer('make the report', async (req) => {
        const made = reports.makeNow(req.user);
        let timer;
        const later = new Promise((resolve) => { timer = setTimeout(resolve, answerWithinMs, null); });
        try {
            const report = await Promise.race([made, later]);
            if (report) return { report };
        } finally {
            clearTimeout(timer);
        }
        made.catch((err) => logger.error(`daily reports: could not make the report: ${err.message}`));
        return { report: null };
    }));
    router.put('/recipients/:userId', managers, answer('add the recipient', async (req) => { await reports.addRecipient(req.params.userId); return {}; }));
    router.delete('/recipients/:userId', managers, answer('remove the recipient', async (req) => { await reports.removeRecipient(req.params.userId); return {}; }));
    router.get('/:id', readers, answer('open the report', async (req) => ({ report: await reports.get(req.user, req.params.id) })));
    router.get('/:id/pdf', readers, answer('make the PDF', async (req, res) => {
        const file = await reports.pdf(req.user, req.params.id);
        res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Cache-Control': 'no-store' });
        res.send(file.content);
        return null;
    }));

    return router;
}

module.exports = { createDailyReportsRouter };
