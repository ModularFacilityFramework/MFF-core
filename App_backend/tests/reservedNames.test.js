// System and blocked user names are refused at registration, when an administrator creates an account and at approval.
// The route tests go through the real app and need scripts/isolated-db.sh (MFF_TEST_DB_SOCKET); they skip otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { refusedName } = require('../src/core/services/reservedNames');

const none = { query: async () => [] };
const answers = (entry) => async () => entry;

describe('which names are refused', () => {
    test('the well-known system names even where this server has no such account', async () => {
        for (const name of ['root', 'ROOT', ' mysql ', 'slurm', 'beegfs']) {
            expect(await refusedName(none, name, answers({ status: 'none' }))).toMatchObject({ reason: 'system', status: 400 });
        }
    });

    test('any system account of the server, in either spelling', async () => {
        const lookup = async (name) => (name === 'backupsvc' ? { status: 'found', system: true } : { status: 'none' });
        expect((await refusedName(none, 'BackupSvc', lookup)).message).toMatch(/This name is a system account/);
        expect(await refusedName(none, 'jdoe', answers({ status: 'found', system: false }))).toBeNull();
        expect(await refusedName(none, 'jdoe', answers({ status: 'none' }))).toBeNull();
    });

    test('the facility\'s own list; a name that cannot be checked is not let through', async () => {
        const listed = { query: async (sql, [name]) => (name === 'frontdesk' ? [1] : []) };
        expect(await refusedName(listed, 'FrontDesk', answers({ status: 'none' }))).toMatchObject({ reason: 'blocked' });
        expect(await refusedName(listed, 'jdoe', answers({ status: 'unknown' }))).toMatchObject({ reason: 'unchecked', status: 503 });
        const noTable = { query: async () => { throw Object.assign(new Error('no table'), { errno: 1146 }); } };
        expect(await refusedName(noTable, 'jdoe', answers({ status: 'none' }))).toBeNull();
    });
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_names_${process.pid}`;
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
if (!SOCKET) console.warn('reservedNames.test.js route tests skipped: run them with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('refusing names through the real app', () => {
    let admin, pool, app, request, jwt;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Str0ngPassword';
    const as = (name) => ({ Authorization: `Bearer ${jwt.signAccessToken({ sub: ids[name], username: name })}` });
    const call = (method, url, name = 'boss') => request(app)[method](`${API}${url}`).set(as(name));
    const person = (username, extra = {}) => ({ username, first_name: 'Test', last_name: 'Person', email: `${username}@example.org`, ...extra });
    const row = async (id) => (await pool.query('SELECT status, registration_pending, account_type FROM setup_users WHERE id = ?', [id]))[0];

    async function addUser(username, { role = 'facility_user', status = 'active', pending = 0, type = 'standard' } = {}) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled)
             VALUES (?, '$2b$04$abcdefghijklmnopqrstuu', 'Test', 'Person', ?, ?, ?, ?, 1)`,
            [username, `${username}@example.org`, status, type, pending]);
        ids[username] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
        return r.insertId;
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        jwt = require('../src/core/services/jwtService');
        app = require('../src/core/index');
        request = require('supertest');
        await addUser('boss', { role: 'administrator' });
        await addUser('ann');
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });

    test('the list: administrators add and remove names; nobody else sees it', async () => {
        expect((await call('post', '/users/blocked-names').send({ username: ' FrontDesk ' })).status).toBe(201);
        expect((await call('post', '/users/blocked-names').send({ username: 'frontdesk' })).status).toBe(409);
        expect((await call('post', '/users/blocked-names').send({ username: 'two words' })).status).toBe(400);
        expect((await call('post', '/users/blocked-names').send({ username: 'root' })).status).toBe(409);
        const listed = (await call('get', '/users/blocked-names')).body.names;
        expect(listed).toEqual([expect.objectContaining({ username: 'frontdesk', added_by_username: 'boss' })]);
        for (const method of ['get', 'post']) expect((await call(method, '/users/blocked-names', 'ann')).status).toBe(403);
        expect((await call('delete', '/users/blocked-names/frontdesk', 'ann')).status).toBe(403);
        await call('post', '/users/blocked-names').send({ username: 'spare' });
        expect((await call('delete', '/users/blocked-names/spare')).status).toBe(200);
        expect((await call('delete', '/users/blocked-names/spare')).status).toBe(404);
    });

    test('registration is refused with the reason, and nothing is stored', async () => {
        for (const url of ['/auth/register-smtp', '/auth/register-mail']) {
            const system = await request(app).post(`${API}${url}`).send(person('daemon', { password: PW }));
            expect(system.status).toBe(400);
            expect(system.body.message).toMatch(/This name is a system account/);
            const listed = await request(app).post(`${API}${url}`).send(person('frontdesk', { password: PW }));
            expect(listed.status).toBe(400);
            expect(listed.body.message).toMatch(/blocked by the facility/);
        }
        expect(await pool.query("SELECT id FROM setup_users WHERE username IN ('daemon', 'frontdesk')")).toHaveLength(0);
    });

    test('an administrator cannot create such an account', async () => {
        const res = await call('post', '/users/no-login').send(person('mysql'));
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/system account/);
        const { insertAdminUser } = require('../install/create-admin-user');
        await expect(insertAdminUser(pool, { username: 'root', firstName: 'A', lastName: 'B', email: 'r@example.org', password: PW, role: 'administrator' }))
            .rejects.toThrow(/system account/);
        expect(await pool.query("SELECT id FROM setup_users WHERE username IN ('mysql', 'root')")).toHaveLength(0);
    });

    test('approval, activation and giving sign-in are refused; rejecting and other edits still work', async () => {
        const waiting = await addUser('sys', { status: 'inactive', pending: 1 });
        for (const [method, url, body] of [['post', 'approve'], ['post', 'activate'], ['put', 'status', { status: 'active' }]]) {
            const res = await call(method, `/users/${waiting}/${url}`).send(body);
            expect(res.status).toBe(400);
            expect(res.body.message).toMatch(/system account/);
        }
        expect((await call('put', `/users/${waiting}`).send({ status: 'active' })).status).toBe(400);
        expect(await row(waiting)).toMatchObject({ status: 'inactive', registration_pending: 1 });
        expect((await call('post', `/users/${waiting}/reject`)).status).toBe(200);

        const record = await addUser('bin', { type: 'no_login' });
        expect((await call('put', `/users/${record}`).send({ account_type: 'standard', password: PW })).status).toBe(400);
        expect(await row(record)).toMatchObject({ account_type: 'no_login' });

        // an account that already signs in keeps working, and its other details can still be saved
        const old = await addUser('nobody');
        expect((await call('put', `/users/${old}`).send({ first_name: 'Still', status: 'active', account_type: 'standard' })).status).toBe(200);
    });

    test('a registration that asked for a listed name cannot be approved or merged under it', async () => {
        const record = await addUser('frontdesk', { type: 'no_login' });
        const waiting = await addUser('~reg-test', { status: 'inactive', pending: 1 });
        await pool.query(`INSERT INTO setup_registration_claims (user_id, target_user_id, requested_username, requested_email)
                          VALUES (?, ?, 'frontdesk', 'asked@example.org')`, [waiting, record]);
        expect((await call('post', `/users/${waiting}/approve`)).body.message).toMatch(/blocked by the facility/);
        const preview = await call('post', `/users/${waiting}/merge-preview`).send({ target_id: record });
        expect(preview.status).toBe(200);
        expect(preview.body.plan.blockers.join(' ')).toMatch(/frontdesk: This name is blocked/);
    });
});
