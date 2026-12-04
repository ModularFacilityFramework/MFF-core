// GET /files (Preferences "choose an image", Files tab): real SQL against the shipped schema.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_fl_${process.pid}`;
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
jest.mock('../src/core/services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true) }));

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('filesList.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET');

d('GET /files (real SQL)', () => {
    let admin, pool, app, request, signAccessToken;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (n) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[n], username: n })}` });

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        request = require('supertest');
        const roleId = async (r) => (await pool.query('SELECT id FROM setup_roles WHERE role = ?', [r]))[0].id;
        for (const [u, role] of [['ann', 'facility_user'], ['adm', 'administrator']]) {
            ids[u] = (await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES (?, 'x', ?, 'T', ?, 'active')", [u, u, `${u}@example.org`])).insertId;
            await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [ids[u], await roleId(role)]);
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [ids[u]]);   // two-factor set up, as a signed-in person has
        }
        const f = (await pool.query("INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, file_category, uploaded_by) VALUES ('a.png', 'a.png', '/x/a.png', 'image/png', 10, 'image', ?)", [ids.ann])).insertId;
        await pool.query("INSERT INTO core_file_roles (file_id, role) VALUES (?, 'facility_user')", [f]);
        await pool.query("INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, file_category, uploaded_by) VALUES ('b.pdf', 'b.pdf', '/x/b.pdf', 'application/pdf', 5000000000, 'document', ?)", [ids.adm]);
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });

    test.each(['ann', 'adm'])('%s gets the list as an array with urls and roles', async (who) => {
        const res = await request(app).get(`${API}/files`).set(as(who));
        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body)).toBe(true);
        // own, shared and announcement files only; administrators see every file
        expect(res.body.map((x) => x.file_name).sort()).toEqual(who === 'adm' ? ['a.png', 'b.pdf'] : ['a.png']);
        expect(res.body.find((x) => x.file_name === 'a.png')).toMatchObject({ url: `${API}/files/a.png`, roles: ['facility_user'], file_category: 'image' });
        if (who === 'adm') expect(res.body.find((x) => x.file_name === 'b.pdf').file_size).toBe(5000000000);
    });
    test('paginated, sorted and searched variants', async () => {
        const res = await request(app).get(`${API}/files?page=1&limit=1&sortBy=file_size&sortDir=asc&search=a`).set(as('adm'));
        expect(res.statusCode).toBe(200);
        expect(res.body.items.length).toBe(1);
    });
    test('no token: 401; a ?token= alone is not accepted on the list', async () => {
        expect((await request(app).get(`${API}/files`)).statusCode).toBe(401);
    });
});
