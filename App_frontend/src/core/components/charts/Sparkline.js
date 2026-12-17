// The small trend line (coreApi.Sparkline): one line, no axes, no legend; hovering shows the moment and the value.
//   points  [[time, value]] - time in milliseconds or a date-time text, value null = a gap
//   min, max  fix the scale (e.g. 0 and 100); else the line's own lowest and highest
//   unit ('%', 'B', ...), width, height (px), colour (as Plot), label (name for screen readers)
// No point at all draws an empty box of the same size.
import React, { useState } from 'react';
import { colourOf } from '../../screens/colours';
import { parseDate } from '../../tables/naturalSort';
import { numberText, momentText } from './format';

const at = (v) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : parseDate(String(v)) ?? NaN);

export default function Sparkline({ points, min, max, unit = '', width = 120, height = 32, colour, label = 'Trend' }) {
    const [hover, setHover] = useState(null);
    const all = (points || []).map(([t, v]) => ({ t: at(t), v: v === null || v === undefined || v === '' ? null : Number(v) }))
        .filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
    const known = all.filter((p) => p.v !== null && Number.isFinite(p.v));
    const lo = min ?? Math.min(...known.map((p) => p.v));
    const hi = max ?? Math.max(...known.map((p) => p.v));
    const first = known.length ? known[0].t : 0;
    const last = known.length ? known[known.length - 1].t : 1;
    const sx = (t) => 2 + (last === first ? 0.5 : (t - first) / (last - first)) * (width - 4);
    const sy = (v) => height - 2 - (hi === lo ? 0.5 : (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (height - 4);
    let d = ''; let on = false;
    all.forEach((p) => {
        if (p.v === null || !Number.isFinite(p.v)) { on = false; return; }
        d += `${on ? 'L' : 'M'}${sx(p.t)} ${sy(p.v)} `;
        on = true;
    });
    const move = (e) => {
        if (!known.length) return;
        const rect = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / (rect.width || 1)) * width;
        setHover(known.reduce((best, p) => (Math.abs(sx(p.t) - x) < Math.abs(sx(best.t) - x) ? p : best), known[0]));
    };
    const words = hover ? `${momentText(hover.t)} · ${numberText(hover.v, unit)}` : '';
    return (
        <span className="mff-spark">
            <svg width={width} height={height} role="img" aria-label={label} onMouseMove={move} onMouseLeave={() => setHover(null)}>
                {d ? <path d={d.trim()} fill="none" stroke={colourOf(colour, 0)} strokeWidth="1.5" /> : null}
                {known.length === 1 ? <circle cx={sx(first)} cy={sy(known[0].v)} r="2" fill={colourOf(colour, 0)} /> : null}
                {hover ? <circle cx={sx(hover.t)} cy={sy(hover.v)} r="2.5" fill={colourOf(colour, 0)} /> : null}
            </svg>
            {hover ? <span className="mff-graph-tip" role="status">{words}</span> : null}
        </span>
    );
}
