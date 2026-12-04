// Facility branding: app (header) logo, favicon, login logo. Each slot is independent - choosing, replacing or
// removing one never changes another, and what is saved is what GET returns after a reload.
// Real SQL, same opt-in as accounts.test.js (MFF_TEST_DB_SOCKET, or MFF_TEST_DB_HOST + MFF_TEST_DB_USER).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_brand_${process.pid}`;
const conf = (database) => ({
    ...(SOCKET ? { socketPath: SOCKET } : { host: HOST }),
    user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});
const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));

// no real files on disk in this test: record what gets published to the public uploads directory instead
const mockPublished = [];
const mockPublicDir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'mff-brand-'));
jest.mock('../src/core/services/fileService', () => ({
    ...jest.requireActual('../src/core/services/fileService'),
    copyToPublicUploads: jest.fn(async (name) => { mockPublished.push(name); }),
    getPublicUploadsDir: () => mockPublicDir
}));

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('branding.test.js skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');

d('facility branding slots (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, branding;
    const ids = {}, files = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const put = (body, who = 'adm') => request(app).put(`${API}/app-branding`).set(as(who)).send(body);
    const get = () => request(app).get(`${API}/app-branding`);
    const loginLogo = () => request(app).get(`${API}/login-logo`);
    const savePrefs = (body, who = 'adm') => request(app).put(`${API}/user-preferences`).set(as(who)).send(body);
    const pathOf = (key) => `uploads/${key}.png`;      // what is stored in core_file_uploads.file_path
    const nameOf = (key) => `${key}.png`;               // what the API returns (file name only)

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        branding = require('../src/core/services/brandingService');
        app = require('../src/core/index');
        request = require('supertest');
        const mk = async (u, role) => {
            const r = await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES (?, 'x', ?, 'T', ?, 'active')", [u, u, `${u}@example.org`]);
            ids[u] = r.insertId;
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
            await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
        };
        await mk('adm', 'administrator');
        await mk('adm2', 'administrator');
        await mk('fu', 'facility_user');
        for (const k of ['a', 'b', 'c', 'd', 'e']) {
            const r = await pool.query(
                "INSERT INTO core_file_uploads (uploaded_by, original_name, file_name, file_path, file_type, file_size) VALUES (?, ?, ?, ?, 'image/png', 10)",
                [ids.adm, `${k}.png`, `${k}.png`, pathOf(k)]);
            files[k] = r.insertId;
        }
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });
    beforeEach(async () => { await pool.query('DELETE FROM core_app_branding; DELETE FROM setup_user_preferences'); });

    test('choosing one slot publishes only that slot\'s file', async () => {
        for (const n of ['a.png', 'b.png', 'c.png']) fs.writeFileSync(path.join(mockPublicDir, n), 'x');   // already published
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        mockPublished.length = 0;
        const r = await put({ favicon_file_id: files.e });
        expect(r.body).toMatchObject({ success: true, copyErrors: [] });
        expect(Array.from(new Set(mockPublished))).toEqual(['e.png']);   // not a.png / c.png
    });

    test('the public endpoints never reveal an absolute server path, and are always revalidated', async () => {
        // production stores absolute paths in file_path
        await pool.query("UPDATE core_file_uploads SET file_path = CONCAT('/srv/app/App_backend/uploads/', file_name)");
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        const r = await get();
        expect(r.headers['cache-control']).toMatch(/no-cache/);
        expect(JSON.stringify(r.body)).not.toMatch(/\/srv\/|\/uploads\//);
        expect(r.body).toMatchObject({ facultyLogoPath: 'a.png', faviconPath: 'b.png', loginLogoPath: 'c.png' });
        const l = await loginLogo();
        expect(l.headers['cache-control']).toMatch(/no-cache/);
        expect(JSON.stringify(l.body)).not.toMatch(/\/srv\/|\/uploads\//);
        expect(l.body).toMatchObject({ loginLogoUrl: 'c.png', loginLogoPath: 'c.png' });
    });

    test('starts empty: every slot null', async () => {
        const r = await get();
        expect(r.statusCode).toBe(200);
        expect(r.body).toMatchObject({ facultyLogoPath: null, faviconPath: null, loginLogoPath: null, favicon_file_id: null, faculty_logo_file_id: null, login_logo_file_id: null });
    });

    test('setting each slot alone changes only that slot', async () => {
        expect((await put({ faculty_logo_file_id: files.a })).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: null, login_logo_file_id: null });
        expect((await put({ favicon_file_id: files.b })).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: null });
        expect((await put({ login_logo_file_id: files.c })).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({
            faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c,
            facultyLogoPath: nameOf('a'), faviconPath: nameOf('b'), loginLogoPath: nameOf('c')
        });
    });

    test('replacing one slot leaves the other two exactly as they were', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        await put({ favicon_file_id: files.e });
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.e, login_logo_file_id: files.c });
        await put({ login_logo_file_id: files.d });
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.e, login_logo_file_id: files.d });
    });

    test('removing one slot (null) clears only that slot', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        expect((await put({ favicon_file_id: null })).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: null, faviconPath: null, login_logo_file_id: files.c });
        expect((await put({ login_logo_file_id: '' })).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: null, login_logo_file_id: null, loginLogoPath: null });
    });

    test('two different admins saving different slots do not displace each other (the old per-admin row bug)', async () => {
        await put({ faculty_logo_file_id: files.a }, 'adm');
        await put({ favicon_file_id: files.b }, 'adm2');
        await put({ login_logo_file_id: files.c }, 'adm');
        await put({ faculty_logo_file_id: files.d }, 'adm2');
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.d, favicon_file_id: files.b, login_logo_file_id: files.c });
    });

    test('a sent null for one key never touches the keys that are absent; an empty body changes nothing', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        expect((await put({})).statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
    });

    test('GET /login-logo follows only the login slot', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b });
        expect((await loginLogo()).body.loginLogoUrl).toBeNull();
        await put({ login_logo_file_id: files.c });
        expect((await loginLogo()).body).toMatchObject({ loginLogoUrl: 'c.png', loginLogoPath: 'c.png' });
        await put({ favicon_file_id: files.e, faculty_logo_file_id: null });
        expect((await loginLogo()).body).toMatchObject({ loginLogoUrl: 'c.png' });
        await put({ login_logo_file_id: null });
        expect((await loginLogo()).body.loginLogoUrl).toBeNull();
        expect((await get()).body).toMatchObject({ favicon_file_id: files.e });
    });

    test('saving the profile image (PUT /user-preferences) leaves facility branding alone', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        const r = await savePrefs({ user_image_file_id: files.d, theme: 'light', favicon_file_id: files.e, faculty_logo_file_id: files.e, login_logo_file_id: files.e });
        expect(r.statusCode).toBe(200);
        expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: files.c });
        const prefs = await request(app).get(`${API}/user-preferences`).set(as('adm'));
        expect(prefs.body.user_image_file_id).toBe(files.d);
        // and the profile image is per user: another admin's is unaffected
        const other = await request(app).get(`${API}/user-preferences`).set(as('adm2'));
        expect(other.body.user_image_file_id || null).toBeNull();
    });

    test('changing branding does not change the saved profile image', async () => {
        await savePrefs({ user_image_file_id: files.d });
        await put({ favicon_file_id: files.b });
        await put({ faculty_logo_file_id: null });
        const prefs = await request(app).get(`${API}/user-preferences`).set(as('adm'));
        expect(prefs.body.user_image_file_id).toBe(files.d);
    });

    test('only admin-capable roles may change branding; a bad or unknown file id is a 400 and changes nothing', async () => {
        await put({ favicon_file_id: files.b });
        expect((await put({ favicon_file_id: files.c }, 'fu')).statusCode).toBe(403);
        expect((await put({ favicon_file_id: 'abc' })).statusCode).toBe(400);
        const r = await put({ favicon_file_id: 999999, login_logo_file_id: files.c });
        expect(r.statusCode).toBe(400);
        // all-or-nothing: the valid login slot in the same body was not saved either
        expect((await get()).body).toMatchObject({ favicon_file_id: files.b, login_logo_file_id: null });
    });

    test('a slot whose file was deleted reads as empty, the others stay', async () => {
        await put({ faculty_logo_file_id: files.a, favicon_file_id: files.b });
        await pool.query('INSERT INTO core_file_uploads (uploaded_by, original_name, file_name, file_path, file_type, file_size) VALUES (?, "g.png", "g.png", "uploads/g.png", "image/png", 1)', [ids.adm]);
        const gone = (await pool.query('SELECT id FROM core_file_uploads WHERE file_name = "g.png"'))[0].id;
        await put({ login_logo_file_id: gone });
        await pool.query('SET FOREIGN_KEY_CHECKS=0; DELETE FROM core_file_uploads WHERE id = ?; SET FOREIGN_KEY_CHECKS=1', [gone]);
        const b = (await get()).body;
        expect(b).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.b, login_logo_file_id: null });
    });

    describe('ensureBrandingSchema (existing deployments)', () => {
        test('creates the table and carries over what is live today, per slot, from the most recently saved row', async () => {
            await pool.query('DROP TABLE core_app_branding');
            await pool.query('DELETE FROM setup_user_preferences');
            // two admins, each with different slots set in the legacy columns; newest non-null per column wins
            await pool.query('INSERT INTO setup_user_preferences (user_id, faculty_logo_file_id, favicon_file_id, login_logo_file_id, updated_at) VALUES (?, ?, ?, NULL, "2026-01-01 10:00:00")', [ids.adm, files.a, files.b]);
            await pool.query('INSERT INTO setup_user_preferences (user_id, faculty_logo_file_id, favicon_file_id, login_logo_file_id, updated_at) VALUES (?, NULL, ?, ?, "2026-02-01 10:00:00")', [ids.adm2, files.e, files.c]);
            const res = await branding.ensureBrandingSchema(pool);
            expect(res).toMatchObject({ created: true, seeded: 3 });
            expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.e, login_logo_file_id: files.c });
            // running it again changes nothing
            expect(await branding.ensureBrandingSchema(pool)).toMatchObject({ created: false, seeded: 0 });
            expect((await get()).body).toMatchObject({ faculty_logo_file_id: files.a, favicon_file_id: files.e, login_logo_file_id: files.c });
        });
    });
});
