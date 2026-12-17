// Users & Groups -> Equipment groups: /api/equipment-groups. The staff may look; those who may change research groups
// may change these (not one in a computer's "Administrators" box: developers and administrators only, the service says
// so). Lab's list of equipment is asked for as the signed-in user, so Lab's own page check applies.
const express = require('express');
const { EquipmentError } = require('../../services/equipmentGroupsService');

const READERS = ['developer', 'administrator', 'facility_manager', 'facility_staff'];
const WRITERS = ['developer', 'administrator', 'facility_manager'];

// callLab(authorization, path) -> callModule's { ok, status, data, error, notInstalled };
// computersOf(groupId) -> the computers the group is on, and how each member stands there
function createEquipmentGroupsRouter({ service, authenticate, checkRole, callLab, computersOf = async () => [], logger = console }) {
    const router = express.Router();
    const readers = [authenticate, checkRole(READERS)];
    const writers = [authenticate, checkRole(WRITERS)];

    const answer = (what, work) => async (req, res) => {
        try {
            res.json({ success: true, ...(await work(req)) });
        } catch (err) {
            if (err instanceof EquipmentError) return res.status(err.status).json({ success: false, message: err.message });
            logger.error(`equipment groups: could not ${what}: ${err.message}`);
            return res.status(500).json({ success: false, message: `Could not ${what}.` });
        }
    };

    const unavailable = (result) => (result.notInstalled ? 'Lab is not installed.'
        : (result.status === 403 ? 'You need access to Lab\'s Equipment page to choose from its list.' : 'Lab did not answer.'));

    // The equipment chosen, with Lab's own name for it. Unchanged equipment is kept as it is when Lab cannot be asked.
    async function chosen(req, before) {
        const input = req.body || {};
        const id = input.equipmentId;
        const fields = { name: input.name, equipmentId: id, bookingNeeded: input.bookingNeeded };
        if (id === null || id === undefined || id === '') return { ...fields, equipmentId: null };
        if (!/^\d+$/.test(String(id))) throw new EquipmentError(400, 'Unknown equipment.');
        const kept = before && Number(before.equipment_id) === Number(id);
        const result = await callLab(req.headers.authorization, `/external/equipment/${Number(id)}`);
        if (result.ok && result.data && result.data.name) return { ...fields, equipmentName: result.data.name };
        if (kept) return { ...fields, equipmentName: before.equipment_name };
        if (result.status === 404 && !result.notInstalled) throw new EquipmentError(400, 'Lab no longer has that equipment.');
        throw new EquipmentError(409, unavailable(result));
    }

    router.get('/', readers, answer('load the equipment groups', async (req) => ({ groups: await service.listFor(req.user) })));

    router.get('/equipment', readers, answer('load Lab\'s equipment', async (req) => {
        const result = await callLab(req.headers.authorization, '/external/equipment');
        if (!result.ok || !Array.isArray(result.data)) return { available: false, reason: unavailable(result), equipment: [] };
        await service.renameEquipment(result.data);
        return {
            available: true,
            equipment: result.data.map((e) => ({ id: Number(e.id), name: e.name, serialNumber: e.serial_number || null, status: e.status || null }))
        };
    }));

    router.get('/:id/computers', readers, answer('load the computers of the group', async (req) => {
        const row = await service.existing(req.params.id);
        return { computers: await computersOf(Number(row.id)) };
    }));

    router.post('/', writers, answer('create the equipment group', async (req) => ({ id: await service.create(await chosen(req, null), req.user) })));
    router.put('/:id', writers, answer('save the equipment group', async (req) => {
        const before = await service.existing(req.params.id);
        await service.update(before.id, await chosen(req, before), req.user);
        return {};
    }));
    router.patch('/:id/archive', writers, answer('archive the equipment group', async (req) => { await service.setArchived(req.params.id, true, req.user); return {}; }));
    router.patch('/:id/restore', writers, answer('restore the equipment group', async (req) => { await service.setArchived(req.params.id, false, req.user); return {}; }));
    router.put('/:id/members/:userId', writers, answer('add the person', async (req) => { await service.addMember(req.params.id, req.params.userId, req.user); return {}; }));
    router.delete('/:id/members/:userId', writers, answer('take the person out', async (req) => { await service.removeMember(req.params.id, req.params.userId, req.user); return {}; }));

    return router;
}

module.exports = { createEquipmentGroupsRouter };
