// coreApi.equipment.adminsOf / setAdmins: who administers one Lab item. A made-up database; the item's own list, the
// Administrators box of an attached Windows computer, history, and the rule that a computer's administrators are changed only by
// an administrator or developer. (The save and apply of the computer's boxes is the Windows computers page's own code.)
const { createLinuxRegister } = require('../src/core/services/linuxRegisterService');

function fake({ machines = [], boxes = [] } = {}) {
    const state = { admins: [], boxes: [...boxes], history: [], users: { 1: ['Ann', 'Lee', 'ann'], 2: ['Bob', 'Kim', 'bob'], 3: ['Cy', 'Ng', 'cy'] }, groups: { 5: 'Crystallography', 6: 'Biochem' }, saved: [] };
    const pool = {
        state,
        query: async (sql, params = []) => {
            if (/FROM core_linux_machines ORDER BY name/.test(sql)) return machines;
            if (/FROM core_linux_settings|FROM core_linux_setup|core_linux_stored/.test(sql)) return [];
            if (/^SELECT subject_type, subject_id FROM core_equipment_admins/.test(sql)) return state.admins.filter((r) => r.equipment_id === params[0]);
            if (/FROM core_linux_windows_access WHERE level = 'admin'/.test(sql)) return state.boxes.filter((r) => r.level === 'admin' && ['user', 'group'].includes(r.subject_type) && params.includes(r.machine_id));
            if (/^SELECT subject_type, subject_id, level FROM core_linux_windows_access WHERE machine_id/.test(sql)) return state.boxes.filter((r) => r.machine_id === params[0]);
            if (/FROM setup_users WHERE id IN/.test(sql)) return params.filter((i) => state.users[i]).map((i) => ({ id: i, first_name: state.users[i][0], last_name: state.users[i][1], username: state.users[i][2] }));
            if (/FROM setup_groups WHERE id IN/.test(sql)) return params.filter((i) => state.groups[i]).map((i) => ({ id: i, group_name: state.groups[i] }));
            if (/^SELECT id FROM setup_users WHERE id IN/.test(sql)) return params.filter((i) => state.users[i]).map((id) => ({ id }));
            if (/^SELECT id FROM setup_groups WHERE id IN/.test(sql)) return params.filter((i) => state.groups[i]).map((id) => ({ id }));
            if (/^DELETE FROM core_equipment_admins/.test(sql)) { state.admins = state.admins.filter((r) => r.equipment_id !== params[0]); return {}; }
            if (/^INSERT INTO core_equipment_admins/.test(sql)) { state.admins.push({ equipment_id: params[0], subject_type: params[1], subject_id: params[2] }); return {}; }
            if (/^INSERT INTO core_grant_changes/.test(sql)) { state.history.push({ page: params[2], type: params[3], id: params[4], from: params[5], to: params[6], by: params[1] }); return {}; }
            return [];
        }
    };
    return pool;
}
const make = (opts) => {
    const pool = fake(opts);
    const linux = createLinuxRegister({ pool, getModules: () => [], logger: { info() {}, warn() {}, error() {} } });
    return { pool, linux };
};
const machineRow = (over) => ({ machine_id: 'pc1', name: 'Reader PC', role: 'workstation', state: 'ready', os: 'windows', equipment_id: 7, ...over });

test('adminsOf gives the item\'s own list, people first name first, groups by name; nobody for an item with none', async () => {
    const { pool, linux } = make();
    expect(await linux.equipmentAdmins(7)).toEqual({ users: [], groups: [], computers: [] });
    pool.state.admins.push({ equipment_id: 7, subject_type: 'user', subject_id: 2 }, { equipment_id: 7, subject_type: 'user', subject_id: 1 }, { equipment_id: 7, subject_type: 'group', subject_id: 6 });
    expect(await linux.equipmentAdmins(7)).toEqual({ users: [{ id: 1, name: 'Ann Lee' }, { id: 2, name: 'Bob Kim' }], groups: [{ id: 6, name: 'Biochem' }], computers: [] });
    await expect(linux.equipmentAdmins('x')).rejects.toMatchObject({ status: 400 });
});

test('adminsOf also shows the people and groups in the Administrators box of an attached Windows computer, once each', async () => {
    const { pool, linux } = make({ machines: [machineRow()], boxes: [
        { machine_id: 'pc1', subject_type: 'user', subject_id: 3, level: 'admin' }, { machine_id: 'pc1', subject_type: 'group', subject_id: 5, level: 'admin' },
        { machine_id: 'pc1', subject_type: 'user', subject_id: 2, level: 'user' }
    ] });
    pool.state.admins.push({ equipment_id: 7, subject_type: 'user', subject_id: 3 });
    const got = await linux.equipmentAdmins(7);
    expect(got.users.map((u) => u.name)).toEqual(['Cy Ng']);
    expect(got.groups.map((g) => g.name)).toEqual(['Crystallography']);
    expect(got.computers).toEqual([{ id: 'pc1', name: 'Reader PC' }]);
});

test('setAdmins on an item with no computer: exactly these afterwards, history says who, no role needed', async () => {
    const { pool, linux } = make();
    await linux.setEquipmentAdmins(7, { userIds: [1, 2], groupIds: [5] }, { id: 9, username: 'lab', roles: ['facility_staff'] });
    const second = await linux.setEquipmentAdmins(7, { userIds: [2], groupIds: [6] }, { id: 9, username: 'lab', roles: ['facility_staff'] });
    expect(second.users.map((u) => u.id)).toEqual([2]);
    expect(second.groups.map((g) => g.id)).toEqual([6]);
    expect(pool.state.admins.map((r) => `${r.subject_type}:${r.subject_id}`).sort()).toEqual(['group:6', 'user:2']);
    expect(pool.state.history.filter((h) => h.page === 'equipment-admins:7').map((h) => `${h.type}:${h.id} ${h.from}>${h.to}`).slice(-3).sort())
        .toEqual(['group:5 admin>null', 'group:6 null>admin', 'user:1 admin>null']);
    expect(pool.state.history[0].by).toBe('lab');
});

test('bad numbers are 400, a person or group that is gone is 409, nothing changes', async () => {
    const { pool, linux } = make();
    await expect(linux.setEquipmentAdmins(7, { userIds: ['a'] }, {})).rejects.toMatchObject({ status: 400 });
    await expect(linux.setEquipmentAdmins(0, { userIds: [] }, {})).rejects.toMatchObject({ status: 400 });
    await expect(linux.setEquipmentAdmins(7, { userIds: [99] }, {})).rejects.toMatchObject({ status: 409 });
    await expect(linux.setEquipmentAdmins(7, { groupIds: [99] }, {})).rejects.toMatchObject({ status: 409 });
    expect(pool.state.admins).toEqual([]);
});

test('where a Windows computer is attached, only an administrator or developer may change it (403); no change is no problem', async () => {
    const { pool, linux } = make({ machines: [machineRow()] });
    await expect(linux.setEquipmentAdmins(7, { userIds: [1] }, { id: 9, username: 'lab', roles: ['facility_staff'] })).rejects.toMatchObject({ status: 403 });
    expect(pool.state.admins).toEqual([]);
    expect(await linux.setEquipmentAdmins(7, { userIds: [], groupIds: [] }, { id: 9, username: 'lab', roles: ['facility_staff'] })).toMatchObject({ users: [], groups: [] });
});
