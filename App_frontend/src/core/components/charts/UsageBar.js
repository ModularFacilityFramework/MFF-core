// One bar with its name and its figure (coreApi.UsageBar): a share of a disc or a CPU, or one row of a list of bars.
//   label, value, max (default 100), limit (%, said after the figure), warn, crit (values from which it is a warning /
//   critical; the word is written too), text (instead of "nn%"), colour (as Plot; when neither warn nor crit is reached)
// No value draws nothing.
import React from 'react';
import { colourOf } from '../../screens/colours';

export default function UsageBar({ label, value, max = 100, limit, warn, crit, text, colour }) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
    const n = Number(value);
    const part = Math.min(100, Math.max(0, (n / (Number(max) || 1)) * 100));
    const over = (mark) => mark !== null && mark !== undefined && n >= mark;
    const level = over(crit) ? 'critical' : over(warn) ? 'warning' : '';
    const fill = level === 'critical' ? 'var(--status-danger)' : level === 'warning' ? 'var(--status-warn)' : colour !== undefined ? colourOf(colour) : 'var(--brand)';
    const figure = text !== undefined ? text : `${Math.round(part)}%${limit !== null && limit !== undefined ? ` / limit ${Math.round(limit)}%` : ''}`;
    return (
        <div className="mff-usage" title={typeof label === 'string' ? label : undefined}>
            <span className="mff-usage-label">{label}</span>
            <span className="mff-progress" role="progressbar" aria-label={typeof label === 'string' ? label : 'Use'} aria-valuemin={0} aria-valuemax={Number(max)} aria-valuenow={n}>
                <span style={{ width: `${part}%`, background: fill }} />
            </span>
            <span className="mff-usage-figure">{figure}{level ? <strong className={level === 'critical' ? 'mff-danger-text' : 'mff-warn-text'}> {level.toUpperCase()}</strong> : null}</span>
        </div>
    );
}
