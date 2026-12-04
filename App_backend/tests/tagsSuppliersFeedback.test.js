// The shared tags, the suppliers and the stored feedback. Real SQL and the real app: run with scripts/isolated-db.sh
// (sets MFF_TEST_DB_SOCKET); skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_tsf_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
const mockMail = jest.fn(async () => {});
jest.mock('../src/core/services/emailService', () => ({
    sendLocalMail: (...a) => mockMail(...a), sendEmail: jest.fn(async () => {}), SYSTEM_EMAIL: 's@example.org', MAIL_ADMIN_EMAIL: ''
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('tagsSuppliersFeedback.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

const schema = () => fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8');

d('tags, suppliers and feedback (real app)', () => {
    let admin, pool, app, request, signAccessToken;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => {
        const headers = { Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` };
        const call = (method) => (url, body) => request(app)[method](`${API}${url}`).set(headers).send(body);
        return { get: call('get'), post: call('post'), put: call('put'), delete: call('delete') };
    };
    const sentTo = () => mockMail.mock.calls.map((c) => c[0]).sort();
    const settle = () => new Promise((r) => setTimeout(r, 200));

    async function addUser(username, role) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending)
             VALUES (?, 'x', ?, 'T', ?, 'active', 'standard', 0)`, [username, username, `${username}@example.org`]);
        ids[username] = r.insertId;
        await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(schema());
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        request = require('supertest');
        await addUser('boss', 'administrator');
        await addUser('manager', 'facility_manager');
        await addUser('tech', 'facility_staff');
        await addUser('super', 'facility_superuser');
        await addUser('ann', 'facility_user');
        await addUser('bob', 'facility_user');
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });
    beforeEach(() => mockMail.mockClear());

    test('a deployment without the tables gets them (and the two Setup pages) at startup', async () => {
        await pool.query(`SET FOREIGN_KEY_CHECKS = 0;
            DROP TABLE core_tags, core_supplier_tag_links, core_supplier_tags, core_supplier_contacts, core_suppliers, core_feedback;
            SET FOREIGN_KEY_CHECKS = 1;
            DELETE FROM setup_page_access WHERE page_key IN ('setup_tags', 'setup_suppliers')`);
        for (let i = 0; i < 2; i += 1) {
            await require('../src/core/services/tagsService').ensureTagsSchema(pool);
            await require('../src/core/services/suppliersService').ensureSuppliersSchema(pool);
            await require('../src/core/services/feedbackService').ensureFeedbackSchema(pool);
        }
        const pages = await pool.query("SELECT page_key FROM setup_page_access WHERE page_key IN ('setup_tags', 'setup_suppliers') ORDER BY page_key");
        expect(pages.map((p) => p.page_key)).toEqual(['setup_suppliers', 'setup_tags']);
        expect((await as('ann').get('/tags')).body).toEqual([]);
        expect((await as('boss').get('/suppliers')).body).toEqual([]);
        expect((await as('ann').get('/feedback')).body).toEqual({ staff: false, items: [] });
    });

    describe('tags', () => {
        beforeAll(async () => { await pool.query('DELETE FROM core_tags'); });

        test('anyone adds; a name is there once; only the maker or the staff change it', async () => {
            expect((await request(app).get(`${API}/tags`)).status).toBe(401);
            const made = await as('ann').post('/tags', { name: '  Cryo   grids ' });
            expect(made.status).toBe(201);
            expect(made.body).toMatchObject({ name: 'Cryo grids', created_by: ids.ann, created_by_name: 'ann T', can_change: true });
            expect((await as('bob').post('/tags', { name: 'cryo GRIDS' })).status).toBe(409);
            expect((await as('bob').post('/tags', { name: '  ' })).status).toBe(400);
            expect((await as('bob').get('/tags')).body[0].can_change).toBe(false);
            expect((await as('bob').put(`/tags/${made.body.id}`, { name: 'x' })).status).toBe(403);
            expect((await as('bob').delete(`/tags/${made.body.id}`)).status).toBe(403);
            expect((await as('manager').put(`/tags/${made.body.id}`, { name: 'Grids' })).body.name).toBe('Grids');
            expect((await as('ann').delete(`/tags/${made.body.id}`)).status).toBe(200);
            expect((await as('ann').delete(`/tags/${made.body.id}`)).status).toBe(404);
        });

        test('what a module gets: list, get, findOrCreate; a tag stays when its maker is deleted', async () => {
            const { createTagsService } = require('../src/core/services/tagsService');
            const tags = createTagsService(pool).forModules;
            await addUser('gone', 'facility_user');
            const one = await tags.findOrCreate('Lysozyme', ids.gone);
            expect(await tags.findOrCreate('lysozyme', ids.bob)).toEqual(one);
            expect(await tags.get([one.id, 999, 'x'])).toEqual([one]);
            expect(await tags.get([])).toEqual([]);
            await pool.query('DELETE FROM setup_users WHERE id = ?', [ids.gone]);
            expect(await tags.list()).toEqual([one]);
        });
    });

    describe('suppliers', () => {
        test('who may see, change and delete', async () => {
            const made = await as('tech').post('/suppliers', { name: 'Acme', account_number: 'AC-1', notes: 'private' });
            expect(made.status).toBe(201);
            const names = await as('ann').get('/suppliers/names');
            expect(names.body).toContainEqual({ id: made.body.id, name: 'Acme', short_name: null, is_active: true, tags: [] });
            expect((await as('ann').get('/suppliers')).status).toBe(403);
            expect((await as('ann').post('/suppliers', { name: 'Mine' })).status).toBe(403);
            expect((await as('ann').post('/suppliers/tags', { name: 'x' })).status).toBe(403);
            expect((await as('tech').delete(`/suppliers/${made.body.id}`)).status).toBe(403);
            expect((await as('manager').delete(`/suppliers/${made.body.id}`)).status).toBe(200);
        });

        test('contacts keep their ids over an edit; one primary; empty rows are dropped; tags with colours', async () => {
            const tag = (await as('tech').post('/suppliers/tags', { name: 'Gas', color: '#3498db' })).body;
            expect((await as('tech').post('/suppliers/tags', { name: 'gas' })).status).toBe(409);
            expect((await as('tech').post('/suppliers/tags', { name: 'Ice', color: 'red' })).status).toBe(400);
            const made = (await as('tech').post('/suppliers', {
                name: 'Boron', tag_ids: [tag.id, 999],
                contacts: [{ contact_name: 'Zed', is_primary: true }, { email: 'a@example.org', is_primary: true }, { role: 'nobody' }]
            })).body;
            expect(made.tags).toEqual([{ id: tag.id, name: 'Gas', color: '#3498db' }]);
            expect(made.contacts.map((c) => [c.contact_name, c.is_primary])).toEqual([['Zed', true], [null, false]]);

            const [zed, other] = made.contacts;
            const edited = (await as('tech').put(`/suppliers/${made.id}`, {
                name: 'Boron Ltd', is_active: 0, contacts: [{ ...zed, phone: '123' }, { contact_name: 'New' }]
            })).body;
            expect(edited).toMatchObject({ name: 'Boron Ltd', is_active: false, tags: [] });
            expect(edited.contacts[0]).toMatchObject({ id: zed.id, phone: '123' });
            expect(edited.contacts.map((c) => c.id)).not.toContain(other.id);

            // another supplier cannot take over a contact by naming its id
            const second = (await as('tech').post('/suppliers', { name: 'Carbon', contacts: [{ id: zed.id, contact_name: 'Thief' }] })).body;
            expect(second.contacts[0].id).not.toBe(zed.id);
            expect((await as('tech').get('/suppliers')).body.find((s) => s.id === made.id).contacts[0].contact_name).toBe('Zed');

            expect((await as('tech').put('/suppliers/999999', { name: 'x' })).status).toBe(404);
            expect((await as('tech').post('/suppliers', { name: '' })).status).toBe(400);
            const modules = require('../src/core/services/suppliersService').createSuppliersService(pool).forModules;
            expect((await modules.get(made.id)).contacts[0].contact_name).toBe('Zed');
            expect((await modules.list({ includeInactive: false })).map((s) => s.name)).toEqual(['Carbon']);
            expect(await modules.get(999999)).toBeNull();
        });
    });

    describe('feedback', () => {
        beforeEach(async () => { await pool.query('DELETE FROM core_feedback'); await pool.query('DELETE FROM setup_user_preferences'); });
        const send = (who, extra = {}) => as(who).post('/feedback', { title: 'Fridge', description: 'It leaks', type: 'complaint', category: 'equipment', rating: 2, ...extra });

        test('stored, and sent to the administrators and managers when nobody is picked', async () => {
            expect((await send('ann')).status).toBe(201);
            await settle();
            expect(sentTo()).toEqual(['boss@example.org', 'manager@example.org']);
            expect(mockMail.mock.calls[0][1]).toBe('New feedback (Complaint): Fridge');
            expect(mockMail.mock.calls[0][2]).toContain('From: ann T');
            const mine = (await as('ann').get('/feedback')).body;
            expect(mine.items[0]).toMatchObject({ title: 'Fridge', status: 'submitted', rating: 2, is_anonymous: false });
            expect((await as('bob').get('/feedback')).body.items).toEqual([]);
            expect((await as('super').get('/feedback')).body).toMatchObject({ staff: true, items: [{ author_name: 'ann T' }] });
        });

        test('sent to the people picked for ticket notifications', async () => {
            await pool.query('INSERT INTO setup_user_preferences (user_id, ticket_notification_user_ids) VALUES (?, ?)', [ids.boss, `${ids.tech}`]);
            await send('ann');
            await settle();
            expect(sentTo()).toEqual(['tech@example.org']);
        });

        test('anonymous: no user is stored and no name is sent', async () => {
            await send('ann', { anonymous: true });
            await settle();
            const [row] = await pool.query('SELECT user_id, is_anonymous FROM core_feedback');
            expect(row).toMatchObject({ user_id: null, is_anonymous: 1 });
            expect(mockMail.mock.calls[0][2]).toContain('From: Anonymous');
            expect(JSON.stringify(mockMail.mock.calls.map((c) => c[2]))).not.toMatch(/ann/);
            expect((await as('ann').get('/feedback')).body.items).toEqual([]);
            expect((await as('tech').get('/feedback')).body.items[0].author_name).toBeNull();
        });

        test('staff answer and the author is told; only administrators delete; bad values are refused', async () => {
            const { id } = (await send('ann')).body;
            await settle();
            mockMail.mockClear();
            expect((await as('ann').put(`/feedback/${id}`, { status: 'resolved' })).status).toBe(403);
            expect((await as('tech').put(`/feedback/${id}`, { status: 'nonsense' })).status).toBe(400);
            const answered = (await as('tech').put(`/feedback/${id}`, { status: 'planned', response: 'New seal ordered' })).body;
            expect(answered).toMatchObject({ status: 'planned', response: 'New seal ordered', responded_by_name: 'tech T' });
            await settle();
            expect(sentTo()).toEqual(['ann@example.org']);
            expect(mockMail.mock.calls[0][2]).toContain('New seal ordered');
            mockMail.mockClear();
            await as('tech').put(`/feedback/${id}`, { status: 'planned', response: 'New seal ordered' });   // nothing new
            await settle();
            expect(mockMail).not.toHaveBeenCalled();
            expect((await as('tech').delete(`/feedback/${id}`)).status).toBe(403);
            expect((await as('boss').delete(`/feedback/${id}`)).status).toBe(200);
            for (const bad of [{ title: '' }, { description: ' ' }, { rating: 6 }, { type: 'x' }, { category: 'constructor' }]) {
                expect((await send('bob', bad)).status).toBe(400);
            }
        });

        test('a mail server that fails loses nothing', async () => {
            mockMail.mockRejectedValue(new Error('no mail'));
            expect((await send('bob')).status).toBe(201);
            await settle();
            expect(await pool.query('SELECT id FROM core_feedback')).toHaveLength(1);
            mockMail.mockImplementation(async () => {});
        });
    });
});
