// The one date and date-time picker (coreApi.ui.DateInput / coreApi.ui.DateTimeInput). It always shows and reads day
// month year. The browser's own <input type="date"> follows the computer's language settings (month first on many), so
// MFF never uses it.
//
//   <DateInput value={date} onChange={setDate} />            date, min, max: "2026-11-30" or ""
//   <DateTimeInput value={when} onChange={setWhen} />        when, min, max: "2026-11-30T14:05" or ""
//
// The values are the ones the browser's own date and datetime-local inputs use, so one replaces the other.
// onChange(value, { text, problem }) is given the value itself, not an event: "" while the box is empty or does not
// hold a date that can be used (not a real date, outside min/max); `problem` then says why. It is called when the value
// changes and on EVERY change of the text while the value is "": value "" with text "" is an emptied box, value "" with
// text is a wrong or half typed date. A box typed into keeps its text while the owner's value stays the same; to empty
// a box whose value is already "", give it a new `key`.
// The box also refuses to be submitted in a form while it has a problem (or is empty and `required`). With `name`, a
// form is sent the value.
// Also: id, title, disabled, readOnly, required, autoFocus, placeholder, className and style (both of the text box, not
// of the calendar button or what is around them), onBlur, aria-label, aria-labelledby, aria-describedby, data-testid.
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { appWidth } from '../userHelp/helpDock';
import {
    MONTHS_SHORT, formatDate, formatDateShort, formatDateTime, parseDisplayDate, parseDisplayDateTime, toIsoDate, toIsoDateTime
} from '../dates';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const TIME = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;

const KINDS = {
    date: { show: formatDate, read: parseDisplayDate, normal: toIsoDate, hint: 'dd/mm/yyyy', wanted: 'Enter a date as dd/mm/yyyy' },
    datetime: { show: formatDateTime, read: parseDisplayDateTime, normal: toIsoDateTime, hint: 'dd/mm/yyyy hh:mm', wanted: 'Enter a date and time as dd/mm/yyyy hh:mm' }
};

// ── calendar days, as "yyyy-mm-dd" (counted in UTC, so a clock change cannot skip or repeat one) ──
const toUtc = (day) => {
    const [y, m, d] = day.split('-').map(Number);
    const date = new Date(Date.UTC(2000, m - 1, d));
    date.setUTCFullYear(y, m - 1, d);
    return date;
};
const fromUtc = (date) => date.toISOString().slice(0, 10);   // storage text: written for the screen by dates.js
const addDays = (day, n) => { const d = toUtc(day); d.setUTCDate(d.getUTCDate() + n); return fromUtc(d); };
const addMonths = (day, n) => {
    const d = toUtc(day);
    const wanted = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + n);
    const last = new Date(d.getTime());
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    d.setUTCDate(Math.min(wanted, last.getUTCDate()));
    return fromUtc(d);
};
const usable = (day) => /^[1-9]\d{3}-/.test(day);   // four-digit years only
// six weeks, Monday first, around the month of `day`
const weeksOf = (day) => {
    const first = `${day.slice(0, 8)}01`;
    const start = addDays(first, -((toUtc(first).getUTCDay() + 6) % 7));
    return Array.from({ length: 6 }, (_, w) => Array.from({ length: 7 }, (__, i) => addDays(start, w * 7 + i)));
};

const boundary = (kind, value, endOfDay) => {
    if (!value) return '';
    const normal = KINDS[kind].normal(value);
    // in a date-time box, a latest day given without a time includes the whole day
    return kind === 'datetime' && endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? `${normal.slice(0, 10)}T23:59` : normal;
};

const button = { border: '1px solid var(--line)', background: 'var(--surface)', borderRadius: 4, cursor: 'pointer', fontSize: 13, color: 'var(--ink)' };

function DateField({
    kind, value = '', onChange, min, max, disabled, readOnly, required, id, name, title, className, style, onBlur, autoFocus,
    placeholder, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy, 'aria-describedby': describedBy, 'data-testid': testId
}) {
    const k = KINDS[kind];
    const current = k.normal(value || '');
    const earliest = boundary(kind, min, false);
    const latest = boundary(kind, max, true);

    const [text, setText] = useState(() => k.show(current));
    const [touched, setTouched] = useState(false);
    const [open, setOpen] = useState(false);
    const [focusDay, setFocusDay] = useState('');
    const [time, setTime] = useState('');
    const [place, setPlace] = useState(null);
    const emitted = useRef(current);   // the value this box and its owner last agreed on
    const wrapper = useRef(null);
    const input = useRef(null);
    const popup = useRef(null);
    const moveFocus = useRef(false);
    const messageId = useId();

    const problemOf = (shown) => {
        if (!shown.trim()) return '';
        const read = k.read(shown);
        if (!read || !usable(read)) return k.wanted;
        if (earliest && read < earliest) return `Enter ${k.show(earliest)} or later`;
        if (latest && read > latest) return `Enter ${k.show(latest)} or earlier`;
        return '';
    };
    const problem = problemOf(text);

    const valueOf = (shown) => (!problemOf(shown) && shown.trim() ? k.read(shown) : '');
    const report = (next, shown) => {
        emitted.current = next;
        if (onChange) onChange(next, { text: shown, problem: problemOf(shown) });
    };
    // min or max changed (a "to" box follows its "from" box): typed text that is now allowed gives its value. A date
    // the owner already holds is never taken away by this; the box says it is outside the limits. This effect stays above
    // the next one: a value the owner changes in the same render must win over the text still in the box.
    useEffect(() => {
        if (current !== emitted.current || emitted.current !== '') return;
        const next = valueOf(text);
        if (next) report(next, text);
    }, [earliest, latest]); // eslint-disable-line react-hooks/exhaustive-deps

    // the owner changed the value: show it
    useEffect(() => {
        if (current === emitted.current) return;
        emitted.current = current;
        setText(k.show(current));
        setTouched(false);
    }, [current, k]);

    useLayoutEffect(() => { if (input.current) input.current.setCustomValidity(problem); }, [problem]);

    // The owner is told when the value changes, and of every change of the text while there is no value: only then can it
    // tell an emptied box ("" with no text) from a wrong or half typed date ("" with text), which must not be saved as empty.
    const type = (shown) => {
        setText(shown);
        const next = valueOf(shown);
        if (next !== emitted.current || next === '') report(next, shown);
    };

    const today = () => toIsoDate(new Date());
    const dayAllowed = (day) => usable(day) && (!earliest || day >= earliest.slice(0, 10)) && (!latest || day <= latest.slice(0, 10));

    const close = (backToBox) => {
        setOpen(false);
        setPlace(null);
        if (backToBox && input.current) input.current.focus();
    };
    const openCalendar = () => {
        if (disabled || readOnly) return;
        const read = k.read(text) || '';
        let start = read ? read.slice(0, 10) : today();
        if (earliest && start < earliest.slice(0, 10)) start = earliest.slice(0, 10);
        if (latest && start > latest.slice(0, 10)) start = latest.slice(0, 10);
        setFocusDay(start);
        setTime(read.length > 10 ? read.slice(11) : '');
        moveFocus.current = true;
        setOpen(true);
    };

    const pick = (day, at = time) => {
        const match = TIME.exec(at);
        const clock = match ? `${match[1].padStart(2, '0')}:${match[2]}` : '00:00';
        if (kind === 'date') {
            type(formatDate(day));
            close(true);
        } else {
            if (!match) setTime(clock);
            type(formatDateTime(`${day}T${clock}`));
        }
    };

    useEffect(() => {
        if (!open) return undefined;
        const outside = (e) => { if (wrapper.current && !wrapper.current.contains(e.target)) close(false); };
        document.addEventListener('mousedown', outside);
        return () => document.removeEventListener('mousedown', outside);
    }, [open]);

    // under the box, or above it when there is no room below; fixed, so a scrolling panel does not cut it off
    useLayoutEffect(() => {
        if (!open) return undefined;
        const position = () => {
            if (!wrapper.current || !popup.current) return;
            const box = wrapper.current.getBoundingClientRect();
            const { offsetWidth: width, offsetHeight: height } = popup.current;
            const below = box.bottom + 4;
            const top = below + height <= window.innerHeight || box.top - height - 4 < 0
                ? Math.max(4, Math.min(below, window.innerHeight - height - 4)) : box.top - height - 4;
            setPlace({ top, left: Math.max(4, Math.min(box.left, appWidth() - width - 4)) });
        };
        position();
        window.addEventListener('resize', position);
        window.addEventListener('scroll', position, true);
        return () => { window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); };
    }, [open]);

    useEffect(() => {
        if (!open || !place || !moveFocus.current || !popup.current) return;
        const target = popup.current.querySelector(`[data-day="${focusDay}"]`);
        if (target) { target.focus(); moveFocus.current = false; }
    }, [open, place, focusDay]);

    const gridKeys = (e) => {
        const steps = { ArrowLeft: () => addDays(focusDay, -1), ArrowRight: () => addDays(focusDay, 1), ArrowUp: () => addDays(focusDay, -7), ArrowDown: () => addDays(focusDay, 7), PageUp: () => addMonths(focusDay, e.shiftKey ? -12 : -1), PageDown: () => addMonths(focusDay, e.shiftKey ? 12 : 1) };
        if (!steps[e.key]) return;
        e.preventDefault();
        const next = steps[e.key]();
        if (!usable(next)) return;
        moveFocus.current = true;
        setFocusDay(next);
    };

    const selected = (k.read(text) || '').slice(0, 10);
    const flagged = touched && !!problem;

    return (
        <span
            ref={wrapper}
            style={{ display: 'inline-block', position: 'relative', verticalAlign: 'top', maxWidth: '100%' }}
            onKeyDown={(e) => { if (open && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } }}
            onBlur={(e) => {
                if (wrapper.current && wrapper.current.contains(e.relatedTarget)) return;
                if (onBlur) onBlur(e);
            }}
        >
            <span style={{ display: 'inline-flex', gap: 4, alignItems: 'stretch', maxWidth: '100%' }}>
                <input
                    ref={input}
                    type="text"
                    id={id}
                    className={className}
                    title={title}
                    value={text}
                    onChange={(e) => type(e.target.value)}
                    onBlur={() => {   // also when Tab goes on to the calendar button: a wrong date is said at once
                        setTouched(true);
                        const read = k.read(text);
                        if (read) setText(k.show(read));   // "3/4/2026" is shown as "03/04/2026"
                    }}
                    onKeyDown={(e) => { if (e.altKey && e.key === 'ArrowDown') { e.preventDefault(); openCalendar(); } }}
                    placeholder={placeholder || k.hint}
                    size={kind === 'date' ? 11 : 17}
                    maxLength={30}
                    autoComplete="off"
                    autoFocus={autoFocus}
                    disabled={disabled}
                    readOnly={readOnly}
                    required={required}
                    aria-label={ariaLabel}
                    aria-labelledby={labelledBy}
                    aria-describedby={[describedBy, flagged ? messageId : ''].filter(Boolean).join(' ') || undefined}
                    aria-invalid={flagged || undefined}
                    data-testid={testId}
                    style={{ minWidth: 0, padding: '6px 8px', border: '1px solid var(--line)', borderRadius: 4, font: 'inherit', ...style, ...(flagged ? { border: '1px solid var(--danger)' } : {}) }}
                />
                <button
                    type="button"
                    onClick={() => (open ? close(true) : openCalendar())}
                    disabled={disabled || readOnly}
                    aria-label="Open the calendar"
                    aria-expanded={open}
                    title="Calendar"
                    style={{ ...button, padding: '0 8px' }}
                >
                    📅
                </button>
            </span>
            {name ? <input type="hidden" name={name} value={!problem && text.trim() ? k.read(text) : ''} disabled={disabled} /> : null}
            {flagged ? <span id={messageId} role="alert" style={{ display: 'block', color: 'var(--danger)', fontSize: 12, marginTop: 2 }}>{problem}</span> : null}
            {open ? (
                <div
                    ref={popup}
                    role="dialog"
                    aria-label="Choose a date"
                    style={{ position: 'fixed', top: place ? place.top : 0, left: place ? place.left : 0, visibility: place ? 'visible' : 'hidden', zIndex: 10000, background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: 6, boxShadow: '0 6px 20px var(--shadow)', padding: 10, width: 256, fontSize: 13, fontWeight: 'normal', textAlign: 'left' }}
                >
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
                        <button type="button" style={button} aria-label="Previous month" onClick={() => { const d = addMonths(focusDay, -1); if (usable(d)) setFocusDay(d); }}>‹</button>
                        <select
                            aria-label="Month"
                            value={Number(focusDay.slice(5, 7))}
                            onChange={(e) => setFocusDay(addMonths(focusDay, Number(e.target.value) - Number(focusDay.slice(5, 7))))}
                            style={{ flex: 1, minWidth: 0 }}
                        >
                            {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                        </select>
                        <input
                            aria-label="Year"
                            type="number"
                            min="1000"
                            max="9999"
                            key={focusDay.slice(0, 4)}
                            defaultValue={focusDay.slice(0, 4)}
                            onChange={(e) => { if (/^[1-9]\d{3}$/.test(e.target.value)) setFocusDay(addMonths(focusDay, 12 * (Number(e.target.value) - Number(focusDay.slice(0, 4))))); }}
                            onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}
                            style={{ width: 62 }}
                        />
                        <button type="button" style={button} aria-label="Next month" onClick={() => { const d = addMonths(focusDay, 1); if (usable(d)) setFocusDay(d); }}>›</button>
                    </div>
                    <div onKeyDown={gridKeys}>
                        <div aria-hidden="true" style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, color: 'var(--ink-muted)', textAlign: 'center' }}>
                            {WEEKDAYS.map((w) => <span key={w}>{w}</span>)}
                        </div>
                        {weeksOf(focusDay).map((week) => (
                            <div key={week[0]} style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, marginTop: 2 }}>
                                {week.map((day) => {
                                    const chosen = day === selected;
                                    const inMonth = day.slice(0, 7) === focusDay.slice(0, 7);
                                    const allowed = dayAllowed(day);
                                    return (
                                        <button
                                            key={day}
                                            type="button"
                                            data-day={day}
                                            tabIndex={day === focusDay ? 0 : -1}
                                            disabled={!allowed}
                                            aria-label={formatDateShort(day)}
                                            aria-pressed={chosen}
                                            onClick={() => { setFocusDay(day); pick(day); }}
                                            style={{ ...button, padding: '4px 0', border: day === today() ? '1px solid var(--brand)' : '1px solid transparent', background: chosen ? 'var(--brand)' : 'transparent', color: chosen ? 'var(--on-chrome)' : (!allowed ? 'var(--ink-muted)' : (inMonth ? 'var(--ink)' : 'var(--ink-muted)')), cursor: allowed ? 'pointer' : 'default' }}
                                        >
                                            {Number(day.slice(8))}
                                        </button>
                                    );
                                })}
                            </div>
                        ))}
                    </div>
                    <div style={{ marginTop: 6, color: 'var(--ink-muted)' }} aria-live="polite">{MONTHS_SHORT[Number(focusDay.slice(5, 7)) - 1]} {focusDay.slice(0, 4)}</div>
                    {kind === 'datetime' ? (
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
                            Time (24 h)
                            <input
                                type="text"
                                value={time}
                                placeholder="hh:mm"
                                maxLength={5}
                                size={6}
                                onChange={(e) => { setTime(e.target.value); if (selected && TIME.test(e.target.value)) pick(selected, e.target.value); }}
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); close(true); } }}
                            />
                        </label>
                    ) : null}
                    <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                        <button
                            type="button"
                            style={{ ...button, padding: '3px 10px' }}
                            disabled={!dayAllowed(today())}
                            onClick={() => {
                                const now = toIsoDateTime(new Date());
                                setFocusDay(now.slice(0, 10));
                                if (kind === 'datetime') setTime(now.slice(11));
                                pick(now.slice(0, 10), now.slice(11));
                            }}
                        >
                            {kind === 'date' ? 'Today' : 'Now'}
                        </button>
                        <button type="button" style={{ ...button, padding: '3px 10px' }} onClick={() => { type(''); setTime(''); if (kind === 'date') close(true); }}>Clear</button>
                        <span style={{ flex: 1 }} />
                        <button type="button" style={{ ...button, padding: '3px 10px' }} onClick={() => close(true)}>Close</button>
                    </div>
                </div>
            ) : null}
        </span>
    );
}

export function DateInput(props) {
    return <DateField {...props} kind="date" />;
}
export function DateTimeInput(props) {
    return <DateField {...props} kind="datetime" />;
}
export default DateInput;
