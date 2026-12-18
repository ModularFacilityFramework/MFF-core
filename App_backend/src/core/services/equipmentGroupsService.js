// Equipment groups: a second kind of group. Each has a name, one piece of equipment (or none), a "booking needed" switch
// and its own members. A person keeps the one research group (setup_users.group_id) and may be in any number of these.
// They live in their own tables on purpose: nothing that reads setup_groups (PIs, storage, job system grants) sees them.
//
// The equipment itself belongs to the module 'lab'. Core keeps only its number there and a copy of its name, so that a
// group still works, by name, where Lab is missing.
//
// Who counts: an active account in a group that is not archived. Somebody taken out, made inactive or in an archived
// group no longer counts; nothing of theirs is deleted. Developers and administrators may use every piece of equipment.
//
// A group in the "Administrators" box of a Windows computer gives its members administrator rights there, so only a
// developer or administrator may change it (putting people in or taking them out, saving, archiving, restoring).
const { holdsFixedRole } = require('./fixedRoles');

const TABLES = [
    `CREATE TABLE IF NOT EXISTS setup_equipment_groups (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        equipment_id BIGINT NULL,
        equipment_name VARCHAR(255) NULL,
        booking_needed TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        archived_at TIMESTAMP NULL DEFAULT NULL,
        UNIQUE KEY uq_equipment_group_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS setup_equipment_group_members (
        group_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (group_id, user_id),
        KEY idx_equipment_members_user (user_id),
        CONSTRAINT fk_equipment_member_group FOREIGN KEY (group_id) REFERENCES setup_equipment_groups(id) ON DELETE CASCADE,
        CONSTRAINT fk_equipment_member_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

async function ensureEquipmentSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
}

class EquipmentError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const wholeNumber = (value) => {
    const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    return Number.isSafeInteger(n) && n > 0 ? n : null;
};
// What a booking is stored against: Lab's item where the group has one, else the group itself.
const keyOf = (group) => (group.equipmentId !== null ? `lab:${group.equipmentId}` : `group:${group.id}`);
// A key, or the number of an item in Lab.
const asKey = (value) => (typeof value === 'string' && /^(lab|group):\d+$/.test(value) ? value
    : (wholeNumber(value) === null ? null : `lab:${wholeNumber(value)}`));

// One entry per piece of equipment, whichever and however many groups give it.
function piecesOf(groups) {
    const pieces = new Map();
    for (const g of groups) {
        const piece = pieces.get(g.key) || { key: g.key, equipmentId: g.equipmentId, name: g.equipmentName || g.name, bookingNeeded: false, groups: [] };
        piece.bookingNeeded = piece.bookingNeeded || g.bookingNeeded;
        piece.groups.push({ id: g.id, name: g.name });
        pieces.set(g.key, piece);
    }
    return [...pieces.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
}

function createEquipmentGroups({ pool, superuserRole = '' }) {
    const run = (sql, params) => pool.query(sql, params);

    // group id -> the Windows computers whose "Administrators" box holds it
    async function adminBoxes() {
        let rows;
        try {
            rows = await run(`SELECT a.subject_id, a.machine_id, m.name FROM core_linux_windows_access a
                LEFT JOIN core_linux_machines m ON m.machine_id = a.machine_id
                WHERE a.subject_type = 'equipment' AND a.level = 'admin'`);
        } catch (err) {
            if (err && err.code === 'ER_NO_SUCH_TABLE') return new Map();      // no computers were ever listed
            throw err;
        }
        const boxes = new Map();
        for (const r of rows) boxes.set(Number(r.subject_id), [...(boxes.get(Number(r.subject_id)) || []), r.name || r.machine_id].sort());
        return boxes;
    }

    const lockedReason = (computers) => `This group is in the "Administrators" box of ${computers.join(', ')}, so it gives administrator rights there: only an administrator or developer can change it.`;
    // why this person may not change this group, or null
    const lockedFor = (computers, by) => (computers && computers.length && !holdsFixedRole(by, superuserRole) ? lockedReason(computers) : null);
    async function mustBeAllowed(groupId, by) {
        const why = lockedFor((await adminBoxes()).get(Number(groupId)), by);
        if (why) throw new EquipmentError(403, why);
    }

    // Every group with everybody listed in it, active or not.
    async function list() {
        const groups = await run('SELECT id, name, equipment_id, equipment_name, booking_needed, archived_at FROM setup_equipment_groups ORDER BY name, id');
        const members = await run(`SELECT m.group_id, u.id, u.username, u.first_name, u.last_name, u.email, u.status, u.account_type
            FROM setup_equipment_group_members m JOIN setup_users u ON u.id = m.user_id ORDER BY u.first_name, u.last_name, u.username, u.id`);
        return groups.map((row) => {
            const group = {
                id: Number(row.id),
                name: row.name,
                equipmentId: row.equipment_id === null ? null : Number(row.equipment_id),
                equipmentName: row.equipment_name || null,
                bookingNeeded: !!Number(row.booking_needed),
                archived: !!row.archived_at
            };
            group.key = keyOf(group);
            group.members = members.filter((m) => Number(m.group_id) === group.id).map((m) => ({
                id: Number(m.id), username: m.username, first_name: m.first_name, last_name: m.last_name,
                email: m.email, status: m.status, account_type: m.account_type
            }));
            return group;
        });
    }

    // The members who count.
    const counting = (group) => (group.archived ? [] : group.members.filter((m) => m.status === 'active'));
    const shown = (g) => ({
        id: g.id, name: g.name, key: g.key, equipmentId: g.equipmentId, equipmentName: g.equipmentName, bookingNeeded: g.bookingNeeded, archived: g.archived
    });

    // { id, admin } of an active account, else null. Read from the database: what a caller passes in may be old.
    async function person(userOrId) {
        const id = wholeNumber(userOrId && typeof userOrId === 'object' ? userOrId.id : userOrId);
        if (id === null) return null;
        const rows = await run(`SELECT u.status, r.role FROM setup_users u
            LEFT JOIN setup_user_roles ur ON ur.user_id = u.id LEFT JOIN setup_roles r ON r.id = ur.role_id WHERE u.id = ?`, [id]);
        if (!rows.length || rows[0].status !== 'active') return null;
        return { id, admin: holdsFixedRole({ roles: rows.map((x) => x.role).filter(Boolean) }, superuserRole) };
    }

    // ── for modules (coreApi.equipment) ────────────────────────────────────
    async function groups() {
        return (await list()).map((g) => ({ ...shown(g), memberIds: counting(g).map((m) => m.id) }));
    }

    async function members(groupId) {
        const group = (await list()).find((g) => g.id === wholeNumber(groupId));
        if (!group) return [];
        return counting(group).map(({ status: _status, ...m }) => m);
    }

    // The groups this person is in (not what an administrator may use on top of that).
    async function groupsOf(userOrId) {
        const who = await person(userOrId);
        if (!who) return [];
        return (await list()).filter((g) => counting(g).some((m) => m.id === who.id)).map(shown);
    }

    async function forUser(userOrId) {
        const who = await person(userOrId);
        if (!who) return { all: false, equipment: [] };
        const live = (await list()).filter((g) => !g.archived);
        return { all: who.admin, equipment: piecesOf(who.admin ? live : live.filter((g) => counting(g).some((m) => m.id === who.id))) };
    }

    // Never throws: a doubt is a no.
    async function mayUse(userOrId, keyOrEquipmentId) {
        try {
            const key = asKey(keyOrEquipmentId);
            const who = key && await person(userOrId);
            if (!who) return false;
            if (who.admin) return true;
            return (await list()).some((g) => g.key === key && counting(g).some((m) => m.id === who.id));
        } catch (_) {
            return false;
        }
    }

    // Every group naming this item of Lab's, archived ones included (they can be restored). Throws where it cannot tell.
    async function groupsUsing(equipmentId) {
        const id = wholeNumber(equipmentId);
        if (id === null) return [];
        return (await list()).filter((g) => g.equipmentId === id).map((g) => ({ id: g.id, name: g.name, archived: g.archived, bookingNeeded: g.bookingNeeded }));
    }

    // ── looking after the groups ───────────────────────────────────────────
    const record = (by, groupName, userId, before, after) => run(
        `INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, page_key, subject_type, subject_id, old_value, new_value)
         VALUES (?, ?, 'core:equipment', ?, ?, ?, ?, ?)`,
        [(by && by.id) || null, (by && by.username) || null, String(groupName).slice(0, 64), userId === null ? 'group' : 'user', userId, before, after]);

    async function existing(id) {
        const [row] = await run('SELECT * FROM setup_equipment_groups WHERE id = ?', [wholeNumber(id) || 0]);
        if (!row) throw new EquipmentError(404, 'That equipment group no longer exists.');
        return row;
    }

    function fields(input) {
        const name = String((input && input.name) || '').replace(/\s+/g, ' ').trim();
        if (!name) throw new EquipmentError(400, 'A name is needed.');
        if (name.length > 255) throw new EquipmentError(400, 'The name is too long.');
        const given = input.equipmentId;
        const equipmentId = given === null || given === undefined || given === '' ? null : wholeNumber(given);
        if (given !== null && given !== undefined && given !== '' && equipmentId === null) throw new EquipmentError(400, 'Unknown equipment.');
        const equipmentName = equipmentId === null ? null : String(input.equipmentName || '').trim().slice(0, 255) || null;
        return { name, equipmentId, equipmentName, bookingNeeded: input.bookingNeeded === true ? 1 : 0 };
    }

    const duplicate = (err) => (err && err.code === 'ER_DUP_ENTRY' ? new EquipmentError(409, 'An equipment group with that name already exists.') : err);

    async function create(input, by) {
        const f = fields(input);
        try {
            const result = await run('INSERT INTO setup_equipment_groups (name, equipment_id, equipment_name, booking_needed) VALUES (?, ?, ?, ?)',
                [f.name, f.equipmentId, f.equipmentName, f.bookingNeeded]);
            await record(by, f.name, null, null, 'created');
            return Number(result.insertId);
        } catch (err) {
            throw duplicate(err);
        }
    }

    async function update(id, input, by) {
        const row = await existing(id);
        await mustBeAllowed(row.id, by);
        const f = fields(input);
        try {
            await run('UPDATE setup_equipment_groups SET name = ?, equipment_id = ?, equipment_name = ?, booking_needed = ? WHERE id = ?',
                [f.name, f.equipmentId, f.equipmentName, f.bookingNeeded, row.id]);
        } catch (err) {
            throw duplicate(err);
        }
        await record(by, f.name, null, null, 'changed');
    }

    async function setArchived(id, archived, by) {
        const row = await existing(id);
        await mustBeAllowed(row.id, by);
        await run(`UPDATE setup_equipment_groups SET archived_at = ${archived ? 'COALESCE(archived_at, NOW())' : 'NULL'} WHERE id = ?`, [row.id]);
        await record(by, row.name, null, null, archived ? 'archived' : 'restored');
    }

    async function addMember(id, userId, by) {
        const row = await existing(id);
        await mustBeAllowed(row.id, by);
        const user = wholeNumber(userId);
        if (user === null || !(await run('SELECT 1 FROM setup_users WHERE id = ?', [user])).length) throw new EquipmentError(404, 'That person no longer exists.');
        const result = await run('INSERT IGNORE INTO setup_equipment_group_members (group_id, user_id) VALUES (?, ?)', [row.id, user]);
        if (result.affectedRows) await record(by, row.name, user, null, 'member');
    }

    async function removeMember(id, userId, by) {
        const row = await existing(id);
        await mustBeAllowed(row.id, by);
        const result = await run('DELETE FROM setup_equipment_group_members WHERE group_id = ? AND user_id = ?', [row.id, wholeNumber(userId) || 0]);
        if (result.affectedRows) await record(by, row.name, wholeNumber(userId), 'member', null);
    }

    // Lab's "Booking required" switch: sets booking_needed on every group (archived ones too) naming this item of Lab's, and
    // records who did it in each group's history. No role check here: the caller (a route needing write on Lab's Equipment page) decides who may.
    // Throws (404) where no group uses the item.
    async function setBookingNeeded(equipmentId, on, by) {
        const id = wholeNumber(equipmentId);
        const rows = id === null ? [] : await run('SELECT id, name, booking_needed FROM setup_equipment_groups WHERE equipment_id = ?', [id]);
        if (!rows.length) throw new EquipmentError(404, 'No equipment group uses that equipment.');
        const value = on === true ? 1 : 0;
        for (const row of rows) {
            if (Number(row.booking_needed) === value) continue;
            await run('UPDATE setup_equipment_groups SET booking_needed = ? WHERE id = ?', [value, row.id]);
            await record(by, row.name, null, value ? 'booking not needed' : 'booking needed', value ? 'booking needed' : 'booking not needed');
        }
        return rows.length;
    }

    // Lab's "Equipment groups" choice: afterwards exactly these groups name this item of Lab's. Groups that named it and are not
    // in the list stop naming it (they keep working by their own name); the others start. A group has ONE item: one that names
    // ANOTHER item is refused (409, with the group and the item in the message) and nothing is changed. History is recorded with
    // `by`. A group in a computer's "Administrators" box is changed only by an administrator or developer (403). No role check
    // otherwise: the caller (a route needing write on Lab's Equipment page) decides who may. equipmentName is the item's name
    // (optional: the name the groups already hold is kept). Returns the groups now using it, as groupsUsing does.
    async function setGroupsUsing(equipmentId, groupIds, by, equipmentName) {
        const id = wholeNumber(equipmentId);
        if (id === null) throw new EquipmentError(400, 'Unknown equipment.');
        const wanted = [...new Set((Array.isArray(groupIds) ? groupIds : []).map((g) => wholeNumber(g)))];
        if (wanted.some((g) => g === null)) throw new EquipmentError(400, 'Unknown equipment group.');
        const all = await run('SELECT id, name, equipment_id, equipment_name FROM setup_equipment_groups');
        const byId = new Map(all.map((g) => [Number(g.id), g]));
        for (const g of wanted) {
            if (!byId.has(g)) throw new EquipmentError(404, 'That equipment group no longer exists.');
        }
        for (const g of wanted.map((n) => byId.get(n))) {
            if (g.equipment_id !== null && Number(g.equipment_id) !== id) {
                throw new EquipmentError(409, `The group "${g.name}" already names ${g.equipment_name || 'another piece of equipment'}. A group has one piece of equipment: change it on the Equipment groups page first.`);
            }
        }
        const naming = all.filter((g) => g.equipment_id !== null && Number(g.equipment_id) === id);
        const name = String(equipmentName || '').trim().slice(0, 255) || (naming.find((g) => g.equipment_name) || {}).equipment_name || null;
        const start = wanted.map((n) => byId.get(n)).filter((g) => g.equipment_id === null);
        const stop = naming.filter((g) => !wanted.includes(Number(g.id)));
        for (const g of [...start, ...stop]) await mustBeAllowed(g.id, by);
        for (const g of start) {
            await run('UPDATE setup_equipment_groups SET equipment_id = ?, equipment_name = ? WHERE id = ?', [id, name, g.id]);
            await record(by, g.name, null, 'no equipment', `equipment ${id}`);
        }
        for (const g of stop) {
            await run('UPDATE setup_equipment_groups SET equipment_id = NULL, equipment_name = NULL WHERE id = ?', [g.id]);
            await record(by, g.name, null, `equipment ${id}`, 'no equipment');
        }
        if (name) await run('UPDATE setup_equipment_groups SET equipment_name = ? WHERE equipment_id = ? AND NOT (equipment_name <=> ?)', [name, id, name]);
        return groupsUsing(id);
    }

    // Lab renamed an item: the copy kept with the groups follows.
    async function renameEquipment(items) {
        for (const item of items) {
            const id = wholeNumber(item && item.id);
            const name = String((item && item.name) || '').trim().slice(0, 255);
            if (id !== null && name) await run('UPDATE setup_equipment_groups SET equipment_name = ? WHERE equipment_id = ? AND NOT (equipment_name <=> ?)', [name, id, name]);
        }
    }

    // What coreApi.equipment is.
    const forModules = { forUser, mayUse, groups, members, groupsOf, groupsUsing, setBookingNeeded, setGroupsUsing };

    // The list as this person gets it: a group they may not change says why.
    async function listFor(by) {
        const [all, boxes] = await Promise.all([list(), adminBoxes()]);
        return all.map((g) => ({ ...g, lockedReason: lockedFor(boxes.get(g.id), by) }));
    }

    return { list, listFor, create, update, setArchived, addMember, removeMember, renameEquipment, existing, forModules };
}

module.exports = { createEquipmentGroups, ensureEquipmentSchema, EquipmentError };
