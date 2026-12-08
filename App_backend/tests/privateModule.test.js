// A private module (manifest "private": true, "desk" only): its own named-accounts rule is the whole answer. Grants,
// developer, administrator and SUPERUSER_ROLE count for nothing, and with no rule nobody gets in.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const { createModuleRestrictionService } = require('../src/core/services/moduleRestrictions');
const { createModuleAccessService } = require('../src/core/services/moduleAccessService');

const identity = (id, username, role) => ({ id, username, roles: [role], group_id: null });
const owner = identity(1, 'owner', 'facility_user');
const dev = identity(2, 'dev', 'developer');
const boss = identity(3, 'boss', 'administrator');
const root = identity(4, 'root', 'sysadmin');   // SUPERUSER_ROLE
const others = [dev, boss, root, identity(5, 'plain', 'facility_user')];
const onlyOwner = (user) => user.username === 'owner';
const real = new Map([owner, ...others].map((u) => [u.id, u]));

const warned = [];
const setUp = (options = {}) => {
    // "flag" is read from the options as given: undefined is one of the manifest values tested.
    const { id = 'desk', rule = onlyOwner } = options;
    const flag = 'flag' in options ? options.flag : true;
    const restrictions = createModuleRestrictionService({ loadUser: async (userId) => real.get(userId), logger: { warn: (m) => warned.push(m) }, superuserRole: 'sysadmin' });
    restrictions.setPrivate(id, flag);
    if (rule) restrictions.register(id, ['notes'], rule);
    // No grants anywhere: an ordinary module would be developer/administrator only.
    const access = createModuleAccessService({ query: async () => [], isOpenPage: () => false, getModuleList: () => [], restrictions, superuserRole: 'sysadmin' });
    return { restrictions, access };
};

beforeEach(() => { warned.length = 0; });

test('only the accounts on the list get the module, its pages and its menu entry', async () => {
    const { access, restrictions } = setUp();
    expect(restrictions.isPrivate('desk')).toBe(true);
    expect(await access.canAccess(owner, 'desk')).toBe(true);
    expect(await access.canAccessPage(owner, 'desk', 'notes')).toBe(true);
    expect(await access.allowedPagesFor(owner, 'desk', ['notes'])).toEqual(['notes']);
    expect(await access.filterModulesFor(owner, [{ id: 'desk' }])).toHaveLength(1);
    for (const user of others) {
        expect([user.username, await access.canAccess(user, 'desk')]).toEqual([user.username, false]);
        expect(await access.canAccessPage(user, 'desk', 'notes')).toBe(false);
        expect(await access.allowedPagesFor(user, 'desk', ['notes'])).toEqual([]);
        expect(await access.filterModulesFor(user, [{ id: 'desk' }])).toEqual([]);
        expect(await access.canActFor(user, 'desk')).toBe(false);
    }
    expect(await access.canAccess(null, 'desk')).toBe(false);
    expect(access.anonymousModules([{ id: 'desk' }])).toEqual([]);
});

test('"view as" does not open it: the real account and the viewed one must both be on the list', async () => {
    const { access } = setUp();
    expect(await access.canAccess({ ...owner, viewAs: { realUserId: dev.id } }, 'desk')).toBe(false);
    expect(await access.canAccess({ ...dev, viewAs: { realUserId: owner.id } }, 'desk')).toBe(false);
});

test('a private module that names nobody is closed to everyone, also if its flag is not a plain true', async () => {
    for (const flag of [true, 'yes', 1, null]) {
        const { access } = setUp({ flag, rule: null });
        for (const user of [owner, ...others]) expect([flag, user.username, await access.canAccess(user, 'desk')]).toEqual([flag, user.username, false]);
    }
});

test('no other module can make itself private: the flag is ignored and logged', async () => {
    const { access, restrictions } = setUp({ id: 'finance' });
    expect(restrictions.isPrivate('finance')).toBe(false);
    expect(await access.canAccess(boss, 'finance')).toBe(true);
    expect(await access.canAccess(dev, 'finance')).toBe(true);
    expect(warned[0]).toContain('cannot be private');
});

test('without the flag desk is an ordinary module, and a skipped module keeps nothing', async () => {
    for (const flag of [undefined, false]) {
        const { access } = setUp({ flag });
        expect(await access.canAccess(boss, 'desk')).toBe(true);
    }
    const { restrictions } = setUp();
    restrictions.unregisterModule('desk');
    expect(restrictions.isPrivate('desk')).toBe(false);
});
