// Module and page access: the grant routes, the levels (none / read / write), what a module's routes then allow, and
// the one-time move of grants made before levels. Real SQL and the real routes; run with scripts/isolated-db.sh, skips
// otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_access_${process.pid}`;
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
if (!SOCKET) console.warn('moduleAccessRoutes.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('module and page access (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, moduleAccess, pageLevels, registry;
    const ids = {}, roles = {};
    let groupId;
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const user = (name, more = {}) => ({ id: ids[name], username: name, roles: more.roles || ['facility_user'], group_id: more.group_id || null });
    const patch = (changes, { who = 'adm', keepOthers } = {}) => request(app).patch(`${API}/modules-management/grants`)
        .set(who ? as(who) : {}).send({ changes, ...(keepOthers ? { keepOthers } : {}) });
    const ok = async (changes, options) => {
        const res = await patch(changes, options);
        expect([res.statusCode, res.body.message]).toEqual([200, 'Access saved.']);
        return res.body.changed;
    };
    const modulesOf = async (name) => (await request(app).get(`${API}/modules`).set(as(name))).body;
    const sees = async (name, id) => (await modulesOf(name)).some((m) => m.id === id);
    const levels = async (name, id) => ((await modulesOf(name)).find((m) => m.id === id) || {}).pageLevels;

    async function addUser(name, role, group = null) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled, group_id)
             VALUES (?, 'x', ?, 'T', ?, 'active', 'standard', 0, 1, ?)`, [name, name, `${name}@example.org`, group]);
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
        moduleAccess = require('../src/core/services/moduleAccessService');
        pageLevels = require('../src/core/services/pageLevels');
        registry = require('../src/core/services/moduleRegistry');
        for (const r of await pool.query('SELECT id, role FROM setup_roles')) roles[r.role] = r.id;
        groupId = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Lab A')")).insertId;
        await addUser('dev', 'developer');
        await addUser('adm', 'administrator');
        await addUser('fu', 'facility_user', groupId);
        await addUser('fs', 'facility_staff');
        registry.registerModule({ id: 'finance', label: 'Finance', version: '1.0.0', mountPath: '/finance',
            declaredPages: [{ key: 'run', label: 'Run' }, { key: 'open', label: 'Open', openByDefault: true }] });
        registry.registerModule({ id: 'benches', label: 'Benches', version: '1.0.0', mountPath: '/benches', accessLevels: true,
            declaredPages: [{ key: 'view', label: 'View' }, { key: 'setup', label: 'Setup', admin: true }] });
        registry.setReadRoutes('benches', [{ method: 'POST', path: '/search' }]);
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        for (const t of ['setup_module_access', 'setup_module_access_roles', 'setup_module_page_access', 'setup_module_page_access_roles', 'setup_module_page_default', 'core_grant_changes']) {
            await pool.query(`DELETE FROM ${t}`);
        }
        moduleAccess.invalidate();
    });

    describe('PATCH /modules-management/grants', () => {
        const grant = (subjectType, subjectId, level = 'write') => ({ moduleId: 'finance', subjectType, subjectId, level });

        test('a module with nothing granted is for developer and administrator; one grant opens it, taking it away closes it; each is recorded', async () => {
            expect([await sees('dev', 'finance'), await sees('adm', 'finance'), await sees('fu', 'finance'), await sees('fs', 'finance')]).toEqual([true, true, false, false]);
            expect(await ok([grant('role', roles.facility_staff)])).toBe(1);
            expect([await sees('fs', 'finance'), await sees('fu', 'finance')]).toEqual([true, false]);
            expect(await ok([grant('role', roles.facility_staff)])).toBe(0);
            expect(await ok([grant('role', roles.facility_staff, null)], { who: 'dev' })).toBe(1);
            expect(await sees('fs', 'finance')).toBe(false);
            const log = await pool.query('SELECT changed_by_username, module_id, subject_type, old_value, new_value FROM core_grant_changes ORDER BY id');
            expect(log).toEqual([
                { changed_by_username: 'adm', module_id: 'finance', subject_type: 'role', old_value: null, new_value: 'write' },
                { changed_by_username: 'dev', module_id: 'finance', subject_type: 'role', old_value: 'write', new_value: null }
            ]);
        });

        test('only developer and administrator may change grants', async () => {
            for (const who of ['fu', 'fs']) expect((await patch([grant('user', ids.fu)], { who })).statusCode).toBe(403);
            expect((await patch([grant('user', ids.fu)], { who: null })).statusCode).toBe(401);
            expect(await sees('fu', 'finance')).toBe(false);
        });

        test('a grant leaves the others alone, and GET reads them all back', async () => {
            await ok([grant('user', ids.fs)]);
            await ok([grant('group', groupId)]);
            await ok([grant('role', roles.facility_staff)]);
            const res = await request(app).get(`${API}/modules-management/finance/access`).set(as('dev'));
            expect([res.body.users.map((x) => x.id), res.body.groups.map((x) => x.id), res.body.roles.map((x) => x.id)]).toEqual([[ids.fs], [groupId], [roles.facility_staff]]);
        });

        test('refusals say why, and nothing of the request is applied', async () => {
            const good = grant('user', ids.fu);
            for (const [bad, status, why] of [
                [grant('role', 9999), 400, /no longer exist/],
                [grant('user', 'x'), 400, /must be an id/],
                [grant('everyone', null), 400, /users, groups or roles/],
                [grant('user', ids.fu, 'read'), 400, /granted or not/],
                [{ ...good, moduleId: 'nope' }, 404, /not an installed module/],
                [{ ...good, pageKey: 'nope' }, 404, /not a declared page/],
                [{ ...good, pageKey: 'run', level: 'read' }, 400, /reading from changing/],
                [grant('role', roles.developer), 400, /always have access/],
                [grant('role', roles.administrator), 400, /always have access/]
            ]) {
                const res = await patch([good, bad]);
                expect([res.statusCode, why.test(res.body.message)]).toEqual([status, true]);
            }
            expect((await patch([])).statusCode).toBe(400);
            expect(await pool.query('SELECT * FROM setup_module_access')).toEqual([]);
        });
    });

    describe('page levels in a module that does not tell reading from changing', () => {
        const page = (pageKey, subjectType, subjectId, level) => ({ moduleId: 'finance', pageKey, subjectType, subjectId, level });
        beforeEach(async () => {
            await ok([{ moduleId: 'finance', subjectType: 'role', subjectId: roles.facility_user, level: 'write' },
                { moduleId: 'finance', subjectType: 'role', subjectId: roles.facility_staff, level: 'write' }]);
        });

        test('as before: an open page is write for everyone with the module, a closed one for nobody', async () => {
            expect(await levels('fu', 'finance')).toEqual({ open: 'write' });
            expect(await levels('adm', 'finance')).toEqual({ run: 'write', open: 'write' });
        });

        test('a person\'s own setting wins over their group and role; taking it away gives theirs back', async () => {
            await ok([page('run', 'group', groupId, 'write'), page('run', 'user', ids.fu, 'none')]);
            expect(await levels('fu', 'finance')).toEqual({ open: 'write' });
            await ok([page('run', 'user', ids.fu, null)]);
            expect(await levels('fu', 'finance')).toEqual({ run: 'write', open: 'write' });
            const res = await request(app).get(`${API}/modules-management/finance/pages/run/access`).set(as('adm'));
            expect(res.body.groups).toEqual([{ id: groupId, name: 'Lab A' }]);
        });

        test('the first grant on an open page limits it, as before; with keepOthers it changes only the one it names', async () => {
            await ok([page('open', 'role', roles.facility_staff, 'write')]);
            expect([await levels('fu', 'finance'), await levels('fs', 'finance')]).toEqual([{}, { open: 'write' }]);
            await ok([page('open', 'role', roles.facility_staff, null)]);
            expect(await levels('fu', 'finance')).toEqual({ open: 'write' });

            await ok([page('open', 'user', ids.fu, 'none')], { keepOthers: true });
            expect([await levels('fu', 'finance'), await levels('fs', 'finance')]).toEqual([{}, { open: 'write' }]);
            expect(await pool.query('SELECT page_key, level FROM setup_module_page_default')).toEqual([{ page_key: 'open', level: 'write' }]);
            // a closed page needs nothing written down
            await ok([page('run', 'user', ids.fu, 'write')], { keepOthers: true });
            expect([await levels('fu', 'finance'), await levels('fs', 'finance')]).toEqual([{ run: 'write' }, { open: 'write' }]);
            expect((await pool.query('SELECT page_key FROM setup_module_page_default')).length).toBe(1);
        });
    });

    describe('a module with "accessLevels"', () => {
        const page = (pageKey, subjectType, subjectId, level) => ({ moduleId: 'benches', pageKey, subjectType, subjectId, level });
        let current;
        function benches() {
            const express = require('express');
            const router = express.Router();
            const done = (req, res) => res.json({ ok: true });
            router.get('/things', moduleAccess.requirePage('benches', 'view'), done);
            router.post('/things', moduleAccess.requirePage('benches', 'view'), done);
            router.post('/search', moduleAccess.requirePage('benches', 'view'), done);
            router.get('/run-now', moduleAccess.requirePage('benches', 'view', { level: 'write' }), done);
            router.post('/no-page-check', done);
            const mini = express();
            mini.use('/benches', moduleAccess.moduleAccessGate('benches', (req, res, next) => { req.user = current; next(); }), router);
            return mini;
        }
        const call = async (method, url) => (await request(benches())[method](`/benches${url}`));
        const statuses = async () => {
            const out = [];
            for (const [m, u] of [['get', '/things'], ['post', '/search'], ['post', '/things'], ['get', '/run-now'], ['post', '/no-page-check']]) out.push((await call(m, u)).statusCode);
            return out;
        };
        beforeEach(async () => {
            await ok([{ moduleId: 'benches', subjectType: 'user', subjectId: ids.fu, level: 'write' }]);
            current = user('fu', { group_id: groupId });
        });

        test('having the module is reading its pages; setup pages are nobody\'s until granted', async () => {
            expect(await levels('fu', 'benches')).toEqual({ view: 'read' });
            expect(await statuses()).toEqual([200, 200, 403, 403, 403]);
            expect((await call('post', '/things')).body.message).toBe('You may look at this module but not change it.');
        });

        test('an "openByDefault" page is write for everyone with the module', async () => {
            const wasPages = registry.getModules().find((m) => m.id === 'benches').declaredPages;
            wasPages.push({ key: 'daily', label: 'Daily', openByDefault: true });
            try {
                expect(await levels('fu', 'benches')).toEqual({ view: 'read', daily: 'write' });
                expect((await call('post', '/no-page-check')).statusCode).toBe(200);
            } finally {
                wasPages.pop();
            }
        });

        test('someone to whom no everyday page is open uses the module as before, even with a look at a setup page', async () => {
            await ok([page('view', 'user', ids.fu, 'none')]);
            expect((await call('post', '/no-page-check')).statusCode).toBe(200);
            await ok([page('setup', 'user', ids.fu, 'read')]);
            expect((await call('post', '/no-page-check')).statusCode).toBe(200);
        });

        test('hasPage and listPageUsers can ask for write', async () => {
            const { createModulePagesService } = require('../src/core/services/moduleNotifyService');
            const pages = createModulePagesService({
                run: (sql, params) => pool.query(sql, params), loadUserById: async () => user('fu'), canAccessPage: moduleAccess.canAccessPage,
                pageLevel: moduleAccess.pageLevel, getDeclaredPageKeys: () => ['view', 'setup']
            });
            expect([await pages.hasPage('benches', ids.fu, 'view'), await pages.hasPage('benches', ids.fu, 'view', { level: 'write' }), await pages.pageLevel('benches', ids.fu, 'view')])
                .toEqual([true, false, 'read']);
        });

        test('write on a page changes it; write somewhere else does not change this page', async () => {
            await ok([page('view', 'group', groupId, 'write')]);
            expect(await levels('fu', 'benches')).toEqual({ view: 'write' });
            expect(await statuses()).toEqual([200, 200, 200, 200, 200]);

            await ok([page('view', 'group', groupId, null), page('setup', 'user', ids.fu, 'write')]);
            expect(await levels('fu', 'benches')).toEqual({ view: 'read', setup: 'write' });
            expect((await call('post', '/things')).body.message).toBe('You may look at this page but not change it.');
        });

        test('the highest of group and roles counts, and a person\'s own setting wins over both', async () => {
            await ok([page('view', 'group', groupId, 'read'), page('view', 'role', roles.facility_user, 'write')]);
            expect(await levels('fu', 'benches')).toEqual({ view: 'write' });
            await ok([page('view', 'user', ids.fu, 'read')]);
            expect(await levels('fu', 'benches')).toEqual({ view: 'read' });
            expect(await moduleAccess.pageLevel(user('adm', { roles: ['administrator'] }), 'benches', 'setup')).toBe('write');
        });

        test('"everyone else" can be set for a page, and goes with the module when it is removed', async () => {
            await ok([page('view', 'everyone', null, 'write')]);
            expect(await levels('fu', 'benches')).toEqual({ view: 'write' });
            await moduleAccess.deleteRules('benches');
            expect(await pool.query('SELECT * FROM setup_module_page_default')).toEqual([]);
        });
    });

    test('a private module takes no grant', async () => {
        const restrictions = require('../src/core/services/moduleRestrictions');
        registry.registerModule({ id: 'desk', label: 'Desk', version: '1.0.0', mountPath: '/desk' });
        restrictions.setPrivate('desk', true);
        const res = await patch([{ moduleId: 'desk', subjectType: 'user', subjectId: ids.adm, level: 'write' }]);
        expect(res.statusCode).toBe(400);
        restrictions.setPrivate('desk', false);
    });

    describe('developer and administrator are fixed on the app\'s own pages', () => {
        const FIXED = /developer and administrator always have access/;
        let on, off, theirs;
        beforeAll(async () => {
            await pool.query('DELETE FROM setup_page_access');
            const add = async (key, allowed, enabled) => (await pool.query(
                'INSERT INTO setup_page_access (page_key, page_name, allowed_roles, is_enabled) VALUES (?, ?, ?, ?)', [key, key, allowed, enabled])).insertId;
            on = await add('on', null, 1);
            off = await add('off', 'facility_staff', 0);
            theirs = await add('theirs', 'developer,administrator', 1);
        });

        test('a save that names either of them is refused', async () => {
            for (const allowed_roles of ['developer', 'facility_staff, Administrator']) {
                const res = await request(app).patch(`${API}/page-access/${on}`).set(as('adm')).send({ allowed_roles, is_enabled: 1 });
                expect([res.statusCode, FIXED.test(res.body.message)]).toEqual([400, true]);
            }
            expect((await request(app).patch(`${API}/page-access/${off}`).set(as('adm')).send({ allowed_roles: 'facility_staff', is_enabled: 0 })).statusCode).toBe(200);
        });

        test('they open every page, also one that is switched off; others do not', async () => {
            const { mayOpenCorePage } = require('../src/core/services/corePages');
            const { pages, lockedRoles } = (await request(app).get(`${API}/page-access`).set(as('adm'))).body;
            const mine = (role) => pages.filter((row) => mayOpenCorePage(row, [role], lockedRoles)).map((row) => row.page_key).sort();
            expect(mine('developer')).toEqual(['off', 'on', 'theirs']);
            expect(mine('administrator')).toEqual(['off', 'on', 'theirs']);
            expect(mine('facility_staff')).toEqual(['on']);
        });

        test('a page that lists only them reads as not enabled, so saving it unchanged does not open it', async () => {
            const res = await request(app).get(`${API}/page-access/${theirs}/access`).set(as('adm'));
            expect(res.body).toMatchObject({ isEnabled: false, roles: [], lockedRoles: ['developer', 'administrator'] });
        });
    });

    // Last: it takes the level columns away and brings them back.
    test('grants made before levels become "write", a copy is kept, and a module that later uses levels keeps what its pages had', async () => {
        await ok([{ moduleId: 'finance', subjectType: 'role', subjectId: roles.facility_user, level: 'write' }]);
        await pool.query('DROP TABLE setup_module_levels, setup_module_page_default');
        await pool.query('ALTER TABLE setup_module_page_access DROP COLUMN level');
        await pool.query('ALTER TABLE setup_module_page_access_roles DROP COLUMN level');
        await pool.query("INSERT INTO setup_module_page_access (module_id, page_key, subject_type, subject_id) VALUES ('finance', 'run', 'user', ?)", [ids.fu]);
        moduleAccess.invalidate();
        const before = await levels('fu', 'finance');
        expect(before).toEqual({ run: 'write', open: 'write' });

        expect(await pageLevels.ensurePageLevelSchema(pool)).toEqual({ migrated: true });
        expect(await pageLevels.ensurePageLevelSchema(pool)).toEqual({ migrated: false });
        moduleAccess.invalidate();
        expect(await levels('fu', 'finance')).toEqual(before);
        expect((await pool.query('SELECT page_key FROM setup_module_page_access_before_levels')).map((r) => r.page_key)).toEqual(['run']);
        expect(await pool.query('SELECT module_id, pinned_at FROM setup_module_levels')).toEqual([{ module_id: 'finance', pinned_at: null }]);

        // finance starts telling read from write: its closed pages stay closed, its open page stays write
        const finance = { id: 'finance', accessLevels: true, declaredPages: [{ key: 'run' }, { key: 'open', openByDefault: true }, { key: 'closed' }] };
        const newcomer = { id: 'benches', accessLevels: true, declaredPages: [{ key: 'view' }] };
        expect(await pageLevels.pinExistingModules(pool, [finance, newcomer])).toEqual(['finance']);
        expect(await pageLevels.pinExistingModules(pool, [finance, newcomer])).toEqual([]);
        expect(await pool.query('SELECT page_key, level FROM setup_module_page_default ORDER BY page_key'))
            .toEqual([{ page_key: 'closed', level: 'none' }, { page_key: 'open', level: 'write' }, { page_key: 'run', level: 'none' }]);
    });
});
