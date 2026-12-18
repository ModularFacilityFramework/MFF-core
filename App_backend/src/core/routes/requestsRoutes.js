// /api/requests: the "Request a feature or change" box (any signed-in user) and Support -> Requests (own requests for a user,
// every request for staff, who also set the state, the assignee and write notes). GET /requests/open is the read-only list of
// what is still open, for administrators and developers (master reads it through prod-mff-core).
const express = require('express');
const { RequestError } = require('../services/requestsService');
const { isAdministrator } = require('../services/staffAccess');

const STAFF = ['developer', 'administrator'];
const mayAct = (user, superuserRole) => isAdministrator(user, superuserRole) || (user.roles || []).some((r) => STAFF.includes(r));

function createRequestsRouter({ service, authenticate, superuserRole = '', logger = console }) {
    const router = express.Router();
    const viewer = (req) => ({ userId: req.user.id, staff: mayAct(req.user, superuserRole) });
    const answer = (what, work, status = 200) => async (req, res) => {
        try {
            res.status(status).json({ success: true, ...(await work(req)) });
        } catch (err) {
            if (err instanceof RequestError) return res.status(err.status).json({ success: false, message: err.message });
            logger.error(`requests: could not ${what}: ${err.message}`);
            return res.status(500).json({ success: false, message: `Could not ${what}.` });
        }
    };
    const onlyStaff = (req, res, next) => (mayAct(req.user, superuserRole) ? next() : res.status(403).json({ success: false, message: 'Only an administrator or developer can do this.' }));

    router.get('/open', authenticate, onlyStaff, answer('list the open requests', async () => ({ requests: await service.open() })));
    router.get('/', authenticate, answer('load the requests', async (req) => ({ requests: await service.list(viewer(req)), staff: viewer(req).staff })));
    router.post('/', authenticate, answer('save the request', async (req) => {
        const b = req.body || {};
        return { request: await service.create({ userId: req.user.id, text: b.text, pagePath: b.pagePath, pageTitle: b.pageTitle, projectLabel: b.projectLabel }) };
    }, 201));
    router.get('/:id', authenticate, answer('load the request', (req) => service.details(req.params.id, viewer(req))));
    router.post('/:id/notes', authenticate, answer('save the note', (req) => service.addNote(req.params.id, viewer(req), (req.body || {}).note)));
    router.put('/:id/status', authenticate, onlyStaff, answer('change the state', async (req) => ({ request: await service.setStatus(req.params.id, (req.body || {}).status) })));
    router.put('/:id/assign', authenticate, onlyStaff, answer('assign the request', async (req) => ({ request: await service.assign(req.params.id, (req.body || {}).userId) })));
    return router;
}

module.exports = { createRequestsRouter };
