// Every date column of core's tables sorts by the real date, never by the text shown (the user's order of 09/12/2026:
// "dates sorting is not working"). Each table's own column definitions are run over rows dated 31/12/2025, 10/11/2026,
// 05/12/2026 and 09/12/2026 at 09:00 and at 14:59, in every form a value can reach a table: the server's ISO text with
// a time zone, a Date, milliseconds, and the text core's own formatters write.
import { sortRows, sortKey, parseDate } from './naturalSort';
import { formatDate, formatDateTime, formatDateShort, formatDateTimeShort, toIsoDate, toIsoDateTime } from '../dates';
import { COLUMNS as FEEDBACK } from '../Feedback';
import { FILE_COLUMNS } from '../FileUploadTab';
import { COLUMNS as BLOCKED } from '../setup/BlockedUserNames';
import { GROUP_COLUMNS } from '../setup/GroupsTab';
import { MACHINE_COLUMNS, newestRemovedFirst } from '../setup/LinuxResources';
import { COLUMNS as TAGS } from '../setup/TagsTab';
import { LOG_COLUMNS } from '../setup/MergeAccounts';
import { USER_COLUMNS } from '../setup/UsersManagement';

// In ascending order (the order the rows must come out in).
const MOMENTS = [
    new Date(2025, 11, 31, 10, 0), new Date(2026, 10, 10, 10, 0), new Date(2026, 11, 5, 10, 0),
    new Date(2026, 11, 9, 9, 0), new Date(2026, 11, 9, 14, 59)
];
const SHUFFLED = [3, 0, 4, 2, 1];
const FORMS = {
    'ISO text with a zone (as the server sends it)': (d) => d.toISOString(),
    'a Date': (d) => d,
    'milliseconds': (d) => d.getTime(),
    'milliseconds as text': (d) => String(d.getTime()),
    'dd/MM/yyyy HH:mm': (d) => formatDateTime(d),
    'dd MMM yyyy HH:mm': (d) => formatDateTimeShort(d),
    'ISO date and time without a zone': (d) => toIsoDateTime(d)
};

// [label, columns, column name, the field of the row that holds the date]
const TABLES = [
    ['Feedback: Sent', FEEDBACK, 'date', 'created_at'],
    ['Files: Uploaded', FILE_COLUMNS, 'uploaded', 'upload_timestamp'],
    ['Blocked user names: Added', BLOCKED, 'added', 'added_at'],
    ['Groups: Last Login', GROUP_COLUMNS, 'lastLogin', 'last_login'],
    ['Groups: Created', GROUP_COLUMNS, 'created', 'created_at'],
    ['Groups: Archived', GROUP_COLUMNS, 'archived', 'archived_at'],
    ['Resources machines: Last read', MACHINE_COLUMNS, 'checked', 'checkedAt'],
    ['Tags: Date created', TAGS, 'created', 'created_at'],
    ['Merge log: When', LOG_COLUMNS, 'when', 'created_at'],
    ['Users: Registered', USER_COLUMNS, 'registered', 'created_at'],
    ['Users: Last login', USER_COLUMNS, 'lastLogin', 'last_login']
];

describe.each(TABLES)('%s', (_label, columns, column, field) => {
    describe.each(Object.entries(FORMS))('%s', (_form, write) => {
        const rows = SHUFFLED.map((i) => ({ id: i, [field]: write(MOMENTS[i]) }));
        test('ascending is oldest first, descending newest first', () => {
            expect(sortRows(rows, columns, { column, direction: 'asc' }).map((r) => r.id)).toEqual([0, 1, 2, 3, 4]);
            expect(sortRows(rows, columns, { column, direction: 'desc' }).map((r) => r.id)).toEqual([4, 3, 2, 1, 0]);
        });
    });
    test('a row with no date is last in both directions', () => {
        const rows = [{ id: 'none', [field]: null }, { id: 1, [field]: MOMENTS[1].toISOString() }, { id: 0, [field]: MOMENTS[0].toISOString() }];
        expect(sortRows(rows, columns, { column, direction: 'asc' }).map((r) => r.id)).toEqual([0, 1, 'none']);
        expect(sortRows(rows, columns, { column, direction: 'desc' }).map((r) => r.id)).toEqual([1, 0, 'none']);
    });
});

test('a date-only text and the same day with a time sort by day, then by time', () => {
    const rows = [{ d: '2026-12-09T14:59:00' }, { d: '2026-12-09' }, { d: '2025-12-31' }, { d: '2026-12-09T09:00:00' }];
    const out = sortRows(rows, { d: { value: (r) => r.d, type: 'date' } }, { column: 'd', direction: 'asc' }).map((r) => r.d);
    expect(out).toEqual(['2025-12-31', '2026-12-09', '2026-12-09T09:00:00', '2026-12-09T14:59:00']);
});

test('the removed machines are listed newest first, an unknown date last', () => {
    const list = SHUFFLED.map((i) => ({ name: `m${i}`, removedAt: MOMENTS[i].toISOString() })).concat([{ name: 'unknown', removedAt: null }]);
    expect(newestRemovedFirst(list).map((m) => m.name)).toEqual(['m4', 'm3', 'm2', 'm1', 'm0', 'unknown']);
});

describe('sortKey reads every date text the formatters write', () => {
    const samples = [
        new Date(2025, 11, 31, 0, 0), new Date(2026, 0, 1, 23, 59), new Date(2026, 1, 28, 9, 5), new Date(2028, 1, 29, 12, 0),
        new Date(2026, 4, 3, 7, 8), new Date(2026, 8, 30, 14, 59), new Date(2026, 11, 9, 9, 0)
    ];
    const writers = { formatDate, formatDateTime, formatDateShort, formatDateTimeShort, toIsoDate, toIsoDateTime };
    test.each(Object.entries(writers))('%s', (_name, write) => {
        for (const d of samples) {
            const text = write(d);
            const key = sortKey(text, 'auto');
            expect(key).not.toBeNull();
            expect(key.kind).toBe(1);                                  // a date, not text or a number
            expect(key.value).toBe(parseDate(text));
            expect(sortKey(text, 'date')).toEqual(key);
            const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
            expect(key.value).toBeGreaterThanOrEqual(day);
            expect(key.value).toBeLessThan(day + 24 * 3600 * 1000 + 3600 * 1000);
        }
    });
    test('and the text sorts in date order in a column with no type given', () => {
        const dates = [new Date(2026, 11, 9, 14, 59), new Date(2025, 11, 31), new Date(2026, 10, 10), new Date(2026, 11, 5), new Date(2026, 11, 9, 9, 0)];
        for (const [name, write] of Object.entries(writers)) {
            if (name === 'formatDate' || name === 'formatDateShort' || name === 'toIsoDate') continue;   // no time: two moments of one day tie
            const out = sortRows(dates.map((d) => ({ t: write(d) })), { t: (r) => r.t }, { column: 't', direction: 'asc' }).map((r) => r.t);
            expect(out).toEqual([...dates].sort((a, b) => a - b).map(write));
        }
    });
});
