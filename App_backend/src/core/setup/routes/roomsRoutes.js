// Users & Groups -> Rooms: /api/rooms. Everybody signed in may read the list (the room pickers of the modules use it);
// those who may change research groups may add and rename rooms.
const express = require('express');
const { RoomError } = require('../../services/roomsService');

const WRITERS = ['developer', 'administrator', 'facility_manager'];

function createRoomsRouter({ service, authenticate, checkRole, logger = console }) {
    const router = express.Router();
    const answer = (what, work) => async (req, res) => {
        try {
            res.json({ success: true, ...(await work(req)) });
        } catch (err) {
            if (err instanceof RoomError) return res.status(err.status).json({ success: false, message: err.message });
            logger.error(`rooms: could not ${what}: ${err.message}`);
            return res.status(500).json({ success: false, message: `Could not ${what}.` });
        }
    };

    router.get('/', authenticate, answer('load the rooms', async () => ({ rooms: await service.list() })));
    router.post('/', authenticate, checkRole(WRITERS), answer('add the room', async (req) => ({ room: await service.add((req.body || {}).name) })));
    router.put('/:id', authenticate, checkRole(WRITERS), answer('rename the room', async (req) => ({ room: await service.rename(req.params.id, (req.body || {}).name) })));
    return router;
}

module.exports = { createRoomsRouter };
