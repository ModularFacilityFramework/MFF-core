// Users & Groups -> Resources: the lists, the pages of one row, storage given to a person, group or role, and switching
// sign-in off and on. Real SQL and the real routes; run with scripts/isolated-db.sh, skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const mariadb = require('mariadb');

const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-resources-'));
process.env.WORKSPACE_BASE_DIR = STORE;

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_resources_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null, mail: [] };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn(async (message) => { mockState.mail.push(message); })
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('resources.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('Users & Groups -> Resources (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, workspace, moduleAccess, registry;
    const ids = {}, roles = {};
    let groupId;
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const get = (url, who = 'adm') => request(app).get(`${API}${url}`).set(as(who));
    const put = (url, body, who = 'adm') => request(app).put(`${API}${url}`).set(as(who)).send(body);
    const patch = (changes) => request(app).patch(`${API}/modules-management/grants`).set(as('adm')).send({ keepOthers: true, changes });
    const row = async (list, id) => (await get(`/resources?list=${list}`)).body.rows.find((r) => r.id === id);
    const hasStorage = async (name) => (await workspace.getUserWorkspacePath(pool, { id: ids[name] })).active;
    const account = async (name) => (await pool.query('SELECT account_type, password_hash, totp_enabled, totp_secret FROM setup_users WHERE id = ?', [ids[name]]))[0];

    async function addUser(name, role, group = null) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled, totp_secret, group_id)
             VALUES (?, 'x', ?, 'Person', ?, 'active', 'standard', 0, 1, 's', ?)`, [name, name, `${name}@example.org`, group]);
        ids[name] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [r.insertId, roles[role]]);
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        request = require('supertest');
        workspace = require('../src/core/services/workspaceService');
        moduleAccess = require('../src/core/services/moduleAccessService');
        registry = require('../src/core/services/moduleRegistry');
        for (const r of await pool.query('SELECT id, role FROM setup_roles')) roles[r.role] = r.id;
        groupId = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Blue lab')")).insertId;
        await addUser('adm', 'administrator');
        await addUser('mgr', 'facility_manager');
        await addUser('fu', 'facility_user', groupId);
        await addUser('other', 'facility_user');
        registry.registerModule({ id: 'benches', label: 'Benches', version: '1.0.0', mountPath: '/benches', accessLevels: true,
            declaredPages: [{ key: 'view', label: 'View' }, { key: 'setup', label: 'Setup', admin: true }] });
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        fs.rmSync(STORE, { recursive: true, force: true });
    });
    beforeEach(async () => {
        mockState.mail.length = 0;
        for (const t of ['setup_module_access', 'setup_module_access_roles', 'setup_module_page_access', 'setup_module_page_access_roles',
            'setup_module_page_default', 'setup_storage_grants', 'core_grant_changes', 'setup_password_resets']) {
            await pool.query(`DELETE FROM ${t}`);
        }
        await pool.query('UPDATE setup_users SET workspace_storage_enabled = 0');
        moduleAccess.invalidate();
    });

    it('is for developer and administrator only', async () => {
        expect((await get('/resources', 'mgr')).statusCode).toBe(403);
        expect((await put('/resources/storage', { kind: 'user', id: ids.fu, enabled: true }, 'mgr')).statusCode).toBe(403);
        expect((await put(`/users/${ids.fu}/login`, { enabled: false }, 'mgr')).statusCode).toBe(403);
    });

    it('shows own and inherited module ticks on each list', async () => {
        await patch([{ moduleId: 'benches', subjectType: 'group', subjectId: groupId, level: 'write' }]);
        await patch([{ moduleId: 'benches', subjectType: 'user', subjectId: ids.other, level: 'write' }]);
        expect((await row('users', ids.fu)).modules.benches).toEqual({ own: false, from: ['group Blue lab'] });
        expect((await row('users', ids.other)).modules.benches).toEqual({ own: true, from: [] });
        expect((await row('users', ids.adm)).fixedBy).toEqual(['administrator']);
        expect(await row('groups', groupId)).toMatchObject({ name: 'Blue lab', members: 1, modules: { benches: { own: true, from: [] } } });
        const role = await row('roles', roles.facility_user);
        expect(role.members).toBe(2);
        expect(role.appPages.find((p) => p.name === 'Users Management').open).toBe(false);
        expect(role.appPages.find((p) => p.name === 'Tags').open).toBe(true);
        expect((await row('roles', roles.administrator)).appPages.every((p) => p.open)).toBe(true);
    });

    it('says what a row has on each page and why', async () => {
        const pages = async (kind, id) => (await get(`/resources/pages?kind=${kind}&id=${id}&module=benches`)).body;
        const level = (answer, key) => { const p = answer.pages.find((x) => x.key === key); return [p.own, p.level, p.from]; };
        let answer = await pages('user', ids.fu);
        expect(answer.hasModule).toBe(false);
        expect(level(answer, 'view')).toEqual([null, 'none', 'no access to the module']);

        await patch([{ moduleId: 'benches', subjectType: 'group', subjectId: groupId, level: 'write' }]);
        await patch([{ moduleId: 'benches', pageKey: 'setup', subjectType: 'group', subjectId: groupId, level: 'read' }]);
        answer = await pages('user', ids.fu);
        expect(level(answer, 'view')).toEqual([null, 'read', 'everyone with the module']);
        expect(level(answer, 'setup')).toEqual([null, 'read', 'group Blue lab']);
        expect(level(await pages('group', groupId), 'setup')).toEqual(['read', 'read', 'set here']);
        expect(level(await pages('user', ids.adm), 'setup')).toEqual([null, 'write', 'always']);
    });

    it('storage of a group or role counts for every member, and a person keeps their own', async () => {
        expect(await hasStorage('fu')).toBe(false);
        expect((await put('/resources/storage', { kind: 'group', id: groupId, enabled: true })).body.changed).toBe(true);
        expect(await hasStorage('fu')).toBe(true);
        expect(await hasStorage('other')).toBe(false);
        expect((await row('users', ids.fu)).storage).toEqual({ own: false, from: ['group Blue lab'] });
        await put('/resources/storage', { kind: 'group', id: groupId, enabled: false });
        expect(await hasStorage('fu')).toBe(false);

        await put('/resources/storage', { kind: 'role', id: roles.facility_user, enabled: true });
        expect(await hasStorage('other')).toBe(true);
        await put('/resources/storage', { kind: 'user', id: ids.other, enabled: true });
        await put('/resources/storage', { kind: 'role', id: roles.facility_user, enabled: false });
        expect(await hasStorage('other')).toBe(true);
        expect((await put('/resources/storage', { kind: 'user', id: ids.other, enabled: true })).body.changed).toBe(false);

        const log = await pool.query("SELECT subject_type, new_value FROM core_grant_changes WHERE module_id = 'core:storage' ORDER BY id");
        expect(log).toHaveLength(5);
        expect((await put('/resources/storage', { kind: 'group', id: 999999, enabled: true })).statusCode).toBe(404);
    });

    it('sign-in off removes password and two-factor; on sends a link to set a password', async () => {
        await pool.query('INSERT INTO core_refresh_tokens (user_id, token, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY))', [ids.other, 'h1']);
        let res = await put(`/users/${ids.other}/login`, { enabled: false });
        expect([res.statusCode, res.body.changed]).toEqual([200, true]);
        const off = await account('other');
        expect(off.account_type).toBe('no_login');
        expect(off.password_hash).not.toBe('x');
        expect([off.totp_enabled, off.totp_secret]).toEqual([0, null]);
        expect((await pool.query('SELECT revoked FROM core_refresh_tokens WHERE user_id = ?', [ids.other]))[0].revoked).toBe(1);
        expect((await row('users', ids.other)).login.enabled).toBe(false);

        res = await put(`/users/${ids.other}/login`, { enabled: true });
        expect([res.statusCode, res.body.changed]).toEqual([200, true]);
        expect((await account('other')).account_type).toBe('standard');
        expect(mockState.mail).toHaveLength(1);
        expect(mockState.mail[0]).toMatchObject({ to: 'other@example.org', subject: 'Set your password' });
        expect((await pool.query('SELECT used FROM setup_password_resets WHERE user_id = ?', [ids.other])).map((r) => r.used)).toEqual([0]);
        expect((await put(`/users/${ids.other}/login`, { enabled: true })).body.changed).toBe(false);
    });

    it('never switches one\'s own sign-in, and leaves a waiting registration alone', async () => {
        expect((await put(`/users/${ids.adm}/login`, { enabled: false })).statusCode).toBe(400);
        await pool.query('UPDATE setup_users SET registration_pending = 1 WHERE id = ?', [ids.fu]);
        expect((await put(`/users/${ids.fu}/login`, { enabled: false })).statusCode).toBe(409);
        await pool.query('UPDATE setup_users SET registration_pending = 0 WHERE id = ?', [ids.fu]);
    });
});
