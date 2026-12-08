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
        if (err instanceof ResourceError || err instanceof linux.LinuxError) return res.status(err.status).json({ success: false, message: err.message });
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

// ── Linux accounts (services/linuxRegisterService.js): only where a module that manages machines is installed. Core
// compares; nothing on a machine is changed.
const withLinux = (req, res, next) => (linux.available()
    ? next()
    : res.status(404).json({ success: false, message: 'No installed module manages Linux accounts.' }));
const idOrNull = (value) => (value === undefined || value === null || value === '' ? null : Number(value));
// after a change, compare again without making the screen wait
const compareAgain = () => { linux.check(); };

router.get('/linux', ...admins, answer('read the Linux accounts', async () => (
    linux.available() ? { available: true, ...(await linux.overview()) } : { available: false }
)));
router.post('/linux/check', ...admins, withLinux, answer('check the machines', async () => {
    compareAgain();
    return { checking: true };
}));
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
router.put('/linux/grants', ...admins, withLinux, answer('save the setting', async (req) => {
    const { kind, id, enabled } = req.body || {};
    return { changed: await linux.setGrant(kind, Number(id), enabled, req.user) };
}));
router.put('/linux/settings', ...admins, withLinux, answer('save the Linux settings', async (req) => {
    const settings = await linux.saveSettings(req.body || {});
    compareAgain();
    return { settings };
}));

module.exports = router;
