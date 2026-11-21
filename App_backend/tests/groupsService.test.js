const { listGroups } = require('../src/core/services/groupsService');

describe('coreApi.listGroups', () => {
    test('returns id, group_name and archived_at for every group, archived ones marked', async () => {
        const archived = new Date('2026-01-02T03:04:05Z');
        const calls = [];
        const pool = { query: async (sql, params) => { calls.push(sql); return [
            { id: 1, group_name: 'Alpha', archived_at: null },
            { id: '7', group_name: 'Zeta', archived_at: archived },
            { id: 9, group_name: 'Nu', archived_at: undefined }
        ]; } };
        const out = await listGroups(pool);
        expect(out).toEqual([
            { id: 1, group_name: 'Alpha', archived_at: null },
            { id: 7, group_name: 'Zeta', archived_at: archived },
            { id: 9, group_name: 'Nu', archived_at: null }
        ]);
        expect(calls[0]).toMatch(/FROM setup_groups/);
        expect(calls[0]).not.toMatch(/WHERE/i); // archived groups are not filtered out
        expect(Object.keys(out[0]).sort()).toEqual(['archived_at', 'group_name', 'id']);
    });
    test('no groups -> empty array', async () => {
        expect(await listGroups({ query: async () => [] })).toEqual([]);
    });
});
