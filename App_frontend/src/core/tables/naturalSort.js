// Natural sorting for every table, in core and in modules (coreApi.naturalCompare / coreApi.sortRows).
//   numbers by value ("1", "3", "20", "-2.5", "1,200", "£40", "75%")
//   text without regard to case or accents, with numbers inside it by value ("item2" before "item10")
//   dates by date (Date objects, "2026-11-27", "2026-11-27T09:30:00Z", and as shown: "27/11/2026 09:30", "27 Nov 2026")
//   empty values (null, undefined, "", only spaces, NaN, an invalid Date, an empty list) LAST in both directions
//   ties keep the order the rows came in
// In a column that mixes kinds, ascending is: numbers, then dates, then text.

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const PLAIN_NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)$/;
const EXPONENT_NUMBER = /^[+-]?(\d+(\.\d+)?|\.\d+)e[+-]?\d+$/i;   // only for type 'number': "2E10" is also a code
const GROUPED_NUMBER = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
const DAY_FIRST_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

const NUMBER = 0;
const DATE = 1;
const TEXT = 2;

// "£1,200.50", "-£3", "75 %" -> 1200.5, -3, 75; null when it is not a number.
export function parseNumber(text, { exponent = false } = {}) {
    const s = String(text).trim().replace(/^−/, '-')
        .replace(/^([+-]?)\s*[£€$]\s*/, '$1')
        .replace(/\s*%$/, '');
    if (PLAIN_NUMBER.test(s) || (exponent && EXPONENT_NUMBER.test(s))) return Number(s);
    if (GROUPED_NUMBER.test(s)) return Number(s.replace(/,/g, ''));
    return null;
}

// "30 Nov 2026", "30-November-2026"
const NAMED_DATE = /^(\d{1,2})[ -](Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[ -](\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i;
export const MONTHS_SHORT = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
export const monthNumber = (name) => MONTHS_SHORT.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;

export const daysIn = (year, month) => (month === 2
    ? ((year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28)
    : ([4, 6, 9, 11].includes(month) ? 30 : 31));

// The parts as written, or null when they do not make a real date and time (31/02, month 13, 24:00).
function written(year, month, day, hour, minute, second, fraction) {
    const p = {
        year: Number(year), month: Number(month), day: Number(day),
        hour: Number(hour || 0), minute: Number(minute || 0), second: Number(second || 0),
        millisecond: fraction ? Math.floor(Number(fraction) * 1000) : 0,
        hasTime: hour !== undefined
    };
    const real = p.month >= 1 && p.month <= 12 && p.day >= 1 && p.day <= daysIn(p.year, p.month)
        && p.hour < 24 && p.minute < 60 && p.second < 61;
    return real ? p : null;
}

const partsOfMoment = (d) => (Number.isNaN(d.getTime()) ? null : {
    year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
    hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(), millisecond: d.getMilliseconds(), hasTime: true
});

// A local time built from parts. (In the hour a spring clock change skips, this is the hour after.)
function momentOf(p) {
    const d = new Date(2000, p.month - 1, p.day, p.hour, p.minute, p.second, p.millisecond);
    d.setFullYear(p.year, p.month - 1, p.day);
    return d.getTime();
}

// A date text read: { parts } as written, or { moment } for one that names a time zone; null when it is neither.
function readDate(text) {
    const s = String(text).trim();
    let m = ISO_DATE.exec(s);
    if (m) {
        const [, y, mo, d, h, mi, sec, fraction, zone] = m;
        const parts = written(y, mo, d, h, mi, sec, fraction);
        if (!parts) return null;
        if (!zone) return { parts };
        const offset = zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(3).replace(':', '') || '00'}`;
        const moment = Date.parse(`${y}-${mo}-${d}T${h || '00'}:${mi || '00'}:${sec || '00'}${fraction || ''}${offset}`);
        return Number.isNaN(moment) ? null : { moment };
    }
    m = DAY_FIRST_DATE.exec(s);
    if (m) {
        const [, d, mo, y, h, mi, sec] = m;
        const parts = written(y, mo, d, h, mi, sec);
        return parts && { parts };
    }
    m = NAMED_DATE.exec(s);
    if (m) {
        const [, d, name, y, h, mi, sec] = m;
        const parts = written(y, monthNumber(name), d, h, mi, sec);
        return parts && { parts };
    }
    return null;
}

// Milliseconds for an ISO or day-first date text; null when it is neither.
export function parseDate(text) {
    const read = readDate(text);
    if (!read) return null;
    return read.parts ? momentOf(read.parts) : read.moment;
}

// The year, month, day and time a value shows here (dates.js writes them): of a Date, of milliseconds, or of a text
// parseDate reads. A text without a time zone gives what is written in it, never shifted. null when it is no date.
export function dateParts(value) {
    if (value instanceof Date) return partsOfMoment(value);
    if (typeof value === 'number' || typeof value === 'bigint') return partsOfMoment(new Date(Number(value)));
    if (typeof value !== 'string') return null;
    const read = readDate(value);
    if (!read) return null;
    return read.parts ? read.parts : partsOfMoment(new Date(read.moment));
}

// What a value is for sorting: null when empty, else { kind, value }. type: 'auto' (default) | 'text' | 'number' | 'date'.
export function sortKey(raw, type = 'auto') {
    if (raw === null || raw === undefined) return null;
    if (raw instanceof Date) {
        const t = raw.getTime();
        if (Number.isNaN(t)) return null;
        return type === 'text' ? { kind: TEXT, value: raw.toISOString() } : { kind: DATE, value: t };
    }
    if (Array.isArray(raw)) {
        const joined = raw.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').join(', ');
        return joined ? sortKey(joined, type) : null;
    }
    if (typeof raw === 'number' || typeof raw === 'bigint') {
        const n = Number(raw);
        if (Number.isNaN(n)) return null;
        if (type === 'text') return { kind: TEXT, value: String(raw) };
        return { kind: type === 'date' ? DATE : NUMBER, value: n };
    }
    if (typeof raw === 'boolean') return type === 'text' ? { kind: TEXT, value: String(raw) } : { kind: NUMBER, value: raw ? 1 : 0 };
    const text = String(raw).trim();
    if (!text) return null;
    if (type === 'auto' || type === 'number') {
        const n = parseNumber(text, { exponent: type === 'number' });
        if (n !== null) return { kind: NUMBER, value: n };
    }
    // a date column that holds milliseconds as text (a BIGINT the driver gave as a string) is still a moment
    if (type === 'date') {
        const n = parseNumber(text);
        if (n !== null) return { kind: DATE, value: n };
    }
    if (type === 'auto' || type === 'date') {
        const t = parseDate(text);
        if (t !== null) return { kind: DATE, value: t };
    }
    return { kind: TEXT, value: text };
}

function compareKeys(a, b, direction) {
    if (a === null || b === null) {
        if (a === b) return 0;
        return a === null ? 1 : -1;                     // empty last, whatever the direction
    }
    let result;
    if (a.kind !== b.kind) result = a.kind - b.kind;
    else if (a.kind === TEXT) result = collator.compare(a.value, b.value);
    else result = a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
    if (result === 0) return 0;
    return (direction === 'desc' ? -result : result) < 0 ? -1 : 1;
}

// For Array.prototype.sort: naturalCompare(a, b, { direction: 'asc' | 'desc', type }).
export function naturalCompare(a, b, { direction = 'asc', type = 'auto' } = {}) {
    return compareKeys(sortKey(a, type), sortKey(b, type), direction);
}

// A column is: a function (row) => value; or { value: (row) => value, type }; or {} / true for row[columnName].
export function columnDefinition(columns, name) {
    const column = columns && Object.prototype.hasOwnProperty.call(columns, name) ? columns[name] : undefined;
    if (column === undefined || column === null || column === false) return null;
    if (typeof column === 'function') return { value: column, type: 'auto' };
    return {
        value: typeof column.value === 'function' ? column.value : (row) => (row ? row[name] : undefined),
        type: column.type || 'auto'
    };
}

// A NEW array sorted by sort = { column, direction }. With no sort, or a column that does not exist, the rows are
// returned in the order given. Never changes the input; rows that compare equal keep their order.
export function sortRows(rows, columns, sort) {
    const list = Array.from(rows || []);
    const column = sort && sort.column ? columnDefinition(columns, sort.column) : null;
    if (!column) return list;
    return list
        .map((row, index) => ({ row, index, key: sortKey(column.value(row), column.type) }))
        .sort((a, b) => compareKeys(a.key, b.key, sort.direction) || a.index - b.index)
        .map((entry) => entry.row);
}
