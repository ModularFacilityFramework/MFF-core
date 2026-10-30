const { getRolesForUser } = require('../src/core/services/rolesService');

function fakePool(rows) {
    const calls = [];
    return {
        calls,
        getConnection: async () => ({
            query: async (sql, params) => { calls.push({ sql, params }); return rows; },
            release: () => {}
        })
    };
}

describe('getRolesForUser', () => {
    test('returns the roles already on req.user, without a query', async () => {
        const pool = fakePool([]);
        expect(await getRolesForUser({ id: 5, roles: ['facility_user'] }, pool)).toEqual(['facility_user']);
        expect(pool.calls).toHaveLength(0);
    });

    test('a user with no roles gives [], not undefined', async () => {
        expect(await getRolesForUser({ id: 5, roles: [] }, fakePool([]))).toEqual([]);
    });

    test('no user at all gives []', async () => {
        expect(await getRolesForUser(null, fakePool([]))).toEqual([]);
        expect(await getRolesForUser(undefined, fakePool([]))).toEqual([]);
        expect(await getRolesForUser({}, fakePool([]))).toEqual([]);
    });

    test('a user with only an id has the roles read from the database', async () => {
        const pool = fakePool([{ role: 'facility_staff' }, { role: 'facility_user' }]);
        expect(await getRolesForUser({ id: 9 }, pool)).toEqual(['facility_staff', 'facility_user']);
        expect(pool.calls[0].params).toEqual([9]);
    });

    test('returns a copy, so a caller cannot change req.user.roles through it', async () => {
        const user = { id: 1, roles: ['a'] };
        (await getRolesForUser(user, fakePool([]))).push('b');
        expect(user.roles).toEqual(['a']);
    });
});
