// Equipment groups (services/equipmentGroupsService.js): who counts, what a person may use, and what modules are told.
// Real SQL; run with scripts/isolated-db.sh, skips otherwise.
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { createEquipmentGroups, ensureEquipmentSchema } = require('../src/core/services/equipmentGroupsService');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_equipment_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('equipmentGroups.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('equipment groups (real SQL)', () => {
    let admin, pool, service, api;
    const ids = {};
    const by = { id: 1, username: 'adm' };

    async function addUser(name, role, { status = 'active', type = 'standard' } = {}) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending)
             VALUES (?, 'x', ?, 'Person', ?, ?, ?, 0)`, [name, name, `${name}@example.org`, status, type]);
        ids[name] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '..', 'install', 'schema.sql'), 'utf8'));
        await ensureEquipmentSchema(pool);      // again, over the tables schema.sql made
        await addUser('adm', 'administrator');
        await addUser('ann', 'facility_user');
        await addUser('ben', 'facility_user');
        await addUser('nolog', 'facility_user', { type: 'no_login' });
        await addUser('gone', 'facility_user', { status: 'inactive' });
        service = createEquipmentGroups({ pool });
        api = service.forModules;
    }, 60000);

    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) {
            await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
            await admin.end();
        }
    });

    let robot, spr, bare;

    test('groups are made with a name, one piece of equipment and the booking switch', async () => {
        robot = await service.create({ name: '  Robot   users ', equipmentId: 7, equipmentName: 'Robot', bookingNeeded: true }, by);
        spr = await service.create({ name: 'SPR users', equipmentId: '9', equipmentName: 'SPR', bookingNeeded: false }, by);
        bare = await service.create({ name: 'Bare group' }, by);
        await expect(service.create({ name: 'SPR users' }, by)).rejects.toMatchObject({ status: 409 });
        await expect(service.create({ name: ' ' }, by)).rejects.toMatchObject({ status: 400 });
        await expect(service.create({ name: 'Odd', equipmentId: 'x' }, by)).rejects.toMatchObject({ status: 400 });
        const groups = await api.groups();
        expect(groups.map((g) => [g.name, g.key, g.bookingNeeded, g.memberIds])).toEqual([
            ['Bare group', `group:${bare}`, false, []], ['Robot users', 'lab:7', true, []], ['SPR users', 'lab:9', false, []]]);
    });

    test('a person can be in several, and keeps their research group', async () => {
        for (const name of ['ann', 'nolog', 'gone']) await service.addMember(robot, ids[name], by);
        await service.addMember(spr, ids.ann, by);
        await service.addMember(spr, ids.ann, by);      // twice is once
        await service.addMember(bare, ids.ben, by);
        await expect(service.addMember(robot, 99999, by)).rejects.toMatchObject({ status: 404 });
        expect((await api.groupsOf(ids.ann)).map((g) => g.name)).toEqual(['Robot users', 'SPR users']);
        const [row] = await pool.query('SELECT group_id FROM setup_users WHERE id = ?', [ids.ann]);
        expect(row.group_id).toBeNull();
        expect((await pool.query('SELECT COUNT(*) AS n FROM setup_groups'))[0].n).toBe(0);
    });

    test('a person sees only the equipment of their own groups; administrators see all', async () => {
        expect(await api.forUser(ids.ann)).toEqual({ all: false, equipment: [
            { key: 'lab:7', equipmentId: 7, name: 'Robot', bookingNeeded: true, groups: [{ id: robot, name: 'Robot users' }] },
            { key: 'lab:9', equipmentId: 9, name: 'SPR', bookingNeeded: false, groups: [{ id: spr, name: 'SPR users' }] }] });
        expect((await api.forUser({ id: ids.ben })).equipment.map((e) => e.key)).toEqual([`group:${bare}`]);
        const all = await api.forUser(ids.adm);
        expect(all.all).toBe(true);
        expect(all.equipment.map((e) => e.name)).toEqual(['Bare group', 'Robot', 'SPR']);
    });

    test('may this user use it', async () => {
        expect(await api.mayUse(ids.ann, 7)).toBe(true);
        expect(await api.mayUse(ids.ann, 'lab:9')).toBe(true);
        expect(await api.mayUse(ids.ben, 7)).toBe(false);
        expect(await api.mayUse(ids.ben, `group:${bare}`)).toBe(true);
        expect(await api.mayUse(ids.adm, 12345)).toBe(true);
        expect(await api.mayUse(ids.nolog, 7)).toBe(true);      // no login, but a person the equipment can be booked for
        expect(await api.mayUse(ids.gone, 7)).toBe(false);
        for (const odd of [null, undefined, '', 'lab:', 'x', -1, {}]) expect(await api.mayUse(ids.adm, odd)).toBe(false);
        expect(await api.mayUse(null, 7)).toBe(false);
    });

    test('inactive people do not count; taken out means gone; the listing still shows who is in the group', async () => {
        expect((await api.members(robot)).map((m) => m.username)).toEqual(['ann', 'nolog']);
        expect((await service.list()).find((g) => g.id === robot).members.map((m) => [m.username, m.status]))
            .toEqual([['ann', 'active'], ['gone', 'inactive'], ['nolog', 'active']]);
        await service.removeMember(robot, ids.ann, by);
        expect(await api.mayUse(ids.ann, 7)).toBe(false);
        expect(await api.mayUse(ids.ann, 9)).toBe(true);
        await service.addMember(robot, ids.ann, by);
    });

    test('an archived group gives nothing and keeps its history', async () => {
        await service.setArchived(robot, true, by);
        expect(await api.mayUse(ids.ann, 7)).toBe(false);
        expect(await api.members(robot)).toEqual([]);
        expect((await api.groups()).find((g) => g.id === robot)).toMatchObject({ archived: true, memberIds: [] });
        expect((await api.forUser(ids.adm)).equipment.map((e) => e.key)).not.toContain('lab:7');
        expect(await api.groupsUsing(7)).toEqual([{ id: robot, name: 'Robot users', archived: true }]);
        await service.setArchived(robot, false, by);
        expect(await api.mayUse(ids.ann, 7)).toBe(true);
    });

    test('two groups may share a piece of equipment: listed once, booked if either says so', async () => {
        const more = await service.create({ name: 'SPR training', equipmentId: 9, equipmentName: 'SPR', bookingNeeded: true }, by);
        await service.addMember(more, ids.ann, by);
        const piece = (await api.forUser(ids.ann)).equipment.find((e) => e.key === 'lab:9');
        expect(piece.bookingNeeded).toBe(true);
        expect(piece.groups.map((g) => g.name)).toEqual(['SPR training', 'SPR users']);
        expect((await api.groupsUsing('9')).map((g) => g.id).sort()).toEqual([spr, more].sort());
        expect(await api.groupsUsing(8)).toEqual([]);
    });

    test('a new name in Lab follows, and changes are recorded', async () => {
        await service.renameEquipment([{ id: 7, name: 'Robot 2' }, { id: 'x', name: 'no' }]);
        expect((await api.groups()).find((g) => g.id === robot).equipmentName).toBe('Robot 2');
        const rows = await pool.query("SELECT new_value, old_value FROM core_grant_changes WHERE module_id = 'core:equipment' AND subject_type = 'user' AND subject_id = ?", [ids.ann]);
        expect(rows.filter((r) => r.new_value === 'member').length).toBeGreaterThanOrEqual(3);
        expect(rows.filter((r) => r.old_value === 'member').length).toBe(1);
    });
});
