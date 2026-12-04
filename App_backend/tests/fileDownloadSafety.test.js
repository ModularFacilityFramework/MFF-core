// What GET /files/:filename and /public-files may serve, and how. Real SQL and the real app: run with
// scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET); skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const os = require('os');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_files_${process.pid}`;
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
if (!SOCKET) console.warn('fileDownloadSafety.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>window.x = 1</script></svg>';

d('serving uploaded files (real app)', () => {
    let admin, pool, app, request, signAccessToken, files, canaryDir, canary, publicName;
    const ids = {};
    const made = [];
    const API = process.env.API_BASE_PATH || '/api';
    const token = (name) => signAccessToken({ sub: ids[name], username: name });
    const bearer = (name) => ({ Authorization: `Bearer ${token(name)}` });
    const url = (name) => `${API}/files/${encodeURIComponent(name)}`;
    const withToken = (name, who) => `${url(name)}?token=${token(who)}`;

    async function addUser(username, role = 'facility_user') {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending)
             VALUES (?, 'x', ?, 'T', ?, 'active', 'standard', 0)`, [username, username, `${username}@example.org`]);
        ids[username] = r.insertId;
        await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }
    async function addUpload(owner, original, type, content) {
        const name = await files.saveEncryptedUpload(Buffer.from(content), original);
        made.push(name);
        await pool.query(
            `INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, file_category, uploaded_by)
             VALUES (?, ?, ?, ?, ?, 'document', ?)`,
            [name, original, files.getFilePath(name), type, content.length, ids[owner]]);
        return name;
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        files = require('../src/core/services/fileService');
        app = require('../src/core/index');
        request = require('supertest');
        await files.initializeUploadsDirectory();
        await files.initializePublicUploadsDirectory();
        await addUser('owner');
        await addUser('other', 'facility_staff');
        canaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-canary-'));
        canary = path.join(canaryDir, 'outside.txt');
        fs.writeFileSync(canary, 'CANARY-outside-the-upload-folder');
        publicName = `zz-test-${process.pid}.svg`;
        fs.writeFileSync(path.join(files.getPublicUploadsDir(), publicName), SVG);
    });
    afterAll(async () => {
        for (const name of made) { try { fs.unlinkSync(files.getFilePath(name)); } catch (_) {} }
        if (publicName) { try { fs.unlinkSync(path.join(files.getPublicUploadsDir(), publicName)); } catch (_) {} }
        if (canary) { try { fs.unlinkSync(canary); fs.rmdirSync(canaryDir); } catch (_) {} }
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });

    describe('only a file in the upload folder', () => {
        const up = () => `${'../'.repeat(24)}${canary.slice(1)}`;

        test('an encoded slash cannot reach a file outside it (header sign-in)', async () => {
            const res = await request(app).get(url(up())).set(bearer('owner'));
            expect(res.status).toBe(404);
            expect(String(res.text || res.body)).not.toContain('CANARY');
        });

        test('the same with ?token=', async () => {
            const res = await request(app).get(withToken(up(), 'owner'));
            expect(res.status).toBe(404);
            expect(String(res.text || res.body)).not.toContain('CANARY');
        });

        test('getFilePath refuses anything but a plain file name', () => {
            for (const bad of ['../x', '..', '.', '', 'a/b', '/etc/passwd', 'a\0b', '.env', undefined, null, 5]) {
                expect(() => files.getFilePath(bad)).toThrow();
            }
            expect(files.getFilePath('1700000000000_ab12.svg').endsWith(`${path.sep}1700000000000_ab12.svg`)).toBe(true);
        });
    });

    describe('a served file is never run as a page of MFF', () => {
        test('an uploaded SVG is sandboxed and its type is not guessed', async () => {
            const name = await addUpload('owner', 'drawing.svg', 'image/svg+xml', SVG);
            const res = await request(app).get(url(name)).set(bearer('owner'));
            expect(res.status).toBe(200);
            expect(res.headers['content-security-policy']).toBe('sandbox');
            expect(res.headers['x-content-type-options']).toBe('nosniff');
            expect(res.headers['content-type']).toContain('image/svg+xml');
        });

        test('so is a public branding file', async () => {
            const res = await request(app).get(`${API}/public-files/${publicName}`);
            expect(res.status).toBe(200);
            expect(res.headers['content-security-policy']).toBe('sandbox');
            expect(res.headers['x-content-type-options']).toBe('nosniff');
        });
    });

    describe('?token= works only for MFF\'s own pages', () => {
        let name;
        beforeAll(async () => { name = await addUpload('owner', 'note.txt', 'text/plain', 'private note'); });
        const get = (headers) => request(app).get(withToken(name, 'owner')).set(headers);

        test.each(['cross-site', 'same-site', 'none'])('refused when the browser says %s', async (site) => {
            const res = await get({ 'Sec-Fetch-Site': site });
            expect(res.status).toBe(403);
            expect(res.text).not.toContain('private note');
        });

        test('allowed from the same origin', async () => {
            expect((await get({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
        });

        test('allowed when the browser says nothing (plain HTTP, a program)', async () => {
            expect((await get({})).status).toBe(200);
        });

        test('refused for another site\'s Origin when there is no Sec-Fetch-Site', async () => {
            expect((await get({ Origin: 'https://elsewhere.example' })).status).toBe(403);
        });

        test('a sign-in in the Authorization header is not affected', async () => {
            const res = await request(app).get(url(name)).set(bearer('owner')).set('Sec-Fetch-Site', 'cross-site');
            expect(res.status).toBe(200);
        });

        test('the token\'s user still needs access to the file', async () => {
            const res = await request(app).get(withToken(name, 'other')).set('Sec-Fetch-Site', 'same-origin');
            expect(res.status).toBe(403);
        });
    });

    describe('when core cannot check who may have a file', () => {
        test('nothing is served', async () => {
            const name = await addUpload('owner', 'secret.txt', 'text/plain', 'private note');
            await pool.query('RENAME TABLE core_file_roles TO zz_file_roles_away');
            try {
                const res = await request(app).get(url(name)).set(bearer('other'));
                expect(res.status).toBe(503);
                expect(res.headers['content-disposition']).toBeUndefined();
            } finally {
                await pool.query('RENAME TABLE zz_file_roles_away TO core_file_roles');
            }
        });
    });
});
