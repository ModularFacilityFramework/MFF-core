// Strips of bars over the same items (coreApi.BarStrips): one strip per measure, each with its own scale because they
// are not comparable. Pointing at an item lights it in every strip and lists its figures; a click or Enter opens it.
//   items     [{ key, name, colour, faded, mark }]   left to right. colour as Plot; faded: drawn pale; mark: a short
//                                                    sign under the bars (e.g. '!')
//   strips    [{ key, label, values: [one per item, null = none], max, digits, line }]   max: top of the scale (grows
//                                                    to hold a larger value); line: a dashed threshold
//   selected  the key of the item that is open (its column is washed)
//   onOpen(key), stripHeight (px), label (name for screen readers), empty
import React, { useEffect, useRef, useState } from 'react';
import { colourOf } from '../../screens/colours';

const LEFT = 40; const TITLE = 18; const GAP = 14; const NAMES = 74;
const figure = (v, digits = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '-' : Number(v).toFixed(digits));
const barPath = (x, width, top, base) => {
    const r = Math.min(4, width / 2, base - top);
    return `M${x},${base}V${top + r}Q${x},${top} ${x + r},${top}H${x + width - r}Q${x + width},${top} ${x + width},${top + r}V${base}Z`;
};

export default function BarStrips({ items = [], strips = [], selected, onOpen, stripHeight = 86, label = 'Figures by item', empty = 'Nothing to draw.' }) {
    const [over, setOver] = useState(null);
    const [room, setRoom] = useState(900);
    const box = useRef(null);
    useEffect(() => {
        const el = box.current;
        if (!el) return undefined;
        const measure = () => setRoom(el.clientWidth || 900);
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, []);

    const slot = items.length ? Math.max(14, Math.min(46, Math.floor((room - LEFT - 8) / items.length))) : 46;
    const bar = Math.max(4, Math.min(24, slot - 4));
    const width = LEFT + slot * items.length + 8;
    const height = strips.length * (TITLE + stripHeight + GAP) + NAMES;
    const pointed = items.findIndex((i) => i.key === over);
    const open = items.findIndex((i) => i.key === selected);
    const words = (i) => strips.map((s) => `${s.label}: ${figure(s.values[i], s.digits)}`);
    return (
        <div ref={box} className="mff-graph">
            {!items.length || !strips.length ? <div className="mff-empty">{empty}</div> : (
                <div style={{ overflowX: 'auto' }}>
                    <svg width={width} height={height} role="group" aria-label={label} style={{ display: 'block', fontSize: 11 }}>
                        {open >= 0 && <rect data-testid="strip-selected" x={LEFT + open * slot} y="0" width={slot} height={height - NAMES} fill="var(--brand)" opacity="0.14" />}
                        {pointed >= 0 && <rect x={LEFT + pointed * slot} y="0" width={slot} height={height - NAMES} fill="var(--ink)" opacity="0.08" />}
                        {strips.map((strip, row) => {
                            const base = row * (TITLE + stripHeight + GAP) + TITLE + stripHeight;
                            const max = Math.max(strip.max || 0, ...strip.values.map((v) => Number(v) || 0)) || 1;
                            const up = (v) => (Math.max(0, v) / max) * stripHeight;
                            return (
                                <g key={strip.key}>
                                    <text x={LEFT} y={base - stripHeight - 6} fill="var(--ink)" fontWeight="600">{strip.label}</text>
                                    {[0, 0.5, 1].map((part) => (
                                        <g key={part}>
                                            <line x1={LEFT} x2={width - 8} y1={base - part * stripHeight} y2={base - part * stripHeight} stroke="var(--line)" />
                                            <text x={LEFT - 6} y={base - part * stripHeight + 4} textAnchor="end" fill="var(--ink-muted)">{Number((max * part).toFixed(1))}</text>
                                        </g>
                                    ))}
                                    {items.map((item, i) => {
                                        const value = strip.values[i];
                                        if (value === null || value === undefined) return null;
                                        // a zero still shows as a sliver, so it is not read as missing
                                        return <path key={item.key} d={barPath(LEFT + i * slot + (slot - bar) / 2, bar, base - Math.max(1.5, up(value)), base)} fill={colourOf(item.colour, 0)} opacity={item.faded ? 0.4 : 1} />;
                                    })}
                                    {strip.line !== undefined && strip.line !== null ? <line x1={LEFT} x2={width - 8} y1={base - up(strip.line)} y2={base - up(strip.line)} stroke="var(--accent)" strokeWidth="2" strokeDasharray="4 3" /> : null}
                                </g>
                            );
                        })}
                        {items.map((item, i) => {
                            const x = LEFT + i * slot + slot / 2;
                            const y = height - NAMES + 6;
                            return (
                                <g key={item.key}>
                                    {item.mark ? <text x={x} y={y + 2} textAnchor="middle" fill="var(--ink)" fontWeight="bold">{item.mark}</text> : null}
                                    <text transform={`translate(${x},${y + (item.mark ? 10 : 0)}) rotate(-60)`} textAnchor="end" fill="var(--ink-muted)">{String(item.name).slice(0, 14)}</text>
                                    <rect x={LEFT + i * slot} y="0" width={slot} height={height} fill="transparent" style={onOpen ? { cursor: 'pointer' } : undefined}
                                        tabIndex={onOpen ? 0 : undefined} role={onOpen ? 'button' : 'img'} aria-label={`${item.name}: ${words(i).join(', ')}`}
                                        onClick={onOpen ? () => onOpen(item.key) : undefined}
                                        onKeyDown={onOpen ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(item.key); } } : undefined}
                                        onMouseEnter={() => setOver(item.key)} onMouseLeave={() => setOver(null)}
                                        onFocus={() => setOver(item.key)} onBlur={() => setOver(null)} />
                                </g>
                            );
                        })}
                    </svg>
                </div>
            )}
            {pointed >= 0 && (
                <div className="mff-graph-tip" role="status" style={{ top: 0, right: 0 }}>
                    <strong>{items[pointed].name}</strong>
                    {words(pointed).map((w) => <div key={w}>{w}</div>)}
                </div>
            )}
        </div>
    );
}
