// Users & Groups -> Resources (services/resourcesService.js). developer and administrator only.
const express = require('express');
const router = express.Router();
const pool = require('../../config/database');
const config = require('../../config/app');
const cache = require('../../services/cache');
const moduleAccess = require('../../services/moduleAccessService');
const moduleRestrictions = require('../../services/moduleRestrictions');
const { getModules } = require('../../services/moduleRegistry');
const { getDeclaredPagesLive } = require('../../services/moduleLoader');
const { authenticateToken, checkRole } = require('../../middleware/auth');
const { createResourcesService, ResourceError } = require('../../services/resourcesService');
const linux = require('../../services/linuxRegisterService');
const jobs = require('../../services/jobAccessService');

const service = createResourcesService({
    pool, moduleAccess, getModules,
    getDeclaredPages: (m) => getDeclaredPagesLive(m.id, m.declaredPages),
    isPrivate: (id) => moduleRestrictions.isPrivate(id),
    superuserRole: config.superuserRole
});
const admins = [authenticateToken, checkRole(['developer', 'administrator'])];
const LISTS = ['users', 'groups', 'roles'];

const answer = (what, fn) => async (req, res) => {
    try {
        res.json({ success: true, ...(await fn(req)) });
    } catch (err) {
        if (err instanceof ResourceError || err instanceof linux.LinuxError || err instanceof jobs.JobError) return res.status(err.status).json({ success: false, message: err.message });
        console.error(`Resources: could not ${what}:`, err.message);
        res.status(500).json({ success: false, message: `Could not ${what}.` });
    }
};

// GET /resources?list=users|groups|roles
router.get('/', ...admins, answer('read the list', async (req) => {
    const list = LISTS.includes(req.query.list) ? req.query.list : 'users';
    return { list, modules: service.modules(), rows: await service.rows(list), self: Number(req.user.id), lockedRoles: moduleAccess.getLockedRoles() };
}));

// GET /resources/pages?kind=user|group|role&id=&module=
router.get('/pages', ...admins, answer('read the pages', (req) => service.pages(String(req.query.kind), Number(req.query.id), String(req.query.module))));

// PUT /resources/storage { kind, id, enabled }
router.put('/storage', ...admins, answer('save the storage setting', async (req) => {
    const { kind, id, enabled } = req.body || {};
    const changed = await service.setStorage(kind, Number(id), enabled, req.user);
    try { cache.del('users:all:default'); } catch (_) {}
    return { changed };
}));

// ── Linux accounts (services/linuxRegisterService.js): only where a module that manages machines is installed. A
// machine is changed only where it has been switched on, and only after a yes.
const withLinux = (req, res, next) => (linux.available()
    ? next()
    : res.status(404).json({ success: false, message: 'No installed module manages Linux accounts.' }));
const idOrNull = (value) => (value === undefined || value === null || value === '' ? null : Number(value));
// after a change, compare again (and close what was switched off) without making the screen wait
const compareAgain = () => { linux.sync(); };

router.get('/linux', ...admins, answer('read the Linux accounts', async () => (
    linux.available() ? { available: true, ...(await linux.overview()) } : { available: false }
)));
router.get('/linux/candidate', ...admins, withLinux, answer('look for the account', (req) => linux.candidate({
    userId: idOrNull(req.query.userId), name: req.query.name
})));
router.post('/linux/accounts', ...admins, withLinux, answer('record the account', async (req) => {
    const { userId, name, kind, uid, takeOver } = req.body || {};
    const account = await linux.add({ userId: idOrNull(userId), name, kind, uid, takeOver }, req.user);
    compareAgain();
    return { account };
}));
router.put('/linux/accounts/:id', ...admins, withLinux, answer('save the account', async (req) => {
    await linux.change(Number(req.params.id), req.body || {}, req.user);
    compareAgain();
    return {};
}));
router.post('/linux/accounts/:id/end-sessions', ...admins, withLinux, answer('end the sessions', async (req) => {
    const result = await linux.endSessions(Number(req.params.id), req.user);
    return {
        ...result,
        message: result.failed.length
            ? `Not all were ended. ${result.failed.map((f) => `${f.name} (${f.reason})`).join('; ')}`
            : 'The sessions were ended.'
    };
}));
router.put('/linux/machines/:id', ...admins, withLinux, answer('save the machine setting', async (req) => {
    const { testMachine, signIn } = req.body || {};
    if (signIn !== undefined) await linux.setSignInRule(req.params.id, signIn, req.user);
    else await linux.setTestMachine(req.params.id, testMachine, req.user);
    compareAgain();
    return {};
}));
router.post('/linux/apply', ...admins, withLinux, answer('make the changes', async (req) => {
    const result = await linux.apply((req.body || {}).expect, req.user);
    return {
        ...result,
        message: result.failed.length
            ? `Not all was done. ${result.failed.map((f) => `${f.name} (${f.reason})`).join('; ')}`
            : 'The changes were made.'
    };
}));
// The two boxes of a Windows computer: "Save and apply" saves them and applies them, and answers for each person changed.
// It only says "applied" when everyone is: otherwise who is blocked, failed or waiting is named, each with the reason.
const NOT_DONE = [['blocked', 'Blocked'], ['failed', 'Failed'], ['waiting', 'Waiting']];
const windowsAnswer = (result) => {
    const parts = NOT_DONE.map(([state, word]) => {
        const who = result.notDone.filter((p) => p.state === state);
        return who.length ? `${word}: ${who.map((p) => `${p.name} (${String(p.reason || '').replace(/\.$/, '')})`).join('; ')}.` : '';
    }).filter(Boolean);
    return { ...result, message: parts.length ? `Saved, but not everyone is done. ${parts.join(' ')}` : 'Saved and applied.' };
};
router.put('/linux/windows/:id/access', ...admins, withLinux, answer('save the Windows computer', async (req) => (
    windowsAnswer(await linux.saveWindowsAccess(req.params.id, req.body || {}, req.user))
)));
router.delete('/linux/windows/:id/people/:login', ...admins, withLinux, answer('delete the person from the Windows computer', async (req) => (
    windowsAnswer(await linux.deleteWindowsPerson(req.params.id, req.params.login, req.user))
)));
// Setting a Windows computer up and undoing it: started here, done by the machine module over minutes.
const startRun = (action, what) => answer(what, async (req) => {
    const result = await linux.runWindowsSetup(req.params.id, action, req.user);
    return { ...result, message: result.started ? null : `Not started: ${result.reason}` };
});
router.post('/linux/windows/:id/setup', ...admins, withLinux, startRun('setup', 'set up the computer'));
router.post('/linux/windows/:id/undo', ...admins, withLinux, startRun('undo', 'undo the setup'));
router.put('/linux/signin', ...admins, withLinux, answer('save the sign-in setting', async (req) => {
    const { kind, id, machineId, enabled } = req.body || {};
    const changed = await linux.setSignIn(kind, Number(id), machineId, enabled, req.user);
    compareAgain();
    return { changed };
}));
router.put('/linux/grants', ...admins, withLinux, answer('save the setting', async (req) => {
    const { kind, id, enabled } = req.body || {};
    return { changed: await linux.setGrant(kind, Number(id), enabled, req.user) };
}));
router.put('/linux/settings', ...admins, withLinux, answer('save the Linux settings', async (req) => {
    const settings = await linux.saveSettings(req.body || {});
    compareAgain();
    return { settings };
}));

// ── the job system (services/jobAccessService.js): only where a module that runs it is installed.
const withJobs = (req, res, next) => (jobs.available()
    ? next()
    : res.status(404).json({ success: false, message: 'No installed module runs a job system.' }));

router.get('/jobs', ...admins, answer('read the job system', async () => (
    jobs.available() ? { available: true, ...(await jobs.overview()) } : { available: false }
)));
router.post('/jobs/users/:id/preview', ...admins, withJobs, answer('read what would be run', (req) => (
    jobs.preview(Number(req.params.id), req.body || {}, req.user)
)));
router.put('/jobs/users/:id', ...admins, withJobs, answer('save the job system setting', async (req) => {
    await jobs.setUser(Number(req.params.id), req.body || {}, req.user);
    return {};
}));
router.put('/jobs/grants', ...admins, withJobs, answer('save the setting', async (req) => {
    const { kind, id, enabled } = req.body || {};
    return { changed: await jobs.setGrant(kind, Number(id), enabled, req.user) };
}));
router.put('/jobs/draining', ...admins, withJobs, answer('save the draining setting', async (req) => {
    await jobs.setDrainBehind((req.body || {}).enabled, req.user);
    jobs.sync();
    return {};
}));

module.exports = router;
