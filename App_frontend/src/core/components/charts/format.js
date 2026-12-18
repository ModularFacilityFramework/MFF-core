// How the shared graphs write numbers and times. Dates are day month year (dates.js).
import { formatDate, formatTimeShort, formatDateTime } from '../../dates';

export const DAY = 24 * 3600 * 1000;
const short = (n, digits = 4) => String(Number(Number(n).toPrecision(digits)));
const SCALED = { B: ['B', 'kB', 'MB', 'GB', 'TB', 'PB'], 'bit/s': ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s', 'Tbit/s'] };

// 1500000, 'B' -> "1.5 MB"; 45, '%' -> "45%"; 21, '°C' -> "21 °C"
export function numberText(value, unit = '') {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
    let n = Number(value);
    if (SCALED[unit]) {
        let step = 0;
        while (Math.abs(n) >= 1000 && step < SCALED[unit].length - 1) { n /= 1000; step += 1; }
        return `${short(n)} ${SCALED[unit][step]}`;
    }
    if (unit === '%') return `${short(n)}%`;
    return unit ? `${short(n, 5)} ${unit}` : short(n, 5);
}

export const niceTicks = (min, max, count = 6, whole = false) => {
    if (!(max > min)) return [min];
    const raw = (max - min) / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    let step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
    if (whole) step = Math.max(1, Math.ceil(step));
    const out = [];
    for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) out.push(Number(t.toPrecision(12)));
    return out;
};

const STEPS = [...[1, 2, 5, 10, 15, 30].map((m) => m * 60000), ...[1, 2, 3, 6, 12].map((h) => h * 3600000), ...[1, 2, 7, 14, 30, 61, 91, 182, 365].map((d) => d * DAY)];
const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);

// Ticks of a time axis (milliseconds) in this computer's time, each with its words: the clock while the graph spans two
// days or less (with the date under it where a new day begins), else the date.
export function timeTicks(min, max, count = 6) {
    const span = max - min;
    let step = STEPS.find((s) => s >= span / count) || STEPS[STEPS.length - 1];
    if (span > 2 * DAY) step = Math.max(step, DAY);
    const at = [];
    if (step < DAY) {
        for (let t = midnight(min); t <= max; t += step) if (t >= min) at.push(t);
    } else {
        const d = new Date(midnight(min));
        if (d.getTime() < min) d.setDate(d.getDate() + 1);
        for (; d.getTime() <= max; d.setDate(d.getDate() + Math.round(step / DAY))) at.push(d.getTime());
    }
    let day = midnight(min);
    return at.map((t) => {
        if (span > 2 * DAY) return { at: t, text: formatDate(t) };
        const newDay = midnight(t) !== day;
        day = midnight(t);
        return { at: t, text: formatTimeShort(t), under: newDay ? formatDate(t) : '' };
    });
}

export const momentText = (ms) => formatDateTime(ms);
