// coreApi.dates: day month year, always. The server has the same functions (App_backend/src/core/utils/dates.js): both
// are run on the same cases here.
import * as web from './dates';
import { naturalCompare, parseDate, sortRows } from './tables/naturalSort';

const server = require('../../../App_backend/src/core/utils/dates');
const cases = require('../../../App_backend/tests/dateCases.json');

const FORMATTERS = ['formatDate', 'formatDateTime', 'formatDateShort', 'formatDateTimeShort', 'formatTime', 'formatTimeShort', 'toIsoDate', 'toIsoDateTime'];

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

describe('dates inside a text, as the log viewer shows them', () => {
    const inText = [
        ['2026-11-28 14:20:01', '28/11/2026 14:20:01'],
        ['on 2026/11/28', 'on 28/11/2026'],
        ['20261128-14:20:01 xrdp', '28/11/2026 14:20:01 xrdp'],
        ['28-Nov-2026 14:20:01.123 INFO', '28 Nov 2026 14:20:01.123 INFO'],
        ['Nov 28, 2026', '28 Nov 2026'],
        ['Nov 28 14:20:01 host', '28 Nov 14:20:01 host'],
        ['Sat Nov 28 14:20:01 2026', 'Sat 28 Nov 2026 14:20:01'],
        ['Failed at 2026-12-09.', 'Failed at 09/12/2026.'],
        ['[2026-12-09T14:05] date=2026-12-09', '[09/12/2026 14:05] date=09/12/2026'],
        ['/data/2026-12-09/x run_2026-12-09 a-2026-12-09 app.2026-11-28.log 2026-12-09.tar', '/data/2026-12-09/x run_2026-12-09 a-2026-12-09 app.2026-11-28.log 2026-12-09.tar'],
        ['2026-13-01 and 2026-02-30 are no dates, May 5 times', '2026-13-01 and 2026-02-30 are no dates, May 5 times']
    ];
    test.each(inText)('%j', (from, to) => {
        expect(web.formatDatesInText(from)).toBe(to);
    });

    test('a time that names its zone is shown in local time, without the zone', () => {
        const local = (ms) => { const d = new Date(ms); const t = (n) => String(n).padStart(2, '0'); return `${t(d.getDate())}/${t(d.getMonth() + 1)}/${d.getFullYear()} ${t(d.getHours())}:${t(d.getMinutes())}:${t(d.getSeconds())}`; };
        const at = Date.UTC(2026, 10, 28, 14, 20, 1);
        for (const zone of ['+0000', '+00:00', 'Z']) {
            expect(web.formatDatesInText(`at 2026-11-28T14:20:01${zone} it`)).toBe(`at ${local(at)} it`);
            expect(server.formatDatesInText(`at 2026-11-28T14:20:01${zone} it`)).toBe(`at ${local(at)} it`);
        }
        expect(web.formatDatesInText('2026-11-28T14:20:01.123+0100')).toBe(`${local(at - 3600000)}.123`);
        expect(web.formatDatesInText('2026-11-28T14:20:01')).toBe('28/11/2026 14:20:01');
    });

    test('the server rewrites the same way', () => {
        for (const [from] of inText) expect(server.formatDatesInText(from)).toBe(web.formatDatesInText(from));
        expect(server.formatDatesInText('Nov 28 14:20:01', { year: 2026 })).toBe('28 Nov 2026 14:20:01');
    });

    test('the time of day, with and without seconds', () => {
        const moment = new Date(2026, 10, 5, 9, 7, 8);
        expect([web.formatTime(moment), web.formatTimeShort(moment)]).toEqual(['09:07:08', '09:07']);
        expect([server.formatTime(moment), server.formatTimeShort(moment)]).toEqual(['09:07:08', '09:07']);
        expect(web.formatTime('2026-11-05', 'none')).toBe('none');
        expect(web.formatTimeShort('2026-11-05 14:05')).toBe('14:05');
    });

    test('the year of a line that has none', () => {
        expect(web.formatDatesInText('Nov 28 14:20:01', { year: 2026 })).toBe('28 Nov 2026 14:20:01');
        expect(web.formatDatesInText(null)).toBe('');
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
