// Creating a record-only (no-login) user: POST /users/no-login. Pure validation tests always run; the route tests
// use real SQL, same opt-in as accounts.test.js (MFF_TEST_DB_SOCKET, or MFF_TEST_DB_HOST + MFF_TEST_DB_USER).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');
const { normalizeNoLoginInput } = require('../src/core/services/accountsService');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_nlc_${process.pid}`;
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

describe('normalizeNoLoginInput', () => {
    const ok = { username: ' jdoe ', first_name: ' Jo ', last_name: 'Doe', email: ' jo@x.org ' };
    test('requires username, first name, last name and email; trims; empty optional becomes null; status defaults to active', () => {
        const { value } = normalizeNoLoginInput({ ...ok, room: '  ', faculty: 'Sci', group_id: '' });
        expect(value).toMatchObject({ username: 'jdoe', first_name: 'Jo', last_name: 'Doe', email: 'jo@x.org', status: 'active', room: null, faculty: 'Sci', group_id: null, job_position_id: null });
        for (const k of ['username', 'first_name', 'last_name', 'email']) {
            expect(normalizeNoLoginInput({ ...ok, [k]: '  ' }).error).toMatch(/required/);
        }
        expect(normalizeNoLoginInput(undefined).error).toMatch(/required/);
    });
    test('rejects a bad email, status, group and job position', () => {
        expect(normalizeNoLoginInput({ ...ok, email: 'nope' }).error).toMatch(/valid email/);
        expect(normalizeNoLoginInput({ ...ok, status: 'suspended' }).error).toMatch(/status/);
        expect(normalizeNoLoginInput({ ...ok, group_id: 'abc' }).error).toMatch(/group/);
        expect(normalizeNoLoginInput({ ...ok, job_position_id: -3 }).error).toMatch(/job position/);
        expect(normalizeNoLoginInput({ ...ok, username: 'x'.repeat(51) }).error).toMatch(/50/);
    });
    test('digit usernames are fine (migrated users have them)', () => {
        expect(normalizeNoLoginInput({ ...ok, username: '13' }).value.username).toBe('13');
    });
});

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('noLoginCreate.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');

d('POST /users/no-login (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, email, accounts;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Passw0rdOK';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const create = (body, who = 'adm') => request(app).post(`${API}/users/no-login`).set(as(who)).send(body);
    const row = async (name) => (await pool.query('SELECT * FROM setup_users WHERE username = ?', [name]))[0];
    let groupId, positionId;

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        accounts = require('../src/core/services/accountsService');
        email = require('../src/core/services/emailService');
        app = require('../src/core/index');
        request = require('supertest');
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });
    beforeEach(async () => {
        await pool.query('DELETE FROM core_refresh_tokens; DELETE FROM setup_user_roles; DELETE FROM setup_users; DELETE FROM setup_groups');
        require('../src/core/services/cache').del('users:all:default');
        email.sendEmail.mockClear();
        const hash = await bcrypt.hash(PW, 4);
        const mk = async (u, role) => {
            const r = await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES (?, ?, ?, 'T', ?, 'active')", [u, hash, u, `${u}@example.org`]);
            ids[u] = r.insertId;
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
            await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
        };
        await mk('adm', 'administrator');
        await mk('fm', 'facility_manager');
        await mk('fu', 'facility_user');
        groupId = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Smith lab')")).insertId;
        positionId = (await pool.query('SELECT id FROM setup_job_positions ORDER BY id LIMIT 1'))[0].id;
    });

    test('creates a record-only user stored like the migrated ones, with group/job position, and sends no email', async () => {
        const r = await create({ username: 'phd1', first_name: 'Pia', last_name: 'Student', email: 'pia@x.org', group_id: groupId, job_position_id: positionId, university: 'UNI', building: 'B1', profile_link: 'https://x.org/p' });
        expect(r.statusCode).toBe(201);
        const u = await row('phd1');
        expect(u).toMatchObject({ id: r.body.id, account_type: 'no_login', password_hash: accounts.NO_LOGIN_HASH, registration_pending: 0, totp_enabled: 0, status: 'active', group_id: groupId, job_position_id: positionId, university: 'UNI', building: 'B1', faculty: null, email: 'pia@x.org' });
        const roles = await pool.query('SELECT r.role FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id WHERE ur.user_id = ?', [u.id]);
        expect(roles.map((x) => x.role)).toEqual(['facility_user']);
        expect(email.sendEmail).not.toHaveBeenCalled();
        expect(email.sendLocalMail).not.toHaveBeenCalled();
    });

    test('appears in GET /users as no_login and in coreApi-visible group membership', async () => {
        await create({ username: 'sup1', first_name: 'Sam', last_name: 'Super', email: 'sam@x.org', group_id: groupId });
        const list = (await request(app).get(`${API}/users`).set(as('adm'))).body.users;
        const u = list.find((x) => x.username === 'sup1');
        expect(u).toMatchObject({ account_type: 'no_login', status: 'active', registration_pending: 0, group_id: groupId, group_name: 'Smith lab' });
    });

    test('cannot log in or reset a password, whatever is typed', async () => {
        await create({ username: 'phd2', first_name: 'A', last_name: 'B', email: 'a@x.org' });
        for (const pw of [PW, accounts.NO_LOGIN_HASH, 'x']) {
            const l = await request(app).post(`${API}/auth/login`).send({ username: 'phd2', password: pw });
            expect(l.statusCode).toBe(401);
            expect(l.body.accessToken).toBeUndefined();
        }
        await request(app).post(`${API}/auth/reset-password-request`).send({ username: 'phd2' });
        expect(email.sendEmail).not.toHaveBeenCalled();
        expect(await pool.query("SELECT 1 FROM setup_password_resets r JOIN setup_users u ON u.id = r.user_id WHERE u.username = 'phd2'")).toHaveLength(0);
    });

    test('duplicate username or email -> 409, bad input -> 400, nothing half-created', async () => {
        expect((await create({ username: 'dup', first_name: 'A', last_name: 'B', email: 'dup@x.org' })).statusCode).toBe(201);
        expect((await create({ username: 'DUP', first_name: 'A', last_name: 'B', email: 'other@x.org' })).statusCode).toBe(409);
        expect((await create({ username: 'dup2', first_name: 'A', last_name: 'B', email: 'dup@x.org' })).statusCode).toBe(409);
        expect((await create({ username: 'n', first_name: 'A', last_name: 'B', email: 'nope' })).statusCode).toBe(400);
        expect((await create({ username: 'n', first_name: 'A', last_name: 'B', email: 'n@x.org', group_id: 99999 })).statusCode).toBe(400);
        expect((await create({ username: 'n', first_name: 'A', last_name: 'B', email: 'n@x.org', job_position_id: 99999 })).statusCode).toBe(400);
        expect(await row('n')).toBeUndefined();
        expect(await row('dup2')).toBeUndefined();
    });

    test('only administrator/developer may create one', async () => {
        const body = { username: 'x1', first_name: 'A', last_name: 'B', email: 'x1@x.org' };
        expect((await create(body, 'fu')).statusCode).toBe(403);
        expect((await create(body, 'fm')).statusCode).toBe(403);
        expect((await request(app).post(`${API}/users/no-login`).send(body)).statusCode).toBe(401);
        expect(await row('x1')).toBeUndefined();
    });

    test('can be created inactive; later turned into a login user from the edit route (needs a password), then logs in', async () => {
        const id = (await create({ username: 'conv', first_name: 'C', last_name: 'V', email: 'conv@x.org', status: 'inactive' })).body.id;
        expect((await row('conv')).status).toBe('inactive');
        const weak = await request(app).put(`${API}/users/${id}`).set(as('adm')).send({ account_type: 'standard', status: 'active' });
        expect(weak.statusCode).toBe(400);
        const up = await request(app).put(`${API}/users/${id}`).set(as('adm')).send({ account_type: 'standard', status: 'active', password: 'BrandNew1pass' });
        expect(up.statusCode).toBe(200);
        const l = await request(app).post(`${API}/auth/login`).send({ username: 'conv', password: 'BrandNew1pass' });
        expect(l.statusCode).toBe(200);
    });
});
