// Every date MFF shows is day month year (the user's order of 30/11/2026): dd/MM/yyyy, dd/MM/yyyy HH:mm or
// dd MMM yyyy. Never year first, never month first, never a locale's own format. These are the server's functions for
// e-mails, exports and messages (coreApi.dates in a module's backend). They are the same as the web app's
// (App_frontend/src/core/dates.js and the date reading in tables/naturalSort.js); App_backend/tests/dates.test.js and
// the web app's dates.test.js hold the two to the same answers. ISO text is for storage and APIs only.
// A moment (a Date from the database, or text with a time zone) is shown in the server's time zone; text without a
// zone is shown as written. Anything that is not a date gives `empty` ('' unless asked), never the raw value.
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
const DAY_FIRST_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

// "30 Nov 2026", "30-November-2026"
const NAMED_DATE = /^(\d{1,2})[ -](Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?[ -](\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/i;
const MONTHS_SHORT = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const monthNumber = (name) => MONTHS_SHORT.findIndex((m) => m.toLowerCase() === name.slice(0, 3).toLowerCase()) + 1;

const daysIn = (year, month) => (month === 2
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
function parseDate(text) {
    const read = readDate(text);
    if (!read) return null;
    return read.parts ? momentOf(read.parts) : read.moment;
}

// The year, month, day and time a value shows here (dates.js writes them): of a Date, of milliseconds, or of a text
// parseDate reads. A text without a time zone gives what is written in it, never shifted. null when it is no date.
function dateParts(value) {
    if (value instanceof Date) return partsOfMoment(value);
    if (typeof value === 'number' || typeof value === 'bigint') return partsOfMoment(new Date(Number(value)));
    if (typeof value !== 'string') return null;
    const read = readDate(value);
    if (!read) return null;
    return read.parts ? read.parts : partsOfMoment(new Date(read.moment));
}

const two = (n) => String(n).padStart(2, '0');
const four = (n) => String(n).padStart(4, '0');

const day = (p) => `${two(p.day)}/${two(p.month)}/${four(p.year)}`;
const shortDay = (p) => `${two(p.day)} ${MONTHS_SHORT[p.month - 1]} ${four(p.year)}`;
const clock = (p) => `${two(p.hour)}:${two(p.minute)}`;
const iso = (p) => `${four(p.year)}-${two(p.month)}-${two(p.day)}`;

const show = (value, empty, write) => {
    const parts = dateParts(value);
    return parts ? write(parts) : empty;
};

// "30/11/2026"
const formatDate = (value, empty = '') => show(value, empty, day);
// "30/11/2026 14:05"; a value that has no time ("2026-11-30") stays a date: no 00:00 is made up
const formatDateTime = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? `${day(p)} ${clock(p)}` : day(p)));
// "30 Nov 2026"
const formatDateShort = (value, empty = '') => show(value, empty, shortDay);
// "30 Nov 2026 14:05"
const formatDateTimeShort = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? `${shortDay(p)} ${clock(p)}` : shortDay(p)));

// For storage and APIs, never for the screen: the calendar day ("2026-11-30") and day and time ("2026-11-30T14:05") as
// this computer reads the value. Use these instead of toISOString(), which gives the day in UTC.
const toIsoDate = (value) => show(value, '', iso);
const toIsoDateTime = (value) => show(value, '', (p) => `${iso(p)}T${clock(p)}`);

// What a person types, day first: "30/11/2026", "3/4/2026", "30-11-2026", "30.11.2026", "30 Nov 2026", each with an
// optional time "14:05". The year has four digits. Year first and anything that is not a real date give null.
const TYPED = /^(\d{1,2})(?:\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*|[\s-]+([A-Za-z]{3,9})\.?[\s-]+)(\d{4})(?:,?\s+(\d{1,2})[:.](\d{2}))?$/;
function readTyped(text) {
    const m = TYPED.exec(String(text === null || text === undefined ? '' : text).trim());
    if (!m) return null;
    const [, d, number, name, y, h, mi] = m;
    const time = h === undefined ? '' : ` ${h}:${mi}`;
    const parts = dateParts(name === undefined ? `${d}/${number}/${y}${time}` : `${d} ${name} ${y}${time}`);
    return parts ? { ...parts, hasTime: h !== undefined } : null;
}
// -> "2026-11-30", or null (also when a time was typed)
const parseDisplayDate = (text) => {
    const p = readTyped(text);
    return p && !p.hasTime ? iso(p) : null;
};
// -> "2026-11-30T14:05", or null (the time is required)
const parseDisplayDateTime = (text) => {
    const p = readTyped(text);
    return p && p.hasTime ? `${iso(p)}T${clock(p)}` : null;
};

module.exports = Object.freeze({
    formatDate, formatDateTime, formatDateShort, formatDateTimeShort,
    toIsoDate, toIsoDateTime, parseDisplayDate, parseDisplayDateTime, MONTHS_SHORT
});
