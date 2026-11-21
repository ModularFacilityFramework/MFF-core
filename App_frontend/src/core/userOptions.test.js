import { userDisplayName, userOptionLabel, sortUsersByName } from './userOptions';

describe('userOptions', () => {
    test('label is "First Last (username)"; falls back to name / username', () => {
        expect(userOptionLabel({ first_name: 'Ada', last_name: 'Lovelace', username: 'ada' })).toBe('Ada Lovelace (ada)');
        expect(userOptionLabel({ name: 'Bob B', username: 'bob' })).toBe('Bob B (bob)');
        expect(userOptionLabel({ username: 'solo' })).toBe('solo');
        expect(userDisplayName(null)).toBe('');
    });
    test('sorted by first name, then last name, then username, case-insensitive; input untouched', () => {
        const input = [
            { id: 1, first_name: 'bob', last_name: 'Zed', username: 'b2' },
            { id: 2, first_name: 'Bob', last_name: 'Adams', username: 'b1' },
            { id: 3, first_name: 'Alice', last_name: 'Young', username: 'a1' },
            { id: 4, first_name: 'Bob', last_name: 'Adams', username: 'a0' },
            { id: 5, first_name: '', last_name: '', username: 'nobody', name: 'Zoe Q' }
        ];
        expect(sortUsersByName(input).map(u => u.id)).toEqual([3, 4, 2, 1, 5]);
        expect(input[0].id).toBe(1);
        expect(sortUsersByName(undefined)).toEqual([]);
    });
});
