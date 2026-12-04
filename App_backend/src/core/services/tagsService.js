// The shared tag list (core_tags): one list of names any module can use. A module keeps the tag's id in its own
// database and asks core for the name (coreApi.tags), so renaming a tag renames it everywhere.
// schema.sql is the source of truth for new installs; ensureTagsSchema() brings an older deployment up at startup.
const { ServiceError, text } = require('./serviceError');

const TAG_STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];

const CREATE_TABLE = `
    CREATE TABLE IF NOT EXISTS core_tags (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        created_by BIGINT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_tag_name (name),
        CONSTRAINT fk_tags_user FOREIGN KEY (created_by) REFERENCES setup_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

const PAGE_ROW = `INSERT IGNORE INTO setup_page_access (page_key, page_name, parent_key, page_order, allowed_roles, is_enabled)
    VALUES ('setup_tags', 'Tags', 'setup', 5, NULL, 1)`;

async function ensureTagsSchema(db) {
    await db.query(CREATE_TABLE);
    await db.query(PAGE_ROW);
}

const cleanName = (value) => text(typeof value === 'string' ? value.replace(/\s+/g, ' ') : value, 'Tag name', 255, { required: true });
const duplicate = (err) => (err && err.code === 'ER_DUP_ENTRY' ? new ServiceError(409, 'Tag name already exists') : err);
const idList = (ids) => [...new Set((Array.isArray(ids) ? ids : [ids]).map(Number).filter((n) => Number.isInteger(n) && n > 0))];

function createTagsService(db) {
    const SELECT = `SELECT t.id, t.name, t.created_by, t.created_at, t.updated_at,
        NULLIF(TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))), '') AS created_by_name
        FROM core_tags t LEFT JOIN setup_users u ON u.id = t.created_by`;

    const find = async (id) => (await db.query(`${SELECT} WHERE t.id = ?`, [Number(id)]))[0] || null;
    const byName = async (name) => (await db.query(`${SELECT} WHERE t.name = ?`, [name]))[0] || null;

    const canChange = (tag, user) => tag.created_by === user.id || (user.roles || []).some((r) => TAG_STAFF_ROLES.includes(r));
    const changeable = async (id, user) => {
        const tag = await find(id);
        if (!tag) throw new ServiceError(404, 'That tag no longer exists');
        if (!canChange(tag, user)) throw new ServiceError(403, 'Only the person who made this tag, or the facility staff, can change it');
        return tag;
    };

    const list = async () => db.query(`${SELECT} ORDER BY t.name, t.id`);

    async function create(name, userId) {
        try {
            const r = await db.query('INSERT INTO core_tags (name, created_by) VALUES (?, ?)', [cleanName(name), userId || null]);
            return find(r.insertId);
        } catch (err) {
            throw duplicate(err);
        }
    }

    return {
        list,
        create,
        canChange,
        // the tags with these ids ([] for ids that are no tag)
        async get(ids) {
            const wanted = idList(ids);
            if (!wanted.length) return [];
            return db.query(`${SELECT} WHERE t.id IN (${wanted.map(() => '?').join(',')}) ORDER BY t.name`, wanted);
        },
        // the tag of that name (upper and lower case are the same), made if there is none
        async findOrCreate(name, userId) {
            const clean = cleanName(name);
            const found = await byName(clean);
            if (found) return found;
            try {
                return await create(clean, userId);
            } catch (err) {
                if (err.status === 409) return byName(clean);   // made by someone else just now
                throw err;
            }
        },
        async rename(id, name, user) {
            await changeable(id, user);
            try {
                await db.query('UPDATE core_tags SET name = ? WHERE id = ?', [cleanName(name), Number(id)]);
            } catch (err) {
                throw duplicate(err);
            }
            return find(id);
        },
        async remove(id, user) {
            await changeable(id, user);
            await db.query('DELETE FROM core_tags WHERE id = ?', [Number(id)]);
        },
        // what a module gets as coreApi.tags
        forModules: Object.freeze({
            list: async () => (await list()).map((t) => ({ id: t.id, name: t.name })),
            get: async (ids) => {
                const wanted = idList(ids);
                if (!wanted.length) return [];
                const rows = await db.query(`SELECT id, name FROM core_tags WHERE id IN (${wanted.map(() => '?').join(',')}) ORDER BY name`, wanted);
                return rows.map((t) => ({ id: t.id, name: t.name }));
            },
            findOrCreate: async (name, userId) => {
                const clean = cleanName(name);
                const found = await byName(clean);
                const tag = found || await create(clean, userId).catch(async (err) => { if (err.status === 409) return byName(clean); throw err; });
                return { id: tag.id, name: tag.name };
            }
        })
    };
}

module.exports = { TAG_STAFF_ROLES, CREATE_TABLE, ensureTagsSchema, createTagsService };
