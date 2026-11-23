// GET /directory (share-target picker for any logged-in user): real SQL against the shipped schema.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_dir_${process.pid}`;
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
if (!enabled) console.warn('directory.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET');

d('GET /directory (real SQL)', () => {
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
        const roleId = (await pool.query("SELECT id FROM setup_roles WHERE role = 'facility_user'"))[0].id;
        const mk = async (u, first, last, over = {}) => {
            const o = { status: 'active', account_type: 'standard', pending: 0, ...over };
            ids[u] = (await pool.query(
                'INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [u, 'secret-hash', first, last, `${u}@example.org`, o.status, o.account_type, o.pending])).insertId;
            await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [ids[u], roleId]);
        };
        await mk('ann', 'Ann', 'Adams');
        await mk('bob', 'Bob', 'Brown');
        await mk('inactive', 'Ina', 'Ctive', { status: 'inactive' });
        await mk('contact', 'Con', 'Tact', { account_type: 'no_login' });
        await mk('pending', 'Pen', 'Ding', { pending: 1 });
        await mk('pct', 'P%t', 'Odd');
        await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Smith lab'), ('Jones lab')");
        await pool.query("INSERT INTO setup_groups (group_name, archived_at) VALUES ('Old lab', NOW())");
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });

    test('needs a login', async () => {
        expect((await request(app).get(`${API}/directory`)).statusCode).toBe(401);
    });
    test('a plain user gets active standard users and non-archived groups, with no email or hash', async () => {
        const res = await request(app).get(`${API}/directory`).set(as('ann'));
        expect(res.statusCode).toBe(200);
        const names = res.body.users.map((u) => u.username);
        expect(names).toEqual(expect.arrayContaining(['ann', 'bob']));
        expect(names).not.toEqual(expect.arrayContaining(['inactive']));
        expect(names).not.toContain('contact');
        expect(names).not.toContain('pending');
        expect(res.body.groups.map((g) => g.label).sort()).toEqual(['Jones lab', 'Smith lab']);
        expect(JSON.stringify(res.body)).not.toMatch(/example\.org|secret-hash|email|password/i);
        expect(res.body.users[0]).toEqual({ id: expect.any(Number), username: expect.any(String), label: expect.any(String) });
    });
    test('search matches name, username and group name', async () => {
        const byName = await request(app).get(`${API}/directory`).query({ search: 'brown' }).set(as('ann'));
        expect(byName.body.users.map((u) => u.username)).toEqual(['bob']);
        expect(byName.body.groups).toEqual([]);
        const full = await request(app).get(`${API}/directory`).query({ search: 'Ann Adams' }).set(as('ann'));
        expect(full.body.users.map((u) => u.username)).toEqual(['ann']);
        const grp = await request(app).get(`${API}/directory`).query({ search: 'smith' }).set(as('ann'));
        expect(grp.body.groups.map((g) => g.label)).toEqual(['Smith lab']);
    });
    test('% and _ in the search are literal, not wildcards', async () => {
        const res = await request(app).get(`${API}/directory`).query({ search: '%' }).set(as('ann'));
        expect(res.body.users.map((u) => u.username)).toEqual(['pct']);
        const us = await request(app).get(`${API}/directory`).query({ search: '_' }).set(as('ann'));
        expect(us.body.users).toEqual([]);
    });
    test('limit is capped', async () => {
        const res = await request(app).get(`${API}/directory`).query({ limit: 1 }).set(as('ann'));
        expect(res.body.users).toHaveLength(1);
        expect(res.body.groups).toHaveLength(1);
    });
});
