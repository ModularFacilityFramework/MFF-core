// Group PIs (setup_group_pis): the service and the /groups routes against REAL SQL. Needs a MariaDB it may create a
// throw-away database on: set MFF_TEST_DB_SOCKET (unix socket) or MFF_TEST_DB_HOST+MFF_TEST_DB_USER[+MFF_TEST_DB_PASSWORD].
// Skips with a warning otherwise (like install.test.js) - it never touches DB_* / the app's own database.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_pis_${process.pid}`;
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

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('groupPis.test.js skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER) to run the real-SQL tests');

d('group PIs (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, pis;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        const mk = async (u, first, last, extra = {}) => {
            const r = await pool.query(
                "INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type) VALUES (?, 'x', ?, ?, ?, 'active', ?)",
                [u, first, last, `${u}@example.org`, extra.account_type || 'standard']);
            ids[u] = r.insertId;
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
            if (extra.role) await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, extra.role]);
        };
        await mk('adm', 'Ada', 'Admin', { role: 'administrator' });
        await mk('fu', 'Fay', 'User', { role: 'facility_user' });
        await mk('pi1', 'Pia', 'One');
        await mk('pi2', 'Paul', 'Two', { account_type: 'no_login' });
        await mk('pi3', 'Pat', 'Three');
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        request = require('supertest');
        pis = require('../src/core/services/groupPisService');
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });
    beforeEach(async () => { await pool.query('DELETE FROM setup_group_pis; DELETE FROM setup_groups'); require('../src/core/services/cache').del('groups:all'); });

    const create = (body) => request(app).post(`${API}/groups`).set(as('adm')).send(body);

    test('a group takes several PIs (login or no-login users), exactly one primary; list shows them primary first', async () => {
        const r = await create({ group_name: 'Alpha', pis: [{ user_id: ids.pi1 }, { user_id: ids.pi2, is_primary: true }, { user_id: ids.pi3 }] });
        expect(r.statusCode).toBe(201);
        const list = (await request(app).get(`${API}/groups`).set(as('fu'))).body;
        const g = list.find((x) => x.group_name === 'Alpha');
        expect(g.pis.map((p) => [p.username, p.is_primary])).toEqual([['pi2', true], ['pi3', false], ['pi1', false]]);
        expect(g.pi_name).toBe('Paul Two');
        // e-mail addresses are for those who manage groups only
        expect(g.pi_email ?? null).toBeNull();
        const managed = (await request(app).get(`${API}/groups`).set(as('adm'))).body.find((x) => x.group_name === 'Alpha');
        expect(managed.pi_email).toBe('pi2@example.org');
    });

    test('with no primary flagged the first PI is primary; two flagged is rejected and nothing is created', async () => {
        expect((await create({ group_name: 'Beta', pis: [{ user_id: ids.pi1 }, { user_id: ids.pi3 }] })).statusCode).toBe(201);
        let g = (await request(app).get(`${API}/groups`).set(as('adm'))).body.find((x) => x.group_name === 'Beta');
        expect(g.pis.find((p) => p.is_primary).username).toBe('pi1');
        const bad = await create({ group_name: 'Gamma', pis: [{ user_id: ids.pi1, is_primary: true }, { user_id: ids.pi3, is_primary: true }] });
        expect(bad.statusCode).toBe(400);
        g = (await request(app).get(`${API}/groups`).set(as('adm'))).body.find((x) => x.group_name === 'Gamma');
        expect(g).toBeUndefined();
    });

    test('rejects the same user twice, an unknown user and a malformed list; the group keeps its PIs', async () => {
        const id = (await create({ group_name: 'Delta', pis: [{ user_id: ids.pi1 }] })).body.id;
        const put = (pisBody) => request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Delta', pis: pisBody });
        expect((await put([{ user_id: ids.pi1 }, { user_id: ids.pi1 }])).statusCode).toBe(400);
        expect((await put([{ user_id: 999999 }])).statusCode).toBe(400);
        expect((await put([{ user_id: 'x' }])).statusCode).toBe(400);
        expect((await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Delta', pis: 'nope' })).statusCode).toBe(400);
        expect((await pis.getGroupPis(pool, id)).map((p) => p.username)).toEqual(['pi1']);
    });

    test('editing replaces the PIs; [] clears them; omitting pis leaves them alone', async () => {
        const id = (await create({ group_name: 'Eps', pis: [{ user_id: ids.pi1 }] })).body.id;
        await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Eps2', pis: [{ user_id: ids.pi3, is_primary: true }, { user_id: ids.pi1 }] });
        expect((await pis.getGroupPis(pool, id)).map((p) => [p.username, p.is_primary])).toEqual([['pi3', true], ['pi1', false]]);
        await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Eps3' });
        expect((await pis.getGroupPis(pool, id)).length).toBe(2);
        await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Eps3', pis: [] });
        expect(await pis.getGroupPis(pool, id)).toEqual([]);
    });

    test('a group needs only a name; free-text PI still works while no PI is linked, and is ignored once PIs are linked', async () => {
        expect((await create({ group_name: '' })).statusCode).toBe(400);
        const id = (await create({ group_name: 'Zeta', pi_name: 'Old Text', pi_email: 'old@x.org' })).body.id;
        let g = (await request(app).get(`${API}/groups`).set(as('adm'))).body.find((x) => x.id === id);
        expect([g.pi_name, g.pi_email, g.pis]).toEqual(['Old Text', 'old@x.org', []]);
        await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Zeta', pis: [{ user_id: ids.pi1 }] });
        await request(app).put(`${API}/groups/${id}`).set(as('adm')).send({ group_name: 'Zeta', pi_name: 'Ignored', pi_email: 'ignored@x.org' });
        g = (await request(app).get(`${API}/groups`).set(as('adm'))).body.find((x) => x.id === id);
        expect([g.pi_name, g.pi_email]).toEqual(['Pia One', 'pi1@example.org']);
    });

    test('only administrators/managers/staff manage groups and see PI candidates', async () => {
        expect((await request(app).post(`${API}/groups`).set(as('fu')).send({ group_name: 'Nope' })).statusCode).toBe(403);
        expect((await request(app).get(`${API}/groups/pi-candidates`).set(as('fu'))).statusCode).toBe(403);
        const c = await request(app).get(`${API}/groups/pi-candidates`).set(as('adm'));
        expect(c.statusCode).toBe(200);
        expect(c.body.find((u) => u.username === 'pi2').account_type).toBe('no_login');
    });

    test('deleting the primary PI user promotes another PI and refreshes the derived name/email', async () => {
        await pool.query("INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status) VALUES ('tmp','x','Tom','Temp','tmp@example.org','active')");
        const tmp = (await pool.query("SELECT id FROM setup_users WHERE username = 'tmp'"))[0].id;
        await pool.query("INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = 'facility_user'", [tmp]);
        const id = (await create({ group_name: 'Eta', pis: [{ user_id: tmp, is_primary: true }, { user_id: ids.pi3 }] })).body.id;
        const del = await request(app).delete(`${API}/users/${tmp}`).set(as('adm'));
        expect(del.statusCode).toBe(200);
        expect((await pis.getGroupPis(pool, id)).map((p) => [p.username, p.is_primary])).toEqual([['pi3', true]]);
        expect((await pool.query('SELECT pi_name, pi_email FROM setup_groups WHERE id = ?', [id]))[0]).toEqual({ pi_name: 'Pat Three', pi_email: 'pi3@example.org' });
    });

    test('coreApi shape: getGroupPis(groupId) / listGroupPis() return users by id, primary first', async () => {
        const id = (await create({ group_name: 'Theta', pis: [{ user_id: ids.pi1 }, { user_id: ids.pi3, is_primary: true }] })).body.id;
        const one = await pis.getGroupPis(pool, id);
        expect(one.map((p) => [p.user_id, p.is_primary])).toEqual([[ids.pi3, true], [ids.pi1, false]]);
        const all = await pis.listGroupPis(pool);
        expect(all[id].map((p) => p.user_id)).toEqual([ids.pi3, ids.pi1]);
    });

    test('a group whose PIs are not job-position PI (no position, SRA ...) can always be saved, edited and have those PIs removed or replaced', async () => {
        // pi1/pi2/pi3 have no job position; give one an SRA position. None is a "PI" by job position.
        await pool.query("UPDATE setup_users SET job_position_id = (SELECT id FROM setup_job_positions WHERE name = 'SRA') WHERE username = 'pi3'");
        const g1 = (await create({ group_name: 'NonPi1', pis: [{ user_id: ids.pi1, is_primary: true }, { user_id: ids.pi3 }] })).body.id;
        const g2 = (await create({ group_name: 'NonPi2', pis: [{ user_id: ids.pi1, is_primary: true }] })).body.id;   // pi1 is primary PI of two groups
        const put = (id, body) => request(app).put(`${API}/groups/${id}`).set(as('adm')).send(body);
        // saving with the already-linked non-PI PIs unchanged (the edit form sends them back as they are)
        let r = await put(g1, { group_name: 'NonPi1', pis: [{ user_id: ids.pi1, is_primary: true }, { user_id: ids.pi3, is_primary: false }] });
        expect(r.statusCode).toBe(200);
        // rename only, PIs omitted
        expect((await put(g1, { group_name: 'NonPi1 renamed' })).statusCode).toBe(200);
        // change the primary among the existing non-PI PIs
        expect((await put(g1, { group_name: 'NonPi1 renamed', pis: [{ user_id: ids.pi1 }, { user_id: ids.pi3, is_primary: true }] })).statusCode).toBe(200);
        expect((await pis.getGroupPis(pool, g1)).map((p) => [p.username, p.is_primary])).toEqual([['pi3', true], ['pi1', false]]);
        // remove one, then add another user as a new pick (the backend accepts any user; the picker offers only PIs)
        expect((await put(g1, { group_name: 'NonPi1 renamed', pis: [{ user_id: ids.pi3, is_primary: true }, { user_id: ids.pi2 }] })).statusCode).toBe(200);
        expect((await pis.getGroupPis(pool, g1)).map((p) => p.username).sort()).toEqual(['pi2', 'pi3']);
        // clear them all
        expect((await put(g2, { group_name: 'NonPi2', pis: [] })).statusCode).toBe(200);
        expect(await pis.getGroupPis(pool, g2)).toEqual([]);
    });

    test('POST and PUT answer with the PIs actually stored, so a lost PI is never a silent success', async () => {
        const c = await create({ group_name: 'Echo', pis: [{ user_id: ids.pi1 }, { user_id: ids.pi3, is_primary: true }] });
        expect(c.statusCode).toBe(201);
        expect(c.body.pis.map((p) => [p.username, p.is_primary])).toEqual([['pi3', true], ['pi1', false]]);
        expect((await pis.getGroupPis(pool, c.body.id)).length).toBe(2);
        const put = (id, body) => request(app).put(`${API}/groups/${id}`).set(as('adm')).send(body);
        const u = await put(c.body.id, { group_name: 'Echo', pis: [{ user_id: ids.pi2, is_primary: true }] });
        expect(u.statusCode).toBe(200);
        expect(u.body.pis.map((p) => p.username)).toEqual(['pi2']);
        // PIs omitted: the answer still reports what the group has
        expect((await put(c.body.id, { group_name: 'Echo' })).body.pis.map((p) => p.username)).toEqual(['pi2']);
        // a group created with no PI answers with an empty list
        expect((await create({ group_name: 'Foxtrot' })).body.pis).toEqual([]);
    });

    test('startup repair: links a group whose free-text PI email matches a user, once; promotes a primary-less group', async () => {
        await pool.query("INSERT INTO setup_groups (group_name, pi_name, pi_email) VALUES ('Legacy', 'x', 'PI1@example.org'), ('Unmatched', 'y', 'nobody@example.org')");
        const r = await pis.ensureGroupPisSchema(pool);
        expect(r.backfilled).toBe(1);
        const legacy = (await pool.query("SELECT id FROM setup_groups WHERE group_name = 'Legacy'"))[0].id;
        expect((await pis.getGroupPis(pool, legacy)).map((p) => [p.username, p.is_primary])).toEqual([['pi1', true]]);
        expect((await pis.ensureGroupPisSchema(pool)).backfilled).toBe(0);
        await pool.query('UPDATE setup_group_pis SET is_primary = 0 WHERE group_id = ?', [legacy]);
        expect((await pis.ensureGroupPisSchema(pool)).repaired).toBe(1);
        expect((await pis.getGroupPis(pool, legacy))[0].is_primary).toBe(true);
    });
});
