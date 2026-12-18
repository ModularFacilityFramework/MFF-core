// Every date MFF shows is day month year (the user's order of 30/11/2026): dd/MM/yyyy, dd/MM/yyyy HH:mm or
// dd MMM yyyy. Never year first, never month first, never the browser's own format. This file is the one formatter for
// screens (coreApi.dates); the server has the same functions in App_backend/src/core/utils/dates.js, and a test holds
// the two to the same answers. ISO text is for storage and APIs only.
//
// What is read (by naturalSort.parseDate, which table sorting uses too):
//   a Date, or milliseconds
//   ISO with a zone ("2026-11-30T14:05:00Z", "+01:00"): that moment, shown in this computer's time
//   ISO without one ("2026-11-30 14:05"), and day-first text: shown as written, never shifted
//   a date alone ("2026-11-30"): that calendar day wherever it is read
// Anything else, and an empty value, gives `empty` ('' unless asked): a raw value is never shown instead.
import { MONTHS_SHORT, dateParts, daysIn, monthNumber } from './tables/naturalSort';

export { MONTHS_SHORT };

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
export const formatDate = (value, empty = '') => show(value, empty, day);
// "30/11/2026 14:05"; a value that has no time ("2026-11-30") stays a date: no 00:00 is made up
export const formatDateTime = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? `${day(p)} ${clock(p)}` : day(p)));
// "30 Nov 2026"
export const formatDateShort = (value, empty = '') => show(value, empty, shortDay);
// "30 Nov 2026 14:05"
export const formatDateTimeShort = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? `${shortDay(p)} ${clock(p)}` : shortDay(p)));

// The time of day alone: formatTime "14:05:09", formatTimeShort "14:05". A value that has no time gives `empty`.
export const formatTime = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? `${clock(p)}:${two(p.second)}` : empty));
export const formatTimeShort = (value, empty = '') => show(value, empty, (p) => (p.hasTime ? clock(p) : empty));

// The dates inside a text (a log, an error message) written day first; a time without a zone stays exactly as written.
//   "2026-11-28T14:20:01.123+0100" -> "28/11/2026 13:20:01.123" (a time with a zone is shown in local time, here UTC; no zone: as written)
//   "2026/11/28" -> "28/11/2026"
//   "20261128-14:20:01" -> "28/11/2026 14:20:01"                          "Nov 28, 2026" -> "28 Nov 2026"
//   "28-Nov-2026 14:20:01" -> "28 Nov 2026 14:20:01"
//   "Nov 28 14:20:01 2026" -> "28 Nov 2026 14:20:01"; without a year -> "28 Nov 14:20:01", or with options.year
// Left alone: a date that is part of a file name or path, and one that does not exist.
const MON = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const IN_TEXT = new RegExp([
    '(\\d{4})([-/])(\\d{2})\\2(\\d{2})(?:[T ](\\d{2}:\\d{2}(?::\\d{2}(?:[.,]\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?))?',   // 1-5
    '(\\d{4})(\\d{2})(\\d{2})-(\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?)',                                                    // 6-9
    `(\\d{2})-${MON}-(\\d{4})`,                                                                                       // 10-12
    `${MON} +(\\d{1,2}) (\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?)(?: (\\d{4})(?!\\d))?`,                                       // 13-16
    `${MON}[a-z]* (\\d{1,2}),? (\\d{4})`                                                                              // 17-19
].join('|'), 'g');
// A time that names its zone ("14:20:01+0000", "14:05Z") is shown as formatDateTime shows a moment: in this computer's
// time, without the zone, and the date may change with it. null where there is no zone (the text stays as written).
const ZONED_TIME = /^(\d{2}):(\d{2})(?::(\d{2})([.,]\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const inLocalTime = (y, mo, d, time) => {
    const m = time ? ZONED_TIME.exec(time) : null;
    if (!m) return null;
    const [, h, mi, sec, fraction, zone] = m;
    const offset = zone === 'Z' || zone.length === 6 ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
    const moment = new Date(Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec || '00'}${offset}`));
    if (Number.isNaN(moment.getTime())) return null;
    return `${two(moment.getDate())}/${two(moment.getMonth() + 1)}/${four(moment.getFullYear())} ${two(moment.getHours())}:${two(moment.getMinutes())}${sec !== undefined ? `:${two(moment.getSeconds())}` : ''}${fraction || ''}`;
};
const PART_OF_NAME_BEFORE = /[A-Za-z0-9_./\\-]$/;
const PART_OF_NAME_AFTER = /^(?:[A-Za-z0-9_/\\]|[.-][A-Za-z0-9])/;
const exists = (year, month, d) => month >= 1 && month <= 12 && d >= 1 && d <= daysIn(year, month);
export const formatDatesInText = (text, options = {}) => {
    if (text === null || text === undefined) return '';
    return String(text).replace(IN_TEXT, (...found) => {
        const [match, y, , mo, d, time, cy, cmo, cd, ctime, td, tm, ty, sm, sd, stime, sy, mm, md, myear] = found;
        const at = found[20];
        const all = found[21];
        if (PART_OF_NAME_BEFORE.test(all.slice(0, at)) || PART_OF_NAME_AFTER.test(all.slice(at + match.length))) return match;
        const and = (t) => (t ? ` ${t}` : '');
        const named = (year, name, number) => {
            const month = monthNumber(name);
            // a text without a year: any day the month can have
            return exists(year === undefined ? 2000 : Number(year), month, Number(number))
                ? `${two(number)} ${MONTHS_SHORT[month - 1]}${year === undefined ? '' : ` ${year}`}` : null;
        };
        if (y !== undefined) return exists(Number(y), Number(mo), Number(d)) ? (inLocalTime(y, mo, d, time) || `${d}/${mo}/${y}${and(time)}`) : match;
        if (cy !== undefined) return exists(Number(cy), Number(cmo), Number(cd)) ? `${cd}/${cmo}/${cy}${and(ctime)}` : match;
        if (td !== undefined) return named(ty, tm, td) || match;
        if (sm !== undefined) {
            const year = sy !== undefined ? sy : (options.year ? String(options.year) : undefined);
            const out = named(year, sm, sd);
            return out ? `${out}${and(stime)}` : match;
        }
        return named(myear, mm, md) || match;
    });
};

// For storage and APIs, never for the screen: the calendar day ("2026-11-30") and day and time ("2026-11-30T14:05") as
// this computer reads the value. Use these instead of toISOString(), which gives the day in UTC.
export const toIsoDate = (value) => show(value, '', iso);
export const toIsoDateTime = (value) => show(value, '', (p) => `${iso(p)}T${clock(p)}`);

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
export const parseDisplayDate = (text) => {
    const p = readTyped(text);
    return p && !p.hasTime ? iso(p) : null;
};
// -> "2026-11-30T14:05", or null (the time is required)
export const parseDisplayDateTime = (text) => {
    const p = readTyped(text);
    return p && p.hasTime ? `${iso(p)}T${clock(p)}` : null;
};

export const dates = Object.freeze({
    formatDate, formatDateTime, formatDateShort, formatDateTimeShort, formatTime, formatTimeShort, formatDatesInText,
    toIsoDate, toIsoDateTime, parseDisplayDate, parseDisplayDateTime, MONTHS_SHORT
});
export default dates;
