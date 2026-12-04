// User lists handed to drop-downs and modules: sorted by first name, then last name, then username, and marked
// `is_pi` when the job position is "PI". Real SQL, opt-in like accounts.test.js (MFF_TEST_DB_SOCKET ...).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const { isPiPosition } = require('../src/core/services/jobPositionsService');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_ul_${process.pid}`;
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

test('isPiPosition: the position named PI, any case, nothing else', () => {
    expect(isPiPosition('PI')).toBe(true);
    expect(isPiPosition(' pi ')).toBe(true);
    for (const v of ['PhD student', 'Senior Postdoc', '', null, undefined, 'PIs']) expect(isPiPosition(v)).toBe(false);
});

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('userLists.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');

d('sorted user lists with is_pi (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, getAllUsers, adminId;
    const API = process.env.API_BASE_PATH || '/api';

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        ({ getAllUsers } = require('../src/core/services/usersService'));
        app = require('../src/core/index');
        request = require('supertest');
        const pos = async (n) => (await pool.query('SELECT id FROM setup_job_positions WHERE name = ?', [n]))[0].id;
        const mk = async (u, first, last, position, extra = {}) => {
            const r = await pool.query(
                "INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, job_position_id) VALUES (?, 'x', ?, ?, ?, 'active', ?, ?)",
                [u, first, last, `${u}@x.org`, extra.type || 'standard', position ? await pos(position) : null]);
            if (extra.role) await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, extra.role]);
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
            return r.insertId;
        };
        adminId = await mk('root', 'Zed', 'Admin', null, { role: 'administrator' });
        await mk('amy_b', 'amy', 'Brown', 'PI');
        await mk('amy_a', 'Amy', 'Adams', 'PI', { type: 'no_login' });
        await mk('bob', 'Bob', 'Student', 'PhD student');
        await mk('cy', 'Cy', 'Nopos', null);
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });

    test('coreApi.listUsers: sorted by first name, last name; carries job_position and is_pi; roles kept', async () => {
        const users = await getAllUsers(pool);
        expect(users.map((u) => u.username)).toEqual(['amy_a', 'amy_b', 'bob', 'cy', 'root']);
        expect(users.map((u) => u.is_pi)).toEqual([true, true, false, false, false]);
        expect(users.find((u) => u.username === 'bob').job_position).toBe('PhD student');
        expect(users.find((u) => u.username === 'cy').job_position).toBeNull();
        expect(users.find((u) => u.username === 'root').roles).toEqual(['administrator']);
    });

    test('GET /groups/pi-candidates: same order, is_pi, no-login PIs included, names present', async () => {
        const r = await request(app).get(`${API}/groups/pi-candidates`).set({ Authorization: `Bearer ${signAccessToken({ sub: adminId, username: 'root' })}` });
        expect(r.statusCode).toBe(200);
        expect(r.body.map((u) => u.username)).toEqual(['amy_a', 'amy_b', 'bob', 'cy', 'root']);
        expect(r.body.filter((u) => u.is_pi).map((u) => [u.username, u.account_type])).toEqual([['amy_a', 'no_login'], ['amy_b', 'standard']]);
        expect(r.body[0]).toMatchObject({ first_name: 'Amy', last_name: 'Adams', name: 'Amy Adams', job_position: 'PI' });
    });

    const admHeaders = () => ({ Authorization: `Bearer ${signAccessToken({ sub: adminId, username: 'root' })}` });

    test('GET /users default order is by name (first, last, username), not id; explicit sortBy still works', async () => {
        const r = await request(app).get(`${API}/users`).set(admHeaders());
        expect(r.body.users.map((u) => u.username)).toEqual(['amy_a', 'amy_b', 'bob', 'cy', 'root']);
        const byId = await request(app).get(`${API}/users?sortBy=id`).set(admHeaders());
        expect(byId.body.users.map((u) => u.username)).toEqual(['root', 'amy_b', 'amy_a', 'bob', 'cy']);
        const desc = await request(app).get(`${API}/users?sortBy=name&sortDir=desc&page=1&limit=10`).set(admHeaders());
        expect(desc.body.items.map((u) => u.username)).toEqual(['root', 'cy', 'bob', 'amy_b', 'amy_a']);
    });

    test('search results for users are sorted by name', async () => {
        const r = await request(app).get(`${API}/search?q=x.org`).set(admHeaders());
        expect(r.statusCode).toBe(200);
        expect(r.body.results.users.map((u) => u.username)).toEqual(['amy_a', 'amy_b', 'bob', 'cy', 'root']);
    });

    test('the users CSV export is sorted by name and starts with the name columns', async () => {
        const r = await request(app).get(`${API}/reports/users.csv`).set(admHeaders());
        expect(r.statusCode).toBe(200);
        const lines = r.text.trim().split('\n');
        expect(lines[0]).toMatch(/^first_name,last_name,username/);
        expect(lines.slice(1).map((l) => l.split(',')[2].replace(/"/g, ''))).toEqual(['amy_a', 'amy_b', 'bob', 'cy', 'root']);
    });

    test('a group\'s PIs: primary first, then by name', async () => {
        const gid = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Lab')")).insertId;
        const id = async (u) => (await pool.query('SELECT id FROM setup_users WHERE username = ?', [u]))[0].id;
        await pool.query('INSERT INTO setup_group_pis (group_id, user_id, is_primary) VALUES (?, ?, 0), (?, ?, 1), (?, ?, 0)',
            [gid, await id('bob'), gid, await id('root'), gid, await id('amy_a')]);
        const pis = require('../src/core/services/groupPisService');
        expect((await pis.getGroupPis(pool, gid)).map((p) => p.username)).toEqual(['root', 'amy_a', 'bob']);
        expect((await pis.listGroupPis(pool))[gid].map((p) => p.username)).toEqual(['root', 'amy_a', 'bob']);
    });
});
