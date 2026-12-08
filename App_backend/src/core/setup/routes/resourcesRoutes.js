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
        if (err instanceof ResourceError) return res.status(err.status).json({ success: false, message: err.message });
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

module.exports = router;
