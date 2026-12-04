// Suppliers, their contacts and their coloured supplier tags. Modules (Finance, Lab) keep a supplier's id in their own
// database and read it here (coreApi.suppliers); a contact keeps its id when the supplier is edited.
// schema.sql is the source of truth for new installs; ensureSuppliersSchema() brings an older deployment up at startup.
const { ServiceError, text } = require('./serviceError');

const SUPPLIER_WRITE_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];
const SUPPLIER_DELETE_ROLES = ['developer', 'administrator', 'facility_manager'];
const DEFAULT_COLOUR = '#6c757d';
const MAX_CONTACTS = 50;

const TABLES = [
    `CREATE TABLE IF NOT EXISTS core_suppliers (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        short_name VARCHAR(100) NULL,
        website VARCHAR(500) NULL,
        account_number VARCHAR(100) NULL,
        country VARCHAR(100) NULL,
        notes TEXT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        KEY idx_supplier_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_supplier_contacts (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        supplier_id BIGINT NOT NULL,
        contact_name VARCHAR(255) NULL,
        role VARCHAR(150) NULL,
        email VARCHAR(255) NULL,
        phone VARCHAR(60) NULL,
        is_primary TINYINT(1) NOT NULL DEFAULT 0,
        notes TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_contact_supplier (supplier_id),
        CONSTRAINT fk_supplier_contacts_supplier FOREIGN KEY (supplier_id) REFERENCES core_suppliers(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_supplier_tags (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        color VARCHAR(20) NOT NULL DEFAULT '#6c757d',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_supplier_tag_name (name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_supplier_tag_links (
        supplier_id BIGINT NOT NULL,
        tag_id BIGINT NOT NULL,
        PRIMARY KEY (supplier_id, tag_id),
        KEY idx_supplier_tag_links_tag (tag_id),
        CONSTRAINT fk_supplier_tag_links_supplier FOREIGN KEY (supplier_id) REFERENCES core_suppliers(id) ON DELETE CASCADE,
        CONSTRAINT fk_supplier_tag_links_tag FOREIGN KEY (tag_id) REFERENCES core_supplier_tags(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

const PAGE_ROW = `INSERT IGNORE INTO setup_page_access (page_key, page_name, parent_key, page_order, allowed_roles, is_enabled)
    VALUES ('setup_suppliers', 'Suppliers', 'setup', 4, 'developer,administrator,facility_manager,facility_staff', 1)`;

async function ensureSuppliersSchema(db) {
    for (const table of TABLES) await db.query(table);
    await db.query(PAGE_ROW);
}

const idList = (values) => [...new Set((Array.isArray(values) ? values : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
const marks = (list) => list.map(() => '?').join(',');
const orNull = (value) => value || null;

// What a request says about a supplier, checked.
function readSupplier(body = {}) {
    const supplier = {
        name: text(body.name, 'Supplier name', 255, { required: true }),
        short_name: orNull(text(body.short_name, 'Short name', 100)),
        website: orNull(text(body.website, 'Website', 500)),
        account_number: orNull(text(body.account_number, 'Account number', 100)),
        country: orNull(text(body.country, 'Country', 100)),
        notes: orNull(text(body.notes, 'Notes', 10000)),
        is_active: body.is_active === undefined || body.is_active === null ? 1 : (Number(body.is_active) ? 1 : 0)
    };
    if (body.contacts !== undefined && !Array.isArray(body.contacts)) throw new ServiceError(400, 'Contacts must be a list');
    const contacts = (body.contacts || []).map((c = {}) => ({
        id: Number.isInteger(c.id) && c.id > 0 ? c.id : null,
        contact_name: orNull(text(c.contact_name, 'Contact name', 255)),
        role: orNull(text(c.role, 'Contact role', 150)),
        email: orNull(text(c.email, 'Contact e-mail', 255)),
        phone: orNull(text(c.phone, 'Contact phone', 60)),
        is_primary: c.is_primary ? 1 : 0,
        notes: orNull(text(c.notes, 'Contact notes', 10000))
    })).filter((c) => c.contact_name || c.email || c.phone);   // an empty row is no contact
    if (contacts.length > MAX_CONTACTS) throw new ServiceError(400, `A supplier can have at most ${MAX_CONTACTS} contacts`);
    const first = contacts.findIndex((c) => c.is_primary);
    contacts.forEach((c, i) => { c.is_primary = i === first ? 1 : 0; });
    return { supplier, contacts, tagIds: idList(body.tag_ids) };
}

const COLUMNS = ['name', 'short_name', 'website', 'account_number', 'country', 'notes', 'is_active'];
const CONTACT_COLUMNS = ['contact_name', 'role', 'email', 'phone', 'is_primary', 'notes'];

function createSuppliersService(pool) {
    // [{ ...supplier, tags: [{ id, name, color }], contacts: [...primary first, then by name] }], by name
    async function load(where = '', params = []) {
        const suppliers = await pool.query(`SELECT * FROM core_suppliers ${where} ORDER BY name, id`, params);
        if (!suppliers.length) return [];
        const ids = suppliers.map((s) => s.id);
        const contacts = await pool.query(
            `SELECT id, supplier_id, ${CONTACT_COLUMNS.join(', ')} FROM core_supplier_contacts WHERE supplier_id IN (${marks(ids)})
             ORDER BY is_primary DESC, contact_name, id`, ids);
        const tags = await pool.query(
            `SELECT l.supplier_id, t.id, t.name, t.color FROM core_supplier_tag_links l JOIN core_supplier_tags t ON t.id = l.tag_id
             WHERE l.supplier_id IN (${marks(ids)}) ORDER BY t.name`, ids);
        return suppliers.map((s) => ({
            ...s,
            is_active: !!s.is_active,
            tags: tags.filter((t) => t.supplier_id === s.id).map(({ supplier_id: _, ...tag }) => tag),
            contacts: contacts.filter((c) => c.supplier_id === s.id).map(({ supplier_id: _, ...c }) => ({ ...c, is_primary: !!c.is_primary }))
        }));
    }

    const list = ({ includeInactive = true } = {}) => load(includeInactive ? '' : 'WHERE is_active = 1');
    const get = async (id) => (await load('WHERE id = ?', [Number(id) || 0]))[0] || null;

    async function inTransaction(work) {
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            const result = await work(conn);
            await conn.commit();
            return result;
        } catch (err) {
            await conn.rollback();
            throw err;
        } finally {
            conn.release();
        }
    }

    async function writeLinks(conn, supplierId, contacts, tagIds) {
        const have = (await conn.query('SELECT id FROM core_supplier_contacts WHERE supplier_id = ?', [supplierId])).map((r) => r.id);
        const kept = new Set(contacts.map((c) => c.id).filter((id) => have.includes(id)));
        for (const id of have) if (!kept.has(id)) await conn.query('DELETE FROM core_supplier_contacts WHERE id = ?', [id]);
        for (const contact of contacts) {
            const values = CONTACT_COLUMNS.map((c) => contact[c]);
            if (kept.has(contact.id)) {
                await conn.query(`UPDATE core_supplier_contacts SET ${CONTACT_COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...values, contact.id]);
            } else {
                await conn.query(`INSERT INTO core_supplier_contacts (supplier_id, ${CONTACT_COLUMNS.join(', ')}) VALUES (?, ${marks(CONTACT_COLUMNS)})`, [supplierId, ...values]);
            }
        }
        await conn.query('DELETE FROM core_supplier_tag_links WHERE supplier_id = ?', [supplierId]);
        // a tag deleted since the form was opened is simply left out
        if (tagIds.length) {
            await conn.query(`INSERT INTO core_supplier_tag_links (supplier_id, tag_id) SELECT ?, id FROM core_supplier_tags WHERE id IN (${marks(tagIds)})`, [supplierId, ...tagIds]);
        }
    }

    async function create(body) {
        const { supplier, contacts, tagIds } = readSupplier(body);
        const id = await inTransaction(async (conn) => {
            const r = await conn.query(`INSERT INTO core_suppliers (${COLUMNS.join(', ')}) VALUES (${marks(COLUMNS)})`, COLUMNS.map((c) => supplier[c]));
            await writeLinks(conn, r.insertId, contacts, tagIds);
            return r.insertId;
        });
        return get(id);
    }

    async function update(id, body) {
        const { supplier, contacts, tagIds } = readSupplier(body);
        await inTransaction(async (conn) => {
            const found = await conn.query('SELECT id FROM core_suppliers WHERE id = ? FOR UPDATE', [Number(id) || 0]);
            if (!found.length) throw new ServiceError(404, 'That supplier no longer exists');
            await conn.query(`UPDATE core_suppliers SET ${COLUMNS.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...COLUMNS.map((c) => supplier[c]), found[0].id]);
            await writeLinks(conn, found[0].id, contacts, tagIds);
        });
        return get(id);
    }

    async function remove(id) {
        const r = await pool.query('DELETE FROM core_suppliers WHERE id = ?', [Number(id) || 0]);
        if (!r.affectedRows) throw new ServiceError(404, 'That supplier no longer exists');
    }

    // ---- the supplier tags (a list of their own, each with a colour) ----
    const readTag = (body = {}) => {
        const color = body.color === undefined || body.color === '' ? DEFAULT_COLOUR : body.color;
        if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) throw new ServiceError(400, 'The colour must look like #3498db');
        return { name: text(body.name, 'Tag name', 100, { required: true }), color };
    };
    const duplicate = (err) => (err && err.code === 'ER_DUP_ENTRY' ? new ServiceError(409, 'Tag name already exists') : err);
    const listTags = () => pool.query('SELECT id, name, color FROM core_supplier_tags ORDER BY name');
    async function createTag(body) {
        const tag = readTag(body);
        try {
            const r = await pool.query('INSERT INTO core_supplier_tags (name, color) VALUES (?, ?)', [tag.name, tag.color]);
            return { id: r.insertId, ...tag };
        } catch (err) { throw duplicate(err); }
    }
    async function updateTag(id, body) {
        const tag = readTag(body);
        try {
            const r = await pool.query('UPDATE core_supplier_tags SET name = ?, color = ? WHERE id = ?', [tag.name, tag.color, Number(id) || 0]);
            if (!r.affectedRows) throw new ServiceError(404, 'That tag no longer exists');
        } catch (err) { throw duplicate(err); }
        return { id: Number(id), ...tag };
    }
    async function removeTag(id) {
        const r = await pool.query('DELETE FROM core_supplier_tags WHERE id = ?', [Number(id) || 0]);
        if (!r.affectedRows) throw new ServiceError(404, 'That tag no longer exists');
    }

    // For pickers, and for people who may not see contacts: no contacts, no account number, no notes.
    const names = async () => (await list()).map((s) => ({
        id: s.id, name: s.name, short_name: s.short_name, is_active: s.is_active, tags: s.tags
    }));

    return {
        list, get, create, update, remove, names, listTags, createTag, updateTag, removeTag,
        // what a module gets as coreApi.suppliers (reading only)
        forModules: Object.freeze({
            list: (options) => list(options),
            get: (id) => get(id),
            listTags: () => listTags()
        })
    };
}

module.exports = { SUPPLIER_WRITE_ROLES, SUPPLIER_DELETE_ROLES, DEFAULT_COLOUR, TABLES, ensureSuppliersSchema, createSuppliersService };
