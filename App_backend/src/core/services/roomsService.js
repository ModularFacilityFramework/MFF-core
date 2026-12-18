// The one list of rooms of the facility (Users & Groups -> Rooms). A module that needs a room (Lab's equipment, Finance's
// spaces ...) keeps only the room's number and asks core for the name; nobody types a room twice.
// A room has a name and nothing else. A room is renamed, never deleted: a module still holds its number.
const TABLES = [
    `CREATE TABLE IF NOT EXISTS core_rooms (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_core_room_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

async function ensureRoomsSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
}

class RoomError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const naturally = (a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' });
const shown = (row) => ({ id: Number(row.id), name: row.name });
const cleaned = (value) => String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();

function createRooms({ pool }) {
    const run = (sql, params) => pool.query(sql, params);

    // Every room, in natural order ("Room 2" before "Room 10").
    async function list() {
        const rows = await run('SELECT id, name FROM core_rooms');
        return rows.map(shown).sort(naturally);
    }

    // One room, or null (also for a number that is not one).
    async function item(id) {
        const n = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
        if (!Number.isSafeInteger(n) || n <= 0) return null;
        const [row] = await run('SELECT id, name FROM core_rooms WHERE id = ?', [n]);
        return row ? shown(row) : null;
    }

    const checkedName = (value) => {
        const name = cleaned(value);
        if (!name) throw new RoomError(400, 'Give the room a name.');
        if (name.length > 255) throw new RoomError(400, 'The name of a room is at most 255 characters.');
        return name;
    };
    const taken = async (name, exceptId) => {
        const [row] = await run('SELECT id FROM core_rooms WHERE name = ?', [name]);
        return !!row && Number(row.id) !== Number(exceptId);
    };

    async function add(name) {
        const clean = checkedName(name);
        if (await taken(clean, null)) throw new RoomError(409, 'A room with that name already exists.');
        const result = await run('INSERT INTO core_rooms (name) VALUES (?)', [clean]);
        return { id: Number(result.insertId), name: clean };
    }

    async function rename(id, name) {
        const room = await item(id);
        if (!room) throw new RoomError(404, 'That room does not exist.');
        const clean = checkedName(name);
        if (await taken(clean, room.id)) throw new RoomError(409, 'A room with that name already exists.');
        await run('UPDATE core_rooms SET name = ? WHERE id = ?', [clean, room.id]);
        return { id: room.id, name: clean };
    }

    // For a module that has rooms of its own to bring in once: adds each name that is not there yet (same name = same
    // room, capitals ignored) and gives back every one of those rooms as { id, name }.
    async function ensure(names) {
        const seen = new Set();
        const wanted = (Array.isArray(names) ? names : []).map(cleaned).filter((n) => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()));
        const out = [];
        for (const name of wanted) {
            const [row] = await run('SELECT id, name FROM core_rooms WHERE name = ?', [name]);
            out.push(row ? shown(row) : await add(name));
        }
        return out.sort(naturally);
    }

    return { list, item, add, rename, ensure, forModules: { list, item, ensure } };
}

module.exports = { createRooms, ensureRoomsSchema, RoomError };
