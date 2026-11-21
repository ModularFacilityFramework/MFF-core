// Per-user page state (GET/PUT/DELETE /page-state): real SQL, same opt-in as accounts.test.js.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { checkKey, PageStateError } = require('../src/core/services/pageStateService');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_ps_${process.pid}`;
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

describe('page state key rules', () => {
    test('accepts module.page.what keys, rejects anything else', () => {
        for (const k of ['core.users.tab', 'finance.invoices.year', 'finance.grants.draft:42', 'a-b_c.d']) expect(checkKey(k)).toBe(k);
        for (const k of ['', 'has space', 'a/b', 'x'.repeat(121), 'quote"', null, 5]) expect(() => checkKey(k)).toThrow(PageStateError);
    });
});

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('pageState.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');

d('page state routes (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, svc;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (n) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[n], username: n })}` });
    const put = (key, value, who = 'ann') => request(app).put(`${API}/page-state/${encodeURIComponent(key)}`).set(as(who)).send({ value });
    const list = (who = 'ann', q = '') => request(app).get(`${API}/page-state${q}`).set(as(who));

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        svc = require('../src/core/services/pageStateService');
        app = require('../src/core/index');
        request = require('supertest');
        for (const u of ['ann', 'bob']) {
            ids[u] = (await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES (?, 'x', ?, 'T', ?, 'active')", [u, u, `${u}@example.org`])).insertId;
        }
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });
    beforeEach(async () => { await pool.query('DELETE FROM core_page_state'); });

    test('needs a login', async () => {
        expect((await request(app).get(`${API}/page-state`)).statusCode).toBe(401);
        expect((await request(app).put(`${API}/page-state/core.x`).send({ value: 1 })).statusCode).toBe(401);
    });

    test('saves any JSON value, returns it, replaces it, deletes it', async () => {
        expect((await list()).body.state).toEqual({});
        const vals = { 'core.t.str': 'users', 'core.t.num': 3, 'core.t.bool': false, 'core.t.null': null, 'core.t.obj': { a: [1, 2], b: { c: 'x' } }, 'core.t.arr': ['a', 'b'] };
        for (const [k, v] of Object.entries(vals)) expect((await put(k, v)).statusCode).toBe(200);
        expect((await list()).body.state).toEqual(vals);
        await put('core.t.str', 'groups');
        expect((await list()).body.state['core.t.str']).toBe('groups');
        expect((await request(app).delete(`${API}/page-state/core.t.str`).set(as('ann'))).statusCode).toBe(200);
        expect((await list()).body.state).not.toHaveProperty('core.t.str');
        expect((await list()).headers['cache-control']).toMatch(/no-store/);
    });

    test('is per user: nobody can read or change another user\'s state', async () => {
        await put('core.users.tab', 'groups', 'ann');
        await put('core.users.tab', 'users', 'bob');
        expect((await list('ann')).body.state['core.users.tab']).toBe('groups');
        expect((await list('bob')).body.state['core.users.tab']).toBe('users');
        await request(app).delete(`${API}/page-state/core.users.tab`).set(as('bob'));
        expect((await list('ann')).body.state['core.users.tab']).toBe('groups');
        expect(await pool.query('SELECT COUNT(*) AS n FROM core_page_state WHERE user_id = ?', [ids.ann])).toEqual([{ n: 1 }]);
    });

    test('prefix filter (e.g. one module)', async () => {
        await put('finance.a.x', 1); await put('finance.b.y', 2); await put('core.c.z', 3);
        expect(Object.keys((await list('ann', '?prefix=finance.')).body.state).sort()).toEqual(['finance.a.x', 'finance.b.y']);
        expect(Object.keys((await list('ann', '?prefix=')).body.state)).toHaveLength(3);
    });

    test('rejects a bad key (400), a missing value (400) and a value over 64 KB (413); nothing saved', async () => {
        expect((await request(app).put(`${API}/page-state/${encodeURIComponent('bad key')}`).set(as('ann')).send({ value: 1 })).statusCode).toBe(400);
        expect((await request(app).put(`${API}/page-state/core.x`).set(as('ann')).send({})).statusCode).toBe(400);
        expect((await put('core.big', 'x'.repeat(70 * 1024))).statusCode).toBe(413);
        expect((await list()).body.state).toEqual({});
        expect((await put('core.ok', 'x'.repeat(60 * 1024))).statusCode).toBe(200);
    });

    test('a user is limited to 1000 keys, existing keys can still be updated', async () => {
        const rows = Array.from({ length: svc.MAX_KEYS_PER_USER }, (_, i) => [ids.ann, `core.k${i}`, '1']);
        await pool.batch('INSERT INTO core_page_state (user_id, state_key, state_value) VALUES (?, ?, ?)', rows);
        expect((await put('core.one.more', 1)).statusCode).toBe(413);
        expect((await put('core.k5', 2)).statusCode).toBe(200);
    });

    test('state goes away with the user', async () => {
        const id = (await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES ('tmp', 'x', 'T', 'T', 'tmp@example.org', 'active')")).insertId;
        await pool.query('INSERT INTO core_page_state (user_id, state_key, state_value) VALUES (?, ?, ?)', [id, 'core.a', '1']);
        await pool.query('DELETE FROM setup_users WHERE id = ?', [id]);
        expect(await pool.query('SELECT COUNT(*) AS n FROM core_page_state WHERE user_id = ?', [id])).toEqual([{ n: 0 }]);
    });

    test('ensurePageStateSchema creates the table on a deployment that predates it and is idempotent', async () => {
        await pool.query('DROP TABLE core_page_state');
        await svc.ensurePageStateSchema(pool);
        await svc.ensurePageStateSchema(pool);
        expect((await put('core.back', 'ok')).statusCode).toBe(200);
        expect((await list()).body.state['core.back']).toBe('ok');
    });
});
