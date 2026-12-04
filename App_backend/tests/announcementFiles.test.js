// Files attached to announcements: who is told about them, who may download them. Real SQL and the real app: run with
// scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET); skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_annfiles_${process.pid}`;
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

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('announcementFiles.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('announcement attachments (real app)', () => {
    let admin, pool, app, request, signAccessToken, files, service;
    const ids = {};
    const made = [];
    const API = process.env.API_BASE_PATH || '/api';
    const bearer = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const download = (file, who) => request(app).get(`${API}/files/${file.name}`).set(bearer(who));

    async function addUser(username, role) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending)
             VALUES (?, 'x', ?, 'T', ?, 'active', 'standard', 0)`, [username, username, `${username}@example.org`]);
        ids[username] = r.insertId;
        await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }
    async function addUpload(original) {
        const name = await files.saveEncryptedUpload(Buffer.from(`content of ${original}`), original);
        made.push(name);
        const r = await pool.query(
            `INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, file_category, uploaded_by)
             VALUES (?, ?, ?, 'text/plain', 10, 'document', ?)`,
            [name, original, files.getFilePath(name), ids.boss]);
        return { id: r.insertId, name };
    }
    const create = (body) => request(app).post(`${API}/announcements`).set(bearer('boss'))
        .send({ title: 'T', content: 'C', ...body });
    const listFor = (who) => (who ? request(app).get(`${API}/announcements`).set(bearer(who)) : request(app).get(`${API}/announcements`));

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        files = require('../src/core/services/fileService');
        service = require('../src/core/services/announcementFiles');
        app = require('../src/core/index');
        request = require('supertest');
        await files.initializeUploadsDirectory();
        await addUser('boss', 'administrator');
        await addUser('reader', 'facility_user');
    });
    afterAll(async () => {
        for (const name of made) { try { fs.unlinkSync(files.getFilePath(name)); } catch (_) {} }
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });
    beforeEach(async () => { await pool.query('DELETE FROM core_announcements'); });

    test('a deployment without the table gets it at startup', async () => {
        await pool.query('DROP TABLE core_announcement_files');
        await service.ensureAnnouncementFilesSchema(pool);
        await service.ensureAnnouncementFilesSchema(pool);
        expect(await pool.query('SELECT * FROM core_announcement_files')).toHaveLength(0);
    });

    test('attached files are listed for signed-in people only, in order, and can be downloaded by them', async () => {
        const first = await addUpload('b.txt');
        const second = await addUpload('a.txt');
        const picture = await addUpload('pic.txt');
        expect((await download(first, 'reader')).status).toBe(403);

        const made1 = await create({ attachment_ids: [first.id, second.id], image_file_id: picture.id });
        expect(made1.status).toBe(200);
        const shown = (await listFor('reader')).body;
        expect(shown[0].attachments.map((a) => a.original_name)).toEqual(['b.txt', 'a.txt']);
        const anonymous = (await listFor(null)).body;
        expect(anonymous[0].title).toBe('T');
        expect(anonymous[0]).not.toHaveProperty('attachments');

        for (const file of [first, second, picture]) expect((await download(file, 'reader')).status).toBe(200);
        expect((await request(app).get(`${API}/files/${first.name}`)).status).toBe(401);
    });

    test('suspending or deleting the announcement closes the files again', async () => {
        const file = await addUpload('c.txt');
        const { body } = await create({ attachment_ids: [file.id] });
        const put = (extra) => request(app).put(`${API}/announcements/${body.id}`).set(bearer('boss'))
            .send({ title: 'T', content: 'C', weight: 5, ...extra });

        await put({ status: 'suspended' });                                      // no attachment_ids: the files stay
        expect((await download(file, 'reader')).status).toBe(403);
        const all = (await request(app).get(`${API}/announcements/all`).set(bearer('boss'))).body;
        expect(all[0].attachments).toHaveLength(1);

        await put({ status: 'active' });
        expect((await download(file, 'reader')).status).toBe(200);
        await put({ status: 'active', attachment_ids: [] });
        expect((await download(file, 'reader')).status).toBe(403);
        await put({ status: 'active', attachment_ids: [file.id] });
        await request(app).delete(`${API}/announcements/${body.id}`).set(bearer('boss'));
        expect((await download(file, 'reader')).status).toBe(403);
    });

    test('refused: a file that does not exist, too many, not a list; and only administrators attach', async () => {
        const file = await addUpload('d.txt');
        const gone = await create({ attachment_ids: [file.id, 999999] });
        expect(gone.status).toBe(400);
        expect(gone.body.missing).toEqual([999999]);
        expect((await create({ attachment_ids: Array.from({ length: 11 }, (_, i) => i + 1) })).status).toBe(400);
        expect((await create({ attachment_ids: 'x' })).status).toBe(400);
        expect(await pool.query('SELECT id FROM core_announcements')).toHaveLength(0);
        const reader = await request(app).post(`${API}/announcements`).set(bearer('reader'))
            .send({ title: 'T', content: 'C', attachment_ids: [file.id] });
        expect(reader.status).toBe(403);
    });
});
