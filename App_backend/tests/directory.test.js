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
const emailService = require('../src/core/services/emailService');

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
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [ids[u]]);   // two-factor set up, as a signed-in person has
        };
        await mk('ann', 'Ann', 'Adams');
        await mk('bob', 'Bob', 'Brown');
        await mk('inactive', 'Ina', 'Ctive', { status: 'inactive' });
        await mk('contact', 'Con', 'Tact', { account_type: 'no_login' });
        await mk('pending', 'Pen', 'Ding', { pending: 1 });
        await mk('pct', 'P%t', 'Odd');
        await mk('nolog', 'Nora', 'Nologin', { account_type: 'no_login' });
        await mk('nolog_off', 'Nick', 'Disabled', { account_type: 'no_login', status: 'inactive' });
        await mk('paola', 'Paola', 'Rossi', { account_type: 'no_login' });
        await mk('noaddr', 'Nadia', 'Noaddress', { account_type: 'no_login' });
        await pool.query("UPDATE setup_users SET email = '' WHERE username = 'noaddr'");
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
        expect(res.body.users[0]).toEqual({ id: expect.any(Number), username: expect.any(String), first_name: expect.any(String), last_name: expect.any(String), account_type: 'standard', inactive: false, label: expect.any(String) });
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
    test('a limit is honoured only when the caller asks for one', async () => {
        const res = await request(app).get(`${API}/directory`).query({ limit: 1 }).set(as('ann'));
        expect(res.body.users).toHaveLength(1);
        expect(res.body.groups).toHaveLength(1);
    });
    test('NO row cap: with 400 users and 150 groups every one is returned, A to Z, and a search finds a user whatever the letter', async () => {
        const roleId = (await pool.query("SELECT id FROM setup_roles WHERE role = 'facility_user'"))[0].id;
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        try {
            for (let i = 0; i < 400; i++) {
                const first = `${letters[i % 26]}first${String(i).padStart(3, '0')}`;
                const last = `${letters[(i * 7) % 26]}last`;
                const nl = i % 10 === 0;
                const r = await pool.query(
                    'INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
                    [`bulk_${i}`, 'x', first, last, `bulk_${i}@example.org`, 'active', nl ? 'no_login' : 'standard']);
                await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [r.insertId, roleId]);
            }
            await pool.query('INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending) VALUES (?, ?, ?, ?, ?, ?, ?, 0)', ['zed', 'x', 'Zed', 'Zimmerman', 'zed@example.org', 'active', 'standard']);
            for (let g = 0; g < 150; g++) await pool.query('INSERT INTO setup_groups (group_name) VALUES (?)', [`Bulk group ${String(g).padStart(3, '0')}`]);

            const all = await request(app).get(`${API}/directory`).query({ type: 'users', includeNoLogin: 1 }).set(as('ann'));
            const bulk = all.body.users.filter((u) => u.username.startsWith('bulk_'));
            expect(bulk).toHaveLength(400);                                   // login AND no-login, none left out
            expect(all.body.users.length).toBeGreaterThan(400);
            expect(all.body.users.map((u) => u.first_name[0]).filter((c) => c >= 'W').length).toBeGreaterThan(0);   // names after M are there
            expect(all.body.users.some((u) => u.username === 'zed')).toBe(true);
            const sorted = [...all.body.users].sort((a, b) => a.first_name.localeCompare(b.first_name));
            expect(all.body.users[0].first_name).toBe(sorted[0].first_name);
            expect(all.body.users[all.body.users.length - 1].first_name).toBe(sorted[sorted.length - 1].first_name);

            const standardOnly = await request(app).get(`${API}/directory`).query({ type: 'users' }).set(as('ann'));
            expect(standardOnly.body.users.filter((u) => u.username.startsWith('bulk_'))).toHaveLength(360);

            const found = await request(app).get(`${API}/directory`).query({ type: 'users', search: 'Zimmerman' }).set(as('ann'));
            expect(found.body.users.map((u) => u.username)).toEqual(['zed']);

            const both = await request(app).get(`${API}/directory`).set(as('ann'));
            expect(both.body.groups.filter((g) => g.label.startsWith('Bulk group'))).toHaveLength(150);
            const groups = await request(app).get(`${API}/directory/groups`).set(as('ann'));
            expect(groups.body.groups.filter((g) => g.label.startsWith('Bulk group'))).toHaveLength(150);
        } finally {
            await pool.query("DELETE ur FROM setup_user_roles ur JOIN setup_users u ON u.id = ur.user_id WHERE u.username LIKE 'bulk\\_%' OR u.username = 'zed'");
            await pool.query("DELETE FROM setup_users WHERE username LIKE 'bulk\\_%' OR username = 'zed'");
            await pool.query("DELETE FROM setup_groups WHERE group_name LIKE 'Bulk group %'");
        }
    });

    test('no-login contacts only with includeNoLogin=1, and only the active ones', async () => {
        const without = await request(app).get(`${API}/directory`).query({ type: 'users' }).set(as('ann'));
        expect(without.body.users.map((u) => u.username)).not.toContain('nolog');
        const withNl = await request(app).get(`${API}/directory`).query({ type: 'users', includeNoLogin: 1 }).set(as('ann'));
        const names = withNl.body.users.map((u) => u.username);
        expect(names).toEqual(expect.arrayContaining(['ann', 'bob', 'nolog']));
        expect(names).not.toContain('nolog_off');     // disabled by an admin
        expect(names).not.toContain('pending');       // self-registration awaiting approval
        expect(names).not.toContain('contact_x');
        expect(withNl.body.users.find((u) => u.username === 'nolog').account_type).toBe('no_login');
        expect(withNl.body.groups).toBeUndefined();   // type=users leaves the groups out
    });
    test('forMail=1 (people to e-mail): every active account with an address is found, no-login included; nobody without an address', async () => {
        const find = async (search) => (await request(app).get(`${API}/directory`).query({ type: 'users', forMail: 1, search }).set(as('ann'))).body.users;
        const paola = await find('paol');                                  // by first name, no includeNoLogin needed
        expect(paola.map((u) => u.username)).toEqual(['paola']);
        expect(paola[0].account_type).toBe('no_login');
        expect((await find('Rossi')).map((u) => u.username)).toEqual(['paola']);          // by last name
        expect((await find('paola')).map((u) => u.username)).toEqual(['paola']);          // by username
        expect((await find('Paola Rossi')).map((u) => u.username)).toEqual(['paola']);    // by full name
        const all = (await find('')).map((u) => u.username);
        expect(all).toEqual(expect.arrayContaining(['ann', 'bob', 'nolog', 'contact', 'paola']));
        for (const never of ['noaddr', 'nolog_off', 'inactive', 'pending']) expect(all).not.toContain(never);   // no address / disabled / awaiting approval
        // without forMail a no-login contact is still not offered (access and grant pickers are unchanged)
        const plain = await request(app).get(`${API}/directory`).query({ type: 'users', search: 'paol' }).set(as('ann'));
        expect(plain.body.users).toEqual([]);
    });
    test('notify() e-mails a no-login account at its own address, like a sign-in account; a disabled one is skipped', async () => {
        const { createModuleNotifyService } = require('../src/core/services/moduleNotifyService');
        const runSql = async (sql, params) => pool.query(sql, params);
        const service = createModuleNotifyService({ run: runSql, sendEmail: emailService.sendEmail, logger: { error: jest.fn() } });
        emailService.sendEmail.mockClear();
        const done = await service.notify('cryoem', [ids.paola, ids.ann, ids.nolog_off], { title: 'Your job ended', message: 'Done.' });
        expect(done).toMatchObject({ ok: true, notified: 2, emailed: 2 });
        expect(emailService.sendEmail.mock.calls.map((c) => c[0].to).sort()).toEqual(['ann@example.org', 'paola@example.org']);
        // the shared (cc / extraTo) form takes her address too
        emailService.sendEmail.mockClear();
        const shared = await service.notify('cryoem', [ids.paola], { title: 'Ended', cc: [ids.bob] });
        expect(shared).toMatchObject({ ok: true, emailed: 2 });
        expect(emailService.sendEmail.mock.calls[0][0].to).toEqual(['paola@example.org']);
    });
    test('users come sorted by first name, then last name', async () => {
        const res = await request(app).get(`${API}/directory`).query({ type: 'users', includeNoLogin: 1 }).set(as('ann'));
        const firsts = res.body.users.map((u) => u.first_name);
        expect(firsts).toEqual([...firsts].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })));
    });
    test('ids=... looks users up whatever their status, marks disabled ones, never a pending registration', async () => {
        const res = await request(app).get(`${API}/directory`).query({ ids: `${ids.nolog_off},${ids.ann},${ids.pending},abc,-3` }).set(as('ann'));
        const by = Object.fromEntries(res.body.users.map((u) => [u.username, u]));
        expect(Object.keys(by).sort()).toEqual(['ann', 'nolog_off']);
        expect(by.nolog_off.inactive).toBe(true);
        expect(by.ann.inactive).toBe(false);
        expect(res.body.groups).toBeUndefined();
    });
    test('/directory/groups lists non-archived groups; /directory/job-positions lists core positions', async () => {
        const g = await request(app).get(`${API}/directory/groups`).set(as('ann'));
        expect(g.statusCode).toBe(200);
        expect(g.body.groups.map((x) => x.label)).toEqual(['Jones lab', 'Smith lab']);
        const j = await request(app).get(`${API}/directory/job-positions`).set(as('ann'));
        expect(j.statusCode).toBe(200);
        expect(j.body.jobPositions.map((p) => p.name)).toEqual(expect.arrayContaining(['PhD student', 'PI', 'Postdoc']));
        expect(j.body.jobPositions[0]).toEqual({ id: expect.any(Number), name: expect.any(String) });
        expect((await request(app).get(`${API}/directory/groups`)).statusCode).toBe(401);
    });
});
