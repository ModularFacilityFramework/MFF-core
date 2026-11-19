const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const { createModuleAccessService } = require('../src/core/services/moduleAccessService');

function svc(rows, extra = {}, roleRows = []) {
    return createModuleAccessService({
        query: async (sql) => (sql.includes('setup_module_access_roles') ? roleRows : rows),
        superuserRole: '',
        ...extra
    });
}

const rule = (module_id, subject_type, subject_id) => ({ module_id, subject_type, subject_id });
const roleRule = (module_id, role) => ({ module_id, role });
const alice = { id: 1, group_id: 10, roles: ['facility_user'] };
const bob = { id: 2, group_id: 11, roles: ['facility_user'] };
const loner = { id: 3, group_id: null, roles: ['facility_user'] };
const admin = { id: 4, group_id: null, roles: ['administrator'] };

describe('canAccess', () => {
    test('a module with no rules is developer/administrator only: closed to everyone else, logged out included', async () => {
        const s = svc([]);
        expect(await s.canAccess(alice, 'm')).toBe(false);
        expect(await s.canAccess(null, 'm')).toBe(false);
        expect(await s.canAccess({ id: 9, group_id: null, roles: ['facility_manager'] }, 'm')).toBe(false);
        expect(await s.canAccess(admin, 'm')).toBe(true);
        expect(await s.canAccess({ id: 9, roles: ['developer'] }, 'm')).toBe(true);
        expect(await svc([], { superuserRole: 'root_role' }).canAccess({ id: 9, roles: ['root_role'] }, 'm')).toBe(true);
    });

    test('granting a module opens it to exactly the grant, and removing every grant closes it again', async () => {
        expect(await svc([], {}, [roleRule('m', 'facility_user')]).canAccess(alice, 'm')).toBe(true);
        expect(await svc([]).canAccess(alice, 'm')).toBe(false);
    });

    test('a user rule grants exactly that user', async () => {
        const s = svc([rule('m', 'user', 1)]);
        expect(await s.canAccess(alice, 'm')).toBe(true);
        expect(await s.canAccess(bob, 'm')).toBe(false);
    });

    test('a group rule grants everyone in that group, and not a user with no group', async () => {
        const s = svc([rule('m', 'group', 10)]);
        expect(await s.canAccess(alice, 'm')).toBe(true);
        expect(await s.canAccess(bob, 'm')).toBe(false);
        expect(await s.canAccess(loner, 'm')).toBe(false);
    });

    test('user id and group id with the same number never match each other', async () => {
        const s = svc([rule('m', 'group', 1)]);
        expect(await s.canAccess({ id: 1, group_id: 99, roles: [] }, 'm')).toBe(false);
    });

    test('developers and administrators always have access; the superuser role too', async () => {
        const s = svc([rule('m', 'user', 1)], { superuserRole: 'root_role' });
        expect(await s.canAccess(admin, 'm')).toBe(true);
        expect(await s.canAccess({ id: 9, roles: ['developer'] }, 'm')).toBe(true);
        expect(await s.canAccess({ id: 9, roles: ['root_role'] }, 'm')).toBe(true);
        expect(await s.canAccess({ id: 9, roles: ['facility_manager'] }, 'm')).toBe(false);
    });

    test('a role grant admits everyone holding that role, and no one else', async () => {
        const s = svc([], {}, [roleRule('m', 'facility_manager')]);
        expect(await s.canAccess({ id: 7, group_id: null, roles: ['facility_user', 'facility_manager'] }, 'm')).toBe(true);
        expect(await s.canAccess(alice, 'm')).toBe(false);
        expect(await s.canAccess(admin, 'm')).toBe(true);
        expect(await s.canAccess(null, 'm')).toBe(false);
    });

    test('role, group and user grants on one module add up (any match admits)', async () => {
        const s = svc([rule('m', 'user', 2), rule('m', 'group', 10)], {}, [roleRule('m', 'facility_manager')]);
        expect(await s.canAccess(alice, 'm')).toBe(true);   // group 10
        expect(await s.canAccess(bob, 'm')).toBe(true);     // user 2
        expect(await s.canAccess({ id: 7, group_id: null, roles: ['facility_manager'] }, 'm')).toBe(true);
        expect(await s.canAccess(loner, 'm')).toBe(false);
    });

    test('role table not applied yet: user and group rules still work', async () => {
        const s = createModuleAccessService({
            query: async (sql) => {
                if (sql.includes('setup_module_access_roles')) throw new Error("Table doesn't exist");
                return [rule('m', 'user', 1)];
            },
            superuserRole: ''
        });
        expect(await s.canAccess(alice, 'm')).toBe(true);
        expect(await s.canAccess(bob, 'm')).toBe(false);
    });

    test('rules on one module do not open another: a module with no grants stays developer/administrator only', async () => {
        const s = svc([rule('m', 'user', 1)]);
        expect(await s.canAccess(bob, 'other')).toBe(false);
        expect(await s.canAccess(admin, 'other')).toBe(true);
    });

    test('a logged-out caller is refused on a restricted module', async () => {
        expect(await svc([rule('m', 'user', 1)]).canAccess(null, 'm')).toBe(false);
    });

    test('missing table: fail CLOSED (developer/administrator only), and the query is not retried on every call', async () => {
        let calls = 0;
        const s = createModuleAccessService({
            query: async () => { calls += 1; throw new Error("Table 'setup_module_access' doesn't exist"); },
            now: () => 1000
        });
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await s.canAccess(bob, 'm')).toBe(false);
        expect(await s.canAccess(admin, 'm')).toBe(true);
        expect(calls).toBe(1);
        warn.mockRestore();
    });
});

describe('getLockedRoles', () => {
    test('developer and administrator always, nothing else, when no superuser role is set', () => {
        expect(svc([]).getLockedRoles()).toEqual(['developer', 'administrator']);
    });

    test('includes the configured superuser role too', () => {
        expect(svc([], { superuserRole: 'root_role' }).getLockedRoles()).toEqual(['developer', 'administrator', 'root_role']);
    });
});

describe('filterModulesFor', () => {
    test('drops only the modules the user is not granted', async () => {
        const s = svc([rule('a', 'user', 1), rule('b', 'group', 11)]);
        const mods = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
        expect((await s.filterModulesFor(alice, mods)).map((m) => m.id)).toEqual(['a']);
        expect((await s.filterModulesFor(bob, mods)).map((m) => m.id)).toEqual(['b']);
        expect((await s.filterModulesFor(admin, mods)).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    });
});

function pageSvc(pageRows, pageRoleRows = [], extra = {}) {
    return createModuleAccessService({
        query: async (sql) => (sql.includes('setup_module_page_access_roles') ? pageRoleRows : pageRows),
        superuserRole: '',
        ...extra
    });
}
const pageRule = (module_id, page_key, subject_type, subject_id) => ({ module_id, page_key, subject_type, subject_id });
const pageRoleRule = (module_id, page_key, role) => ({ module_id, page_key, role });

describe('allowedPagesFor / canAccessPage (page-level default differs from whole-module)', () => {
    test('a declared page with no grants yet is developer/administrator-only, not open to everyone', async () => {
        const s = pageSvc([]);
        expect(await s.allowedPagesFor(alice, 'm', ['setup'])).toEqual([]);
        expect(await s.allowedPagesFor(admin, 'm', ['setup'])).toEqual(['setup']);
        expect(await s.allowedPagesFor(null, 'm', ['setup'])).toEqual([]);
        expect(await s.canAccessPage(alice, 'm', 'setup')).toBe(false);
        expect(await s.canAccessPage(admin, 'm', 'setup')).toBe(true);
    });

    test('granting a role opens that page to exactly that role, same as before', async () => {
        const otherRole = { id: 5, group_id: null, roles: ['facility_staff'] };
        const s = pageSvc([], [pageRoleRule('m', 'setup', 'facility_user')]);
        expect(await s.allowedPagesFor(alice, 'm', ['setup'])).toEqual(['setup']);
        expect(await s.allowedPagesFor(otherRole, 'm', ['setup'])).toEqual([]);
        expect(await s.allowedPagesFor(admin, 'm', ['setup'])).toEqual(['setup']);
    });

    test('granting a specific user opens just that page for them, others still locked', async () => {
        const s = pageSvc([pageRule('m', 'setup', 'user', 1)]);
        expect(await s.allowedPagesFor(alice, 'm', ['setup'])).toEqual(['setup']);
        expect(await s.allowedPagesFor(bob, 'm', ['setup'])).toEqual([]);
    });

    test('a module with no declared pages reports pages as null, not an empty array', async () => {
        const s = pageSvc([]);
        expect(await s.allowedPagesFor(alice, 'm', [])).toBeNull();
    });
});

describe('declared pages with "openByDefault": true (the abcfold case: a normal user, nothing granted yet)', () => {
    const facilityUser = { id: 7, group_id: null, roles: ['facility_user'] };
    const open = (keys) => (moduleId, pageKey) => moduleId === 'abcfold' && keys.includes(pageKey);

    test('a normal user gets the open pages, and still not a page that stays locked', async () => {
        const s = pageSvc([], [], { isOpenPage: open(['run', 'results']) });
        expect(await s.allowedPagesFor(facilityUser, 'abcfold', ['setup', 'run', 'results'])).toEqual(['run', 'results']);
        expect(await s.canAccessPage(facilityUser, 'abcfold', 'run')).toBe(true);
        expect(await s.canAccessPage(facilityUser, 'abcfold', 'setup')).toBe(false);
    });

    test('all three open: a facility_user, facility_staff and a user with no group all see all three', async () => {
        const s = pageSvc([], [], { isOpenPage: open(['setup', 'run', 'results']) });
        for (const u of [facilityUser, { id: 8, group_id: 3, roles: ['facility_staff'] }, { id: 9, group_id: null, roles: [] }]) {
            expect(await s.allowedPagesFor(u, 'abcfold', ['setup', 'run', 'results'])).toEqual(['setup', 'run', 'results']);
        }
    });

    test('any grant on an open page switches it to grants-only, the same as everywhere else', async () => {
        const s = pageSvc([], [pageRoleRule('abcfold', 'run', 'facility_staff')], { isOpenPage: open(['run']) });
        expect(await s.canAccessPage(facilityUser, 'abcfold', 'run')).toBe(false);
        expect(await s.canAccessPage({ id: 8, group_id: null, roles: ['facility_staff'] }, 'abcfold', 'run')).toBe(true);
        expect(await s.canAccessPage(admin, 'abcfold', 'run')).toBe(true);
    });

    test('an open page is only for a signed-in user, and only for the module that declared it', async () => {
        const s = pageSvc([], [], { isOpenPage: open(['run']) });
        expect(await s.canAccessPage(null, 'abcfold', 'run')).toBe(false);
        expect(await s.allowedPagesFor(null, 'abcfold', ['run'])).toEqual([]);
        expect(await s.canAccessPage(facilityUser, 'other', 'run')).toBe(false);
    });

    test('requirePage lets the normal user through on an open page and answers 403 on a locked one', async () => {
        const s = pageSvc([], [], { isOpenPage: open(['run']) });
        const call = async (pageKey, user) => {
            let status = null; let nexted = false;
            await s.requirePage('abcfold', pageKey)({ user }, { status: (c) => ({ json: () => { status = c; } }) }, () => { nexted = true; });
            return { status, nexted };
        };
        expect(await call('run', facilityUser)).toEqual({ status: null, nexted: true });
        expect(await call('setup', facilityUser)).toEqual({ status: 403, nexted: false });
    });

    test('the manifest field is read as written: only the boolean true opens a page', () => {
        const { normalizePages } = require('../src/core/services/moduleLoader');
        expect(normalizePages([
            { key: 'setup', label: 'Setup' }, { key: 'run', label: 'Run', openByDefault: true },
            { key: 'results', openByDefault: 'true' }, { key: 'x1', openByDefault: false }
        ], 'm')).toEqual([
            { key: 'setup', label: 'Setup', openByDefault: false }, { key: 'run', label: 'Run', openByDefault: true },
            { key: 'results', label: 'results', openByDefault: false }, { key: 'x1', label: 'x1', openByDefault: false }
        ]);
    });

    test('the default lookup reads the module registry: a manifest page with openByDefault true is open, the rest locked', async () => {
        const { registerModule } = require('../src/core/services/moduleRegistry');
        registerModule({ id: 'abcfold-test', label: 'x', version: '1', declaredPages: [
            { key: 'setup', label: 'Setup', openByDefault: false }, { key: 'run', label: 'Run', openByDefault: true }
        ] });
        const s = pageSvc([]);
        expect(await s.allowedPagesFor(facilityUser, 'abcfold-test', ['setup', 'run'])).toEqual(['run']);
    });
});

describe('moduleAccessGate', () => {
    const run = async (service, moduleId, user) => {
        const authenticate = (req, res, next) => {
            if (!user) return res.status(401).json({ error: 'Authentication required' });
            req.user = user;
            return next();
        };
        const req = {};
        const out = { status: null, nexted: false };
        const res = {
            status(code) { out.status = code; return this; },
            json() { return this; }
        };
        await service.moduleAccessGate(moduleId, authenticate)(req, res, () => { out.nexted = true; });
        await new Promise((r) => setImmediate(r));
        return out;
    };

    test('a module with no grants: logged-out gets 401, a normal user 404, only developer/administrator pass', async () => {
        expect(await run(svc([]), 'm', null)).toEqual({ status: 401, nexted: false });
        expect(await run(svc([]), 'm', alice)).toEqual({ status: 404, nexted: false });
        expect(await run(svc([]), 'm', admin)).toEqual({ status: null, nexted: true });
    });

    test('restricted module: granted user passes', async () => {
        expect(await run(svc([rule('m', 'user', 1)]), 'm', alice)).toEqual({ status: null, nexted: true });
    });

    test('restricted module: user without access gets 404, not 403', async () => {
        expect(await run(svc([rule('m', 'user', 1)]), 'm', bob)).toEqual({ status: 404, nexted: false });
    });

    test('restricted module: logged-out caller gets 401', async () => {
        expect(await run(svc([rule('m', 'user', 1)]), 'm', null)).toEqual({ status: 401, nexted: false });
    });
});
