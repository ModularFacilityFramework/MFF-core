import { naturalCompare, sortRows, parseNumber, parseDate } from './naturalSort';

const asc = (values, type) => [...values].sort((a, b) => naturalCompare(a, b, { type }));
const desc = (values, type) => [...values].sort((a, b) => naturalCompare(a, b, { direction: 'desc', type }));

describe('naturalCompare', () => {
    test('numbers by value: 1, 3, 20 - not 1, 20, 3', () => {
        expect(asc(['20', '1', '3'])).toEqual(['1', '3', '20']);
        expect(desc(['20', '1', '3'])).toEqual(['20', '3', '1']);
        expect(asc([20, 1, 3])).toEqual([1, 3, 20]);
        expect(asc(['20', 1, '3'])).toEqual([1, '3', '20']);
    });

    test('decimals, negatives, thousands separators, currency and percent are values too', () => {
        expect(asc(['1.5', '1.25', '-5', '-10', '0', '.5'])).toEqual(['-10', '-5', '0', '.5', '1.25', '1.5']);
        expect(asc(['1,200', '900', '1,050.50'])).toEqual(['900', '1,050.50', '1,200']);
        expect(asc(['£40', '£5.50', '-£3', '£5.25'])).toEqual(['-£3', '£5.25', '£5.50', '£40']);
        expect(asc(['100%', '9 %', '75%'])).toEqual(['9 %', '75%', '100%']);
        expect(parseNumber('12a')).toBeNull();
        expect(parseNumber('1,20')).toBeNull();
    });

    test('numbers inside text by value: item2 before item10', () => {
        expect(asc(['item10', 'item2', 'item1'])).toEqual(['item1', 'item2', 'item10']);
        expect(asc(['10 mL', '9 mL'])).toEqual(['9 mL', '10 mL']);
        expect(asc(['0.1.221', '0.1.9', '0.1.30'])).toEqual(['0.1.9', '0.1.30', '0.1.221']);
        expect(desc(['P-0002', 'P-0010', 'P-0009'])).toEqual(['P-0010', 'P-0009', 'P-0002']);
    });

    test('text ignores case and accents', () => {
        expect(asc(['zoe', 'Émile', 'adam', 'Emma', 'Bob'])).toEqual(['adam', 'Bob', 'Émile', 'Emma', 'zoe']);
        expect(naturalCompare('Éléonore', 'eleonore')).toBe(0);
        expect(naturalCompare('ABC', 'abc')).toBe(0);
    });

    test('mixed kinds have one consistent order: numbers, dates, text', () => {
        const mixed = ['beta', '10', '2026-01-02', '9', 'Alpha'];
        expect(asc(mixed)).toEqual(['9', '10', '2026-01-02', 'Alpha', 'beta']);
        expect(desc(mixed)).toEqual(['beta', 'Alpha', '2026-01-02', '10', '9']);
    });

    test('dates by date: ISO text, time zones, Date objects and day-first text', () => {
        expect(asc(['2026-11-03', '2025-12-31', '2026-02-01T10:00:00Z'])).toEqual(['2025-12-31', '2026-02-01T10:00:00Z', '2026-11-03']);
        expect(asc(['27/11/2026', '03/12/2026', '1/2/2025'])).toEqual(['1/2/2025', '27/11/2026', '03/12/2026']);
        expect(asc([new Date(2026, 5, 1), '2026-01-15', '2026-12-01 08:30:00'])).toEqual(['2026-01-15', new Date(2026, 5, 1), '2026-12-01 08:30:00']);
        expect(parseDate('2026-11-27T12:00:00+02:00')).toBe(Date.UTC(2026, 10, 27, 10));
        expect(parseDate('2026-11-27T12:00:00.500Z')).toBe(Date.UTC(2026, 10, 27, 12, 0, 0, 500));
        expect(parseDate('31/02/2026')).toBeNull();
        expect(parseDate('2026-13-01')).toBeNull();
        expect(asc([1000, 3, 20], 'date')).toEqual([3, 20, 1000]);   // timestamps
    });

    test('empty values are last in BOTH directions', () => {
        const values = ['b', '', null, 'a', undefined, '   ', NaN, new Date('nonsense'), []];
        expect(asc(values).slice(0, 2)).toEqual(['a', 'b']);
        expect(desc(values).slice(0, 2)).toEqual(['b', 'a']);
        expect(asc([null, 0, 5])).toEqual([0, 5, null]);
        expect(desc([null, 0, 5])).toEqual([5, 0, null]);
        expect(naturalCompare(null, '')).toBe(0);
    });

    test('the type option settles what a value is', () => {
        expect(asc(['1.10', '1.9'])).toEqual(['1.10', '1.9']);                 // numbers: 1.1 < 1.9
        expect(asc(['1.10', '1.9'], 'text')).toEqual(['1.9', '1.10']);         // versions
        expect(asc(['2E10', '1ABC', '1E5'], 'text')).toEqual(['1ABC', '1E5', '2E10']);
        expect(parseNumber('2E10')).toBeNull();                                // a structure code, not twenty billion
        expect(asc(['1e3', '5'], 'number')).toEqual(['5', '1e3']);
    });

    test('lists compare by what they show; booleans as 0 and 1', () => {
        expect(asc([['b'], [], ['a', 'z'], ['a']])).toEqual([['a'], ['a', 'z'], ['b'], []]);
        expect(asc([true, false, true])).toEqual([false, true, true]);
    });
});

describe('sortRows', () => {
    const rows = [
        { id: 1, name: 'b', size: 20 }, { id: 2, name: 'A', size: null }, { id: 3, name: 'a', size: 3 }, { id: 4, name: 'B', size: 3 }
    ];
    const columns = { name: (r) => r.name, size: { type: 'number' } };
    const ids = (list) => list.map((r) => r.id);

    test('ties keep the incoming order, ascending and descending', () => {
        expect(ids(sortRows(rows, columns, { column: 'name', direction: 'asc' }))).toEqual([2, 3, 1, 4]);
        expect(ids(sortRows(rows, columns, { column: 'name', direction: 'desc' }))).toEqual([1, 4, 2, 3]);
        expect(ids(sortRows(rows, columns, { column: 'size', direction: 'asc' }))).toEqual([3, 4, 1, 2]);
        expect(ids(sortRows(rows, columns, { column: 'size', direction: 'desc' }))).toEqual([1, 3, 4, 2]);
    });

    test('no sort or an unknown column keeps the order; the input is never changed', () => {
        const before = ids(rows);
        expect(ids(sortRows(rows, columns, null))).toEqual(before);
        expect(ids(sortRows(rows, columns, { column: 'gone', direction: 'asc' }))).toEqual(before);
        expect(ids(sortRows(rows, columns, { column: 'constructor', direction: 'asc' }))).toEqual(before);
        sortRows(rows, columns, { column: 'name', direction: 'asc' });
        expect(ids(rows)).toEqual(before);
        expect(sortRows(undefined, columns, null)).toEqual([]);
    });
});
