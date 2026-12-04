// /api/suppliers. Names and tags (for pickers) are for every signed-in user; the full record with contacts and account
// number is for the roles that keep it; deleting is for fewer of them (services/suppliersService.js).
const express = require('express');
const { handled } = require('../services/serviceError');
const { SUPPLIER_WRITE_ROLES, SUPPLIER_DELETE_ROLES } = require('../services/suppliersService');

function createSuppliersRouter({ service, authenticate, checkRole, logger = console }) {
    const router = express.Router();
    router.use(authenticate);
    const route = (handler) => handled('suppliers', handler, logger);
    const keeper = checkRole(SUPPLIER_WRITE_ROLES);
    const remover = checkRole(SUPPLIER_DELETE_ROLES);
    const done = (res) => res.json({ success: true });

    router.get('/names', route(async (req, res) => res.json(await service.names())));
    router.get('/tags', route(async (req, res) => res.json(await service.listTags())));
    router.post('/tags', keeper, route(async (req, res) => res.status(201).json(await service.createTag(req.body))));
    router.put('/tags/:id', keeper, route(async (req, res) => res.json(await service.updateTag(req.params.id, req.body))));
    router.delete('/tags/:id', remover, route(async (req, res) => { await service.removeTag(req.params.id); done(res); }));

    router.get('/', keeper, route(async (req, res) => res.json(await service.list())));
    router.post('/', keeper, route(async (req, res) => res.status(201).json(await service.create(req.body))));
    router.put('/:id', keeper, route(async (req, res) => res.json(await service.update(req.params.id, req.body))));
    router.delete('/:id', remover, route(async (req, res) => { await service.remove(req.params.id); done(res); }));
    return router;
}

module.exports = { createSuppliersRouter };
