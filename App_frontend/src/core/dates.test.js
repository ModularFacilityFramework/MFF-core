// coreApi.dates: day month year, always. The server has the same functions (App_backend/src/core/utils/dates.js): both
// are run on the same cases here.
import * as web from './dates';
import { naturalCompare, parseDate, sortRows } from './tables/naturalSort';

const server = require('../../../App_backend/src/core/utils/dates');
const cases = require('../../../App_backend/tests/dateCases.json');

const FORMATTERS = ['formatDate', 'formatDateTime', 'formatDateShort', 'formatDateTimeShort', 'toIsoDate', 'toIsoDateTime'];

describe('dates are shown day month year', () => {
    test.each(cases.same)('%j', (value, date, dateTime, short) => {
        expect([web.formatDate(value), web.formatDateTime(value), web.formatDateShort(value)]).toEqual([date, dateTime, short]);
    });

    test.each(cases.typed)('typed %j', (text, day, dayAndTime) => {
        expect([web.parseDisplayDate(text), web.parseDisplayDateTime(text)]).toEqual([day, dayAndTime]);
    });

    test('the web app and the server give the same answers', () => {
        const values = [...cases.same.map((c) => c[0]), new Date(2026, 10, 5, 9, 7), 0, 1796000000000, '2026-06-01T12:00:00.123456Z', '2026-12-31T23:30:00-05:00', new Date('x'), {}, []];
        for (const name of FORMATTERS) {
            expect(values.map((v) => web[name](v, 'none'))).toEqual(values.map((v) => server[name](v, 'none')));
        }
        for (const name of ['parseDisplayDate', 'parseDisplayDateTime']) {
            expect(cases.typed.map((c) => web[name](c[0]))).toEqual(cases.typed.map((c) => server[name](c[0])));
        }
        expect(Object.keys(web.dates).sort()).toEqual(Object.keys(server).sort());
    });
});

describe('table sorting reads every format MFF shows as a date', () => {
    const moments = [new Date(2025, 11, 31, 23, 59), new Date(2026, 0, 2, 0, 0), new Date(2026, 1, 10, 8, 30), new Date(2026, 10, 3, 17, 45)];

    test.each(['formatDate', 'formatDateTime', 'formatDateShort', 'formatDateTimeShort'])('%s text sorts by date, not by letters', (name) => {
        const shown = moments.map((m) => web[name](m));
        const mixed = [shown[2], '', shown[0], shown[3], shown[1]];
        for (const type of ['auto', 'date']) {
            const sorted = (direction) => sortRows(mixed, { v: { value: (x) => x, type } }, { column: 'v', direction });
            expect(sorted('asc')).toEqual([...shown, '']);
            expect(sorted('desc')).toEqual([...shown].reverse().concat(''));
        }
    });

    test('different formats in one column compare by date', () => {
        expect(naturalCompare('30 Nov 2026', '01/12/2026')).toBe(-1);
        expect(naturalCompare('2026-12-02', '1 Dec 2026')).toBe(1);
        expect(parseDate('30 Nov 2026 14:05')).toBe(new Date(2026, 10, 30, 14, 5).getTime());
        expect(parseDate('31 Apr 2026')).toBeNull();
        expect(parseDate('3 Maybe 2026')).toBeNull();
    });
});
