// The Linux account check shown to whoever approves a registration. The route tests go through the real app and need
// scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET); they skip otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { lookupLinuxAccount } = require('../src/core/services/linuxAccountService');

const answering = (stdout, code = 0) => async () => ({ code, stdout });

describe('looking up a Linux account', () => {
    test('an account with a full name: the first part of the GECOS field', async () => {
        expect(await lookupLinuxAccount('jdoe', answering('jdoe:x:1001:1001:Jane Doe,Room 1,,:/home/jdoe:/bin/bash\n')))
            .toEqual({ status: 'found', account: 'jdoe', full_name: 'Jane Doe', system: false });
    });

    test('an account with an empty GECOS field has no full name', async () => {
        expect(await lookupLinuxAccount('svc', answering('svc:x:1002:1002::/home/svc:/bin/sh\n')))
            .toEqual({ status: 'found', account: 'svc', full_name: '', system: false });
    });

    test('"not found" is no account; any other failure is not reported as one', async () => {
        expect(await lookupLinuxAccount('jdoe', answering('', 2))).toEqual({ status: 'none' });
        expect(await lookupLinuxAccount('jdoe', answering('', 1))).toEqual({ status: 'unknown' });
        expect(await lookupLinuxAccount('jdoe', answering('', null))).toEqual({ status: 'unknown' });
        expect(await lookupLinuxAccount('jdoe', async () => { throw new Error('no getent'); })).toEqual({ status: 'unknown' });
    });

    test('a number is not read as a user id, and the directory\'s own spelling is returned', async () => {
        expect(await lookupLinuxAccount('0', answering('root:x:0:0:root:/root:/bin/bash\n'))).toEqual({ status: 'none' });
        expect(await lookupLinuxAccount('JDoe', answering('jdoe:x:2001:1:Jane Doe:/h:/s\n')))
            .toEqual({ status: 'found', account: 'jdoe', full_name: 'Jane Doe', system: false });
    });

    test('a system or service account: a uid below 1000, or a shell that refuses to sign in', async () => {
        const system = async (line) => (await lookupLinuxAccount(line.split(':')[0], answering(line))).system;
        expect(await system('web:x:33:33::/var/www:/bin/bash\n')).toBe(true);
        expect(await system('svc:x:34000:1::/h:/usr/sbin/nologin\n')).toBe(true);
        expect(await system('svc:x:34000:1::/h:/bin/false\n')).toBe(true);
        expect(await system('jdoe:x:1000:1::/h:\n')).toBe(false);
        expect(await system('jdoe:x:65000:1::/h:/bin/zsh\n')).toBe(false);
    });

    test('a name no account can have is never asked for', async () => {
        const run = jest.fn();
        for (const name of ['', 'a:b', 'a/b', 'a b', 'a\nroot', null]) expect(await lookupLinuxAccount(name, run)).toEqual({ status: 'none' });
        expect(run).not.toHaveBeenCalled();
    });

    test('against this machine: root exists, a made-up name does not, and an option-like name is only a name', async () => {
        expect(await lookupLinuxAccount('root')).toMatchObject({ status: 'found', account: 'root' });
        expect(await lookupLinuxAccount('mff-no-such-account-x')).toEqual({ status: 'none' });
        expect(await lookupLinuxAccount('--help')).toEqual({ status: 'none' });
    });
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_linuxacc_${process.pid}`;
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
if (!SOCKET) console.warn('linuxAccounts.test.js route tests skipped: run them with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('GET /users/linux-accounts (real app)', () => {
    let admin, pool, app, request, jwt;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const get = (name, query) => request(app).get(`${API}/users/linux-accounts${query}`)
        .set({ Authorization: `Bearer ${jwt.signAccessToken({ sub: ids[name], username: name })}` });

    async function addUser(username, role) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled)
             VALUES (?, 'x', 'Test', 'Person', ?, 'active', 'standard', 0, 1)`, [username, `${username.replace(/\W/g, '')}@example.org`]);
        ids[username] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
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
        await addUser('boss', 'administrator');
        await addUser('manager', 'facility_manager');
        await addUser('root', 'facility_user');
        await addUser('mff-no-such-account-x', 'facility_user');
        await addUser('~reg-placeholder', 'facility_user');
        await pool.query(`INSERT INTO setup_registration_claims (user_id, target_user_id, requested_username, requested_email)
                          VALUES (?, NULL, 'daemon', 'asked@example.org')`, [ids['~reg-placeholder']]);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });

    test('an administrator gets an answer per person, under the user name they asked for', async () => {
        const res = await get('boss', `?ids=${ids.root},${ids['mff-no-such-account-x']},${ids['~reg-placeholder']},999999`);
        expect(res.status).toBe(200);
        expect(res.body.accounts[ids.root]).toMatchObject({ username: 'root', status: 'found', account: 'root', refused: 'system' });
        expect(res.body.accounts[ids['mff-no-such-account-x']]).toEqual({ username: 'mff-no-such-account-x', status: 'none' });
        expect(res.body.accounts[ids['~reg-placeholder']]).toMatchObject({ username: 'daemon', status: 'found' });
        expect(Object.keys(res.body.accounts)).toHaveLength(3);
    });

    test('only those who approve registrations may ask, and only about MFF users', async () => {
        for (const name of ['manager', 'root']) expect((await get(name, `?ids=${ids.root}`)).status).toBe(403);
        expect((await request(app).get(`${API}/users/linux-accounts?ids=${ids.root}`)).status).toBe(401);
        expect((await get('boss', '?ids=root')).body).toEqual({ accounts: {} });
        expect((await get('boss', '')).body).toEqual({ accounts: {} });
    });
});
