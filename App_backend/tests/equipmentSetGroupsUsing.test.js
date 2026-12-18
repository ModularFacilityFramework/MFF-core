// coreApi.equipment.setGroupsUsing (Lab's "Equipment groups" choice), on a small in-memory stand-in for the tables.
const { createEquipmentGroups, EquipmentError } = require('../src/core/services/equipmentGroupsService');

function fakePool(groups) {
    const history = [];
    const rows = groups.map((g) => ({ booking_needed: 0, archived_at: null, equipment_name: null, equipment_id: null, ...g }));
    return {
        rows, history,
        async query(sql, params = []) {
            if (/FROM core_linux_windows_access/.test(sql)) { const e = new Error('no table'); e.code = 'ER_NO_SUCH_TABLE'; throw e; }
            if (/^SELECT id, name, equipment_id, equipment_name FROM setup_equipment_groups$/.test(sql)) return rows.map((r) => ({ ...r }));
            if (/FROM setup_equipment_groups ORDER BY/.test(sql)) return rows.map((r) => ({ ...r }));
            if (/FROM setup_equipment_group_members/.test(sql)) return [];
            if (/^UPDATE setup_equipment_groups SET equipment_id = \?, equipment_name = \? WHERE id = \?/.test(sql)) { Object.assign(rows.find((r) => r.id === params[2]), { equipment_id: params[0], equipment_name: params[1] }); return {}; }
            if (/^UPDATE setup_equipment_groups SET equipment_id = NULL, equipment_name = NULL WHERE id = \?/.test(sql)) { Object.assign(rows.find((r) => r.id === params[0]), { equipment_id: null, equipment_name: null }); return {}; }
            if (/^UPDATE setup_equipment_groups SET equipment_name = \? WHERE equipment_id = \?/.test(sql)) { rows.filter((r) => r.equipment_id === params[1]).forEach((r) => { r.equipment_name = params[0]; }); return {}; }
            if (/^INSERT INTO core_grant_changes/.test(sql)) { history.push([params[2], params[5], params[6], params[1]]); return {}; }
            throw new Error(`unexpected SQL: ${sql}`);
        }
    };
}

const by = { id: 9, username: 'labuser', roles: ['facility_manager'] };

test('exactly the groups given name the item afterwards; the others stop; history says who', async () => {
    const pool = fakePool([{ id: 1, name: 'A', equipment_id: 7, equipment_name: 'Robot' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]);
    const { forModules } = createEquipmentGroups({ pool });
    const now = await forModules.setGroupsUsing(7, [2, 3], by, 'Robot 2');
    expect(now.map((g) => g.id).sort()).toEqual([2, 3]);
    expect(pool.rows.find((r) => r.id === 1)).toMatchObject({ equipment_id: null, equipment_name: null });
    expect(pool.rows.find((r) => r.id === 2)).toMatchObject({ equipment_id: 7, equipment_name: 'Robot 2' });
    expect(pool.history).toEqual(expect.arrayContaining([['B', 'no equipment', 'equipment 7', 'labuser'], ['A', 'equipment 7', 'no equipment', 'labuser']]));
    expect(await forModules.setGroupsUsing('7', [], by)).toEqual([]);
    expect(pool.rows.every((r) => r.equipment_id === null)).toBe(true);
});

test('a group that names ANOTHER item is refused with a plain message and nothing changes', async () => {
    const pool = fakePool([{ id: 1, name: 'A', equipment_id: 8, equipment_name: 'Reader' }, { id: 2, name: 'B' }]);
    const { forModules } = createEquipmentGroups({ pool });
    await expect(forModules.setGroupsUsing(7, [2, 1], by, 'Robot')).rejects.toMatchObject({ status: 409, message: expect.stringContaining('"A" already names Reader') });
    expect(pool.rows.find((r) => r.id === 2).equipment_id).toBeNull();
    await expect(forModules.setGroupsUsing(7, [99], by)).rejects.toMatchObject({ status: 404 });
    await expect(forModules.setGroupsUsing('x', [1], by)).rejects.toBeInstanceOf(EquipmentError);
    await expect(forModules.setGroupsUsing(7, ['x'], by)).rejects.toMatchObject({ status: 400 });
});

test('the name the groups already hold is kept when none is given', async () => {
    const pool = fakePool([{ id: 1, name: 'A', equipment_id: 7, equipment_name: 'Robot' }, { id: 2, name: 'B' }]);
    const { forModules } = createEquipmentGroups({ pool });
    await forModules.setGroupsUsing(7, [1, 2], by);
    expect(pool.rows.map((r) => r.equipment_name)).toEqual(['Robot', 'Robot']);
});
