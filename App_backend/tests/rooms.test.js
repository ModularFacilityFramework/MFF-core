// The one list of rooms (services/roomsService.js, setup/routes/roomsRoutes.js), on a small in-memory stand-in for the
// table: names are trimmed, unique (capitals ignored), renamed never deleted; modules read through coreApi.rooms.
const request = require('supertest');
const express = require('express');
const { createRooms, RoomError } = require('../src/core/services/roomsService');
const { createRoomsRouter } = require('../src/core/setup/routes/roomsRoutes');

// the few statements the service uses, over an array of rows (the real column is case-insensitive unique)
function fakePool() {
    const rows = [];
    let next = 1;
    const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    return {
        rows,
        async query(sql, params = []) {
            if (/^SELECT id, name FROM core_rooms WHERE id = \?/.test(sql)) return rows.filter((r) => r.id === Number(params[0])).map((r) => ({ ...r }));
            if (/^SELECT id, name FROM core_rooms WHERE name = \?/.test(sql)) return rows.filter((r) => same(r.name, params[0])).map((r) => ({ ...r }));
            if (/^SELECT id FROM core_rooms WHERE name = \?/.test(sql)) return rows.filter((r) => same(r.name, params[0])).map((r) => ({ id: r.id }));
            if (/^SELECT id, name FROM core_rooms$/.test(sql)) return rows.map((r) => ({ ...r }));
            if (/^INSERT INTO core_rooms/.test(sql)) { const row = { id: next++, name: params[0] }; rows.push(row); return { insertId: row.id }; }
            if (/^UPDATE core_rooms SET name/.test(sql)) { rows.find((r) => r.id === Number(params[1])).name = params[0]; return {}; }
            throw new Error(`unexpected SQL: ${sql}`);
        }
    };
}

describe('rooms service', () => {
    let service;
    beforeEach(() => { service = createRooms({ pool: fakePool() }); });

    test('adds, lists in natural order, finds one and renames', async () => {
        const a = await service.add('  Room   10 ');
        await service.add('Room 2');
        expect(a.name).toBe('Room 10');
        expect((await service.list()).map((r) => r.name)).toEqual(['Room 2', 'Room 10']);
        expect(await service.item(String(a.id))).toEqual(a);
        expect(await service.item('x')).toBeNull();
        expect(await service.item(999)).toBeNull();
        expect(await service.rename(a.id, 'Cold room')).toEqual({ id: a.id, name: 'Cold room' });
        expect((await service.item(a.id)).name).toBe('Cold room');
    });

    test('refuses an empty name, a name that is there (capitals ignored) and a room that does not exist', async () => {
        await service.add('Lab 1');
        await expect(service.add('   ')).rejects.toMatchObject({ status: 400 });
        await expect(service.add('lab 1')).rejects.toMatchObject({ status: 409 });
        const b = await service.add('Lab 2');
        await expect(service.rename(b.id, 'LAB 1')).rejects.toBeInstanceOf(RoomError);
        await expect(service.rename(b.id, 'Lab 2')).resolves.toEqual({ id: b.id, name: 'Lab 2' });   // its own name again is fine
        await expect(service.rename(404, 'Anything')).rejects.toMatchObject({ status: 404 });
    });

    test('ensure brings a module\'s rooms in once and gives back the ids', async () => {
        const first = await service.ensure(['Lab 1', 'lab 1', ' Lab 2 ', '']);
        expect(first.map((r) => r.name)).toEqual(['Lab 1', 'Lab 2']);
        const again = await service.ensure(['Lab 2', 'Cold room']);
        expect(again.map((r) => r.name)).toEqual(['Cold room', 'Lab 2']);
        expect(again.find((r) => r.name === 'Lab 2').id).toBe(first.find((r) => r.name === 'Lab 2').id);
        expect((await service.list())).toHaveLength(3);
        expect(await service.ensure(null)).toEqual([]);
        expect(Object.keys(service.forModules).sort()).toEqual(['ensure', 'item', 'list']);
    });
});

describe('rooms routes', () => {
    const app = (roles) => {
        const a = express();
        a.use(express.json());
        const service = createRooms({ pool: fakePool() });
        const authenticate = (req, res, next) => { req.user = { id: 1, roles }; next(); };
        const checkRole = (allowed) => (req, res, next) => (req.user.roles.some((r) => allowed.includes(r)) ? next() : res.status(403).json({ success: false }));
        a.use('/rooms', createRoomsRouter({ service, authenticate, checkRole, logger: { error() {} } }));
        return a;
    };

    test('everybody signed in reads; staff who change groups add and rename', async () => {
        const manager = app(['facility_manager']);
        const made = await request(manager).post('/rooms').send({ name: 'Lab 1' });
        expect(made.body.room).toEqual({ id: 1, name: 'Lab 1' });
        expect((await request(manager).put('/rooms/1').send({ name: 'Lab 1A' })).body.room.name).toBe('Lab 1A');
        expect((await request(manager).post('/rooms').send({ name: 'lab 1a' })).status).toBe(409);
        expect((await request(manager).get('/rooms')).body.rooms).toEqual([{ id: 1, name: 'Lab 1A' }]);
        const user = app(['facility_user']);
        expect((await request(user).get('/rooms')).status).toBe(200);
        expect((await request(user).post('/rooms').send({ name: 'X' })).status).toBe(403);
        expect((await request(user).put('/rooms/1').send({ name: 'X' })).status).toBe(403);
    });
});
