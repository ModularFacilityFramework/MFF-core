// Renaming an account (PUT /users/:id with another username): who may, what is refused and why, what follows it, and
// that nothing is renamed by halves. Real SQL and the real routes; run with scripts/isolated-db.sh, skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_rename_${process.pid}`;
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
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));
// The server's own accounts, made up: one a person signs in with, one no person does.
jest.mock('../src/core/services/linuxAccountService', () => ({
    lookupLinuxAccount: async (name) => (name === 'ab123' ? { status: 'found', account: name, full_name: 'Ann Bell', system: false }
        : name === 'builder' ? { status: 'found', account: name, full_name: '', system: true } : { status: 'none' })
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('usernameChange.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('renaming an account (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, changes;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Passw0rdOK';
    const as = (id, username) => ({ Authorization: `Bearer ${signAccessToken({ sub: id, username })}` });
    const byId = async (id) => (await pool.query('SELECT * FROM setup_users WHERE id = ?', [id]))[0];
    const logged = () => pool.query('SELECT user_id, old_username, new_username, changed_by_username FROM core_username_changes ORDER BY id');
    const put = (name, body, who = 'adm') => request(app).put(`${API}/users/${ids[name]}`).set(as(ids[who], who)).send(body);
    const login = (username) => request(app).post(`${API}/auth/login`).send({ username, password: PW });

    async function addUser(username, role = 'facility_user', extra = {}) {
        const columns = { username, password_hash: await bcrypt.hash(PW, 4), first_name: username, last_name: 'T',
            email: `${username}@example.org`, status: 'active', account_type: 'standard', registration_pending: 0, totp_enabled: 1, ...extra };
        const r = await pool.query(`INSERT INTO setup_users (${Object.keys(columns).join(', ')}) VALUES (${Object.keys(columns).map(() => '?').join(', ')})`, Object.values(columns));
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
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        changes = require('../src/core/services/usernameChange');
        app = require('../src/core/index');
        request = require('supertest');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        for (const t of ['core_username_changes', 'setup_registration_claims', 'setup_blocked_usernames', 'setup_users']) await pool.query(`DELETE FROM ${t}`);
        require('../src/core/services/cache').del('users:all:default');
        for (const m of ['follower', 'other']) changes.unregisterModule(m);
        await addUser('adm', 'administrator');
        await addUser('dev', 'developer');
        await addUser('PatLee');
        await addUser('bob');
    });

    test('an administrator renames: stored, recorded, signs in with the new name, and an open session follows', async () => {
        const token = as(ids.PatLee, 'PatLee');
        const r = await put('PatLee', { username: ' ab123 ', first_name: 'Ann' });
        expect(r.status).toBe(200);
        expect(r.body.renamed).toEqual({ from: 'PatLee', to: 'ab123' });
        expect(r.body.message).toContain('This server has an account of that name (Ann Bell)');
        expect(await byId(ids.PatLee)).toMatchObject({ username: 'ab123', first_name: 'Ann' });
        expect(await logged()).toEqual([{ user_id: ids.PatLee, old_username: 'PatLee', new_username: 'ab123', changed_by_username: 'adm' }]);
        expect((await login('PatLee')).status).toBe(401);
        expect((await login('ab123')).body).toMatchObject({ mfa_required: true });
        // the token made before the rename answers with the name as it is now
        const me = await request(app).get(`${API}/auth/me`).set(token);
        expect(JSON.stringify(me.body)).toContain('ab123');
        expect(JSON.stringify(me.body)).not.toContain('"PatLee"');
    });

    test('the same name sent back is not a rename, and only its capitals may change', async () => {
        ids.old = await addUser('legacy name!');   // from before the rule: other changes still save
        expect((await put('old', { username: 'legacy name!', first_name: 'Kept' })).status).toBe(200);
        expect(await logged()).toEqual([]);
        expect((await put('PatLee', { username: 'patlee' })).status).toBe(200);
        expect((await byId(ids.PatLee)).username).toBe('patlee');
    });

    test('refused with the reason, and nothing else in the save is written', async () => {
        await pool.query("INSERT INTO setup_blocked_usernames (username) VALUES ('blockedname')");
        for (const [username, status, reason] of [
            ['BOB', 409, /already has this user name/], ['two words', 400, /letters, digits/], ['-ab', 400, /letters, digits/],
            ['12345', 400, /letters, digits/], ['a@b', 400, /letters, digits/], ['x'.repeat(51), 400, /letters, digits/], ['', 400, /letters, digits/],
            ['root', 400, /system account/], ['builder', 400, /system account/], ['blockedname', 400, /blocked/]
        ]) {
            const r = await put('PatLee', { username, first_name: 'Changed' });
            expect([username, r.status]).toEqual([username, status]);
            expect(r.body.message).toMatch(reason);
        }
        expect(await byId(ids.PatLee)).toMatchObject({ username: 'PatLee', first_name: 'PatLee' });
        expect(await logged()).toEqual([]);
    });

    test('only administrators and developers; a developer account only by a developer', async () => {
        expect((await put('PatLee', { username: 'ab123' }, 'bob')).status).toBe(403);
        expect((await put('dev', { username: 'ab123' })).status).toBe(403);
        expect((await put('PatLee', { username: 'ab123' }, 'dev')).status).toBe(200);
    });

    test('a duplicate e-mail address is said, not just "failed"', async () => {
        const r = await put('PatLee', { email: 'bob@example.org' });
        expect(r.status).toBe(409);
        expect(r.body.message).toMatch(/e-mail address/);
    });

    test('a module is asked first, follows, and one that cannot refuses the whole save', async () => {
        const seen = [];
        changes.register('follower', (e) => { seen.push([e.from, e.to, e.dryRun]); });
        expect((await put('PatLee', { username: 'ab123' })).status).toBe(200);
        expect(seen).toEqual([['PatLee', 'ab123', true], ['PatLee', 'ab123', false]]);

        changes.register('other', ({ dryRun }) => (dryRun ? { refuse: 'It has running work under the old name.' } : undefined));
        const r = await put('bob', { username: 'robert', first_name: 'Robert' });
        expect(r.status).toBe(409);
        expect(r.body.message).toBe("The user name was not changed: the 'other' module cannot follow it. It has running work under the old name.");
        expect(await byId(ids.bob)).toMatchObject({ username: 'bob', first_name: 'bob' });
    });

    test('a module that fails while following: the old name is put back, here and in the modules already told', async () => {
        const seen = [];
        changes.register('follower', (e) => { if (!e.dryRun) seen.push([e.from, e.to]); });
        changes.register('other', ({ dryRun }) => { if (!dryRun) throw new Error('disk full'); });
        const r = await put('bob', { username: 'robert', first_name: 'Robert' });
        expect(r.status).toBe(409);
        expect(r.body.message).toContain("the 'other' module could not follow it (disk full)");
        expect(r.body.message).toContain('Your other changes were saved.');
        expect(await byId(ids.bob)).toMatchObject({ username: 'bob', first_name: 'Robert' });
        expect(seen).toEqual([['bob', 'robert'], ['robert', 'bob']]);
        expect((await logged()).map((x) => `${x.old_username}>${x.new_username}`)).toEqual(['bob>robert', 'robert>bob']);
    });
});
