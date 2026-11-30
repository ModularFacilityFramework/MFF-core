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
import { MONTHS_SHORT, dateParts } from './tables/naturalSort';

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
    formatDate, formatDateTime, formatDateShort, formatDateTimeShort,
    toIsoDate, toIsoDateTime, parseDisplayDate, parseDisplayDateTime, MONTHS_SHORT
});
export default dates;
