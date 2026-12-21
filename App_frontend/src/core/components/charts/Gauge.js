// A half-circle gauge for a percentage (coreApi.Gauge). The caller decides what is high: status colours the arc and
// writes the word, so it is never colour alone. No value draws nothing.
//   label, value, unit ('%' by default; '°C', 'rpm', ...), max (the value that fills the arc: 100 by default; with a unit
//   other than '%' say it), status: 'ok'|'warning'|'critical'|'unknown'|'neutral', limit (%), note, tag
// Several side by side: <div className="mff-gauges">.
import React from 'react';
import { numberText } from './format';

const COLOURS = { ok: 'var(--status-ok)', warning: 'var(--status-warn)', critical: 'var(--status-danger)', unknown: 'var(--ink-muted)', neutral: 'var(--brand)' };
const ARC = 'M 8 52 A 42 42 0 0 1 92 52';

export default function Gauge({ label, value, status = 'neutral', limit, note, tag, unit = '%', max = 100 }) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
    const top = Number.isFinite(Number(max)) && Number(max) > 0 ? Number(max) : 100;
    // a percentage is a whole number; any other unit is written as numberText does (36 °C, 4.2 kRPM...)
    const text = (v) => (unit === '%' ? `${Math.round(Number(v))}%` : numberText(Math.round(Number(v) * 10) / 10, unit));
    const shown = text(value);
    const part = Math.min(100, Math.max(0, (Number(value) / top) * 100));
    const word = status === 'warning' ? 'WARNING' : status === 'critical' ? 'CRITICAL' : '';
    return (
        <div className="mff-gauge" title={`${label || ''} ${shown}`.trim()}>
            <svg viewBox="0 0 100 58" role="img" aria-label={`${label || 'Gauge'}: ${shown}${word ? ` ${word}` : ''}`}>
                <path d={ARC} fill="none" stroke="var(--surface-hover)" strokeWidth="10" />
                <path d={ARC} fill="none" stroke={COLOURS[status] || COLOURS.neutral} strokeWidth="10" pathLength="100" strokeDasharray={`${part} 100`} />
                <text x="50" y="52" textAnchor="middle" fontSize="18" fontWeight="bold" fill="var(--ink)">{shown}</text>
            </svg>
            {label ? <div className="mff-gauge-label">{label}</div> : null}
            {tag ? <span className="mff-chip">{tag}</span> : null}
            {limit !== null && limit !== undefined ? <div className="mff-meta">{`limit ${text(limit)}`}</div> : null}
            {word ? <strong className={status === 'critical' ? 'mff-danger-text' : 'mff-warn-text'}>{word}</strong> : null}
            {note ? <div className="mff-meta">{note}</div> : null}
        </div>
    );
}
