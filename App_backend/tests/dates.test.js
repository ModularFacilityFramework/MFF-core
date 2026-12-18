// The server's date formatter (src/core/utils/dates.js): day month year, always. The web app's dates.test.js reads the
// same cases (dateCases.json) and compares the two formatters answer by answer.
const dates = require('../src/core/utils/dates');
const cases = require('./dateCases.json');

describe('dates are shown day month year', () => {
    test.each(cases.same)('%j', (value, date, dateTime, short) => {
        expect([dates.formatDate(value), dates.formatDateTime(value), dates.formatDateShort(value)]).toEqual([date, dateTime, short]);
    });

    test('a Date, milliseconds, and text naming a time zone are shown in this computer\'s time', () => {
        const moment = new Date(2026, 10, 5, 9, 7, 8);
        for (const value of [moment, moment.getTime(), BigInt(moment.getTime()), moment.toISOString()]) {
            expect(dates.formatDateTime(value)).toBe('05/11/2026 09:07');
            expect(dates.formatDateTimeShort(value)).toBe('05 Nov 2026 09:07');
            expect(dates.toIsoDateTime(value)).toBe('2026-11-05T09:07');
            expect(dates.toIsoDate(value)).toBe('2026-11-05');
        }
        expect(dates.formatDateTime('2026-06-01T12:00:00.123456+02:00')).toBe(dates.formatDateTime(new Date(Date.UTC(2026, 5, 1, 10, 0))));
        expect(dates.formatDate(new Date('nonsense'), 'never')).toBe('never');
        expect(dates.formatDateTime(undefined, '-')).toBe('-');
    });

    test.each(cases.typed)('typed %j', (text, day, dayAndTime) => {
        expect([dates.parseDisplayDate(text), dates.parseDisplayDateTime(text)]).toEqual([day, dayAndTime]);
    });
});

describe('the time of day and the text rewriter', () => {
    test('formatTime gives HH:mm:ss, formatTimeShort HH:mm, and a date alone gives empty', () => {
        const moment = new Date(2026, 10, 5, 9, 7, 8);
        expect([dates.formatTime(moment), dates.formatTimeShort(moment)]).toEqual(['09:07:08', '09:07']);
        expect(dates.formatTime('2026-11-05', 'none')).toBe('none');
        expect(dates.formatTimeShort('nonsense', '-')).toBe('-');
    });

    test('formatDatesInText writes the dates in a text day first and leaves the times', () => {
        const t = (n) => String(n).padStart(2, '0');
        const local = new Date(Date.UTC(2026, 10, 28, 14, 20, 1));
        const shown = `${t(local.getDate())}/${t(local.getMonth() + 1)}/${local.getFullYear()} ${t(local.getHours())}:${t(local.getMinutes())}:${t(local.getSeconds())}`;
        for (const zone of ['+0000', '+00:00', 'Z']) expect(dates.formatDatesInText(`at 2026-11-28T14:20:01${zone} it`)).toBe(`at ${shown} it`);
        expect(dates.formatDatesInText('at 2026-11-28 14:20:01.123 it')).toBe('at 28/11/2026 14:20:01.123 it');
        expect(dates.formatDatesInText('Nov 28 14:20:01', { year: 2026 })).toBe('28 Nov 2026 14:20:01');
        expect(dates.formatDatesInText('/data/2026-12-09/x')).toBe('/data/2026-12-09/x');
        expect(dates.formatDatesInText(null)).toBe('');
    });
});

describe('what core\'s server writes for people', () => {
    test('the ticket e-mails give the date day first', () => {
        const { createEmailTemplate } = require('../src/core/templates/emailTemplates');
        const data = { userName: 'A', userEmail: 'a@example.test', ticketId: 1, ticketTitle: 't', ticketCategory: 'c', ticketPriority: 'low', ticketStatus: 'open', ticketDescription: 'd', facilityName: 'f', createdDate: new Date(2026, 10, 5, 9, 7) };
        for (const type of ['ticket_created_user', 'ticket_created_staff']) {
            expect(createEmailTemplate(type, data)).toContain('<strong>Created:</strong> 05/11/2026 09:07</p>');
        }
    });

    test('the service token list', () => {
        const source = require('fs').readFileSync(require('path').join(__dirname, '..', 'install', 'service-token.js'), 'utf8');
        expect(source).toMatch(/formatDateTime\(r\.created_at\), formatDateTime\(r\.expires_at, 'never'\), formatDateTime\(r\.last_used_at, 'never'\)/);
    });
});
