// THE line, scatter, bar and step graph of MFF (coreApi.Plot). The pie is DrillDownPie. Core's screens built from a
// program's .ui files draw with this same component. Plain SVG, theme chart colours.
//
//   series   [{ name, kind: 'line'|'scatter'|'bar'|'step', x: [], y: [], err, colour, marker: 'cross', dash, labels }]
//              y null or '' = a gap in a line. colour: 0-9 (chart colour) or 'brand'|'ok'|'warn'|'danger'|'muted'.
//              dash: true or an SVG dash pattern, to tell lines apart without colour. labels: hover words per point.
//   x        { label, type: 'number'|'date'|'time'|'category', min, max, scale: 'log' }
//              time: milliseconds or a date-time text, shown in this computer's time. category: the names themselves.
//   y        { label, min, max, scale: 'log', unit: ''|'B'|'bit/s'|'%'|'°C'|..., zero, whole }
//              zero: from 0. whole: whole numbers only. unit '%' is 0 to 100 unless min/max say otherwise.
//   lines    [{ axis: 'x'|'y', value, label, colour }]   a dashed line, e.g. a cut-off in a histogram of bars
//   title, legend (false: none), label (name for screen readers), empty (words shown when there is no point)
//   height   px: then the graph takes the width it is given and keeps this height; without, it fills its box
//   zoom     false: no zoom. Else the wheel zooms, dragging moves, a double click shows everything again.
//   onPointClick({ series, index, x, y, name })
// Hover shows the value of the point under the pointer; on a time axis, the moment and every line's value there.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { colourOf } from '../../screens/colours';
import { formatDate } from '../../dates';
import { parseDate } from '../../tables/naturalSort';
import { niceTicks, numberText, timeTicks, momentText, DAY } from './format';

let made = 0;
const DASHES = ['', '6 3', '2 3', '8 3 2 3', '12 4', '4 2 1 2 1 2', '1 4', '10 2 2 2'];
const missing = (v) => v === null || v === undefined || v === '';
const moment = (v) => {
    if (v instanceof Date) return v.getTime();
    if (typeof v === 'number') return v;
    const read = parseDate(String(v));
    return read === null ? Date.parse(v) : read;
};

// the width the graph is given, when it has a height of its own
function useWidth(ref, wanted, fallback) {
    const [width, setWidth] = useState(fallback);
    useEffect(() => {
        const el = ref.current;
        if (!wanted || !el) return undefined;
        const measure = () => setWidth(el.clientWidth || fallback);
        measure();
        if (typeof ResizeObserver === 'undefined') return undefined;
        const watch = new ResizeObserver(measure);
        watch.observe(el);
        return () => watch.disconnect();
    }, [ref, wanted, fallback]);
    return wanted ? width : fallback;
}

export default function Plot({ title, x, y, series: given, lines: marks, legend, label, empty, height, zoom: zooms = true, onPointClick }) {
    const [zoom, setZoom] = useState(null);     // { x: [min, max], y: [min, max] } or null for everything
    const [tip, setTip] = useState(null);
    const [clip] = useState(() => `mffPlot${made += 1}`);
    const svg = useRef(null);
    const box = useRef(null);
    const dragging = useRef(null);
    const dragged = useRef(false);

    const model = useMemo(() => {
        const list = Array.isArray(given) ? given : [];
        const xType = (x && x.type) || 'number';
        const logX = x && x.scale === 'log';
        const logY = y && y.scale === 'log';
        const unit = (y && y.unit) || '';
        const names = xType === 'category' ? [...new Set(list.flatMap((s) => s.x || []).map(String))] : [];
        const asX = (v) => {
            if (xType === 'category') return names.indexOf(String(v));
            const n = xType === 'date' ? Date.parse(v) : xType === 'time' ? moment(v) : Number(v);
            return logX ? Math.log10(n) : n;
        };
        const asY = (v) => { const n = Number(v); return logY ? Math.log10(n) : n; };
        const series = list.map((s, i) => {
            const all = (s.x || []).map((v, k) => {
                const raw = (s.y || [])[k];
                return { x: asX(v), y: missing(raw) ? null : asY(raw), index: k, rawX: v, rawY: raw, err: s.err ? Number(Array.isArray(s.err) ? s.err[k] : s.err) : null };
            }).filter((p) => Number.isFinite(p.x) && (p.y === null || Number.isFinite(p.y)));
            return {
                ...s, colourCss: colourOf(s.colour, i), dashed: s.dash === true ? DASHES[i % DASHES.length] : (s.dash || ''),
                all, points: all.filter((p) => p.y !== null)
            };
        });
        const points = series.flatMap((s) => s.points);
        const lines = (marks || []).map((l) => ({ ...l, value: l.axis === 'x' ? asX(l.value) : asY(l.value), colourCss: colourOf(l.colour, 3) }));
        let xs = points.map((p) => p.x); let ys = points.flatMap((p) => [p.y - (p.err || 0), p.y + (p.err || 0)]);
        lines.forEach((l) => (l.axis === 'x' ? xs.push(l.value) : ys.push(l.value)));
        if (list.some((s) => s.kind === 'bar')) ys.push(0);
        if (!xs.length) xs = [0, 1];
        if (!ys.length) ys = [0, 1];
        const pad = (lo, hi) => (hi === lo ? [lo - 1, hi + 1] : [lo - (hi - lo) * 0.04, hi + (hi - lo) * 0.04]);
        const set = (axis, key, as) => (axis && axis[key] !== null && axis[key] !== undefined ? as(axis[key]) : null);
        const fromZero = !logY && y && (y.zero || y.unit === 'B' || y.unit === 'bit/s' || y.unit === '%');
        let xr = pad(set(x, 'min', asX) ?? Math.min(...xs), set(x, 'max', asX) ?? Math.max(...xs));
        if (xType === 'category') xr = [-0.5, Math.max(1, names.length) - 0.5];
        let yr = pad(set(y, 'min', asY) ?? Math.min(...ys), set(y, 'max', asY) ?? Math.max(...ys));
        if (fromZero || (y && y.whole)) {
            let low = set(y, 'min', asY) ?? (fromZero ? 0 : Math.floor(Math.min(...ys)));
            let high = set(y, 'max', asY) ?? (unit === '%' ? 100 : Math.max(...ys) * 1.1);
            if (!(high > low)) high = low + 1;
            if (y.whole) { const ticks = niceTicks(low, high, 5, true); const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1; high = Math.ceil(high / step) * step; }
            yr = [low, high];
        }
        const allLines = series.length > 0 && series.every((s) => s.kind === 'line' || s.kind === 'step' || !s.kind);
        return { series, lines, names, xType, logX, logY, unit, xr, yr, byMoment: xType === 'time' && allLines, count: points.length };
    }, [given, x, y, marks]);

    const own = !!height;
    const W = useWidth(box, own, 600);
    const H = own ? Number(height) : 320;
    const edge = { left: model.unit ? 72 : 54, right: 14, top: 12, bottom: model.xType === 'category' ? 52 : 38 };

    if (empty && !model.count) return <div className="mff-empty">{empty}</div>;
    const xr = zoom ? zoom.x : model.xr;
    const yr = zoom ? zoom.y : model.yr;
    const sx = (v) => edge.left + ((v - xr[0]) / (xr[1] - xr[0] || 1)) * (W - edge.left - edge.right);
    const sy = (v) => H - edge.bottom - ((v - yr[0]) / (yr[1] - yr[0] || 1)) * (H - edge.top - edge.bottom);
    const realX = (v) => (model.logX ? 10 ** v : v);
    const showX = (v) => {
        if (model.xType === 'category') return model.names[v] || '';
        if (model.xType === 'date') return formatDate(new Date(realX(v)).toISOString());
        if (model.xType === 'time') return momentText(v);
        return String(Number(realX(v).toPrecision(5)));
    };
    const showY = (v) => numberText(model.logY ? 10 ** v : v, model.unit);

    const fromEvent = (e) => {
        const rect = svg.current.getBoundingClientRect();
        return { fx: (e.clientX - rect.left) / (rect.width || 1), fy: (e.clientY - rect.top) / (rect.height || 1), rect };
    };
    // the point nearest to the pointer; on a time axis, the nearest moment
    const nearest = (fx, fy) => {
        let best = null;
        model.series.forEach((s, i) => s.points.forEach((p) => {
            const across = Math.abs(sx(p.x) / W - fx);
            const down = Math.abs(sy(p.y) / H - fy);
            const dist = model.byMoment ? across + down * 1e-3 : Math.hypot(across, down);
            if ((model.byMoment || dist < 0.03 || (s.kind === 'bar' && across < 0.02)) && (!best || dist < best.dist)) best = { dist, p, s, i };
        }));
        return best;
    };
    const onWheel = (e) => {
        if (!zooms) return;
        const { fx, fy } = fromEvent(e);
        const factor = e.deltaY < 0 ? 0.8 : 1.25;
        const px = (fx * W - edge.left) / (W - edge.left - edge.right);
        const py = 1 - (fy * H - edge.top) / (H - edge.top - edge.bottom);
        const cx = xr[0] + px * (xr[1] - xr[0]); const cy = yr[0] + py * (yr[1] - yr[0]);
        setZoom({ x: [cx - (cx - xr[0]) * factor, cx + (xr[1] - cx) * factor], y: [cy - (cy - yr[0]) * factor, cy + (yr[1] - cy) * factor] });
    };
    const onMove = (e) => {
        const { fx, fy, rect } = fromEvent(e);
        const d = dragging.current;
        if (d) {
            if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) dragged.current = true;
            if (!zooms) return;
            const dx = ((e.clientX - d.x) / (rect.width || 1)) * W / (W - edge.left - edge.right) * (d.xr[1] - d.xr[0]);
            const dy = ((e.clientY - d.y) / (rect.height || 1)) * H / (H - edge.top - edge.bottom) * (d.yr[1] - d.yr[0]);
            setZoom({ x: [d.xr[0] - dx, d.xr[1] - dx], y: [d.yr[0] + dy, d.yr[1] + dy] });
            return;
        }
        const best = nearest(fx, fy);
        if (!best) { setTip(null); return; }
        const words = (s, p) => (s.labels && s.labels[p.index] !== undefined ? s.labels[p.index] : `${s.name ? `${s.name}: ` : ''}${showY(p.y)}`);
        const rows = model.byMoment
            ? [momentText(best.p.x), ...model.series.map((s) => s.points.find((p) => p.x === best.p.x) && words(s, s.points.find((p) => p.x === best.p.x))).filter(Boolean)]
            : [best.s.labels && best.s.labels[best.p.index] !== undefined ? best.s.labels[best.p.index] : `${best.s.name ? `${best.s.name}: ` : ''}${showX(best.p.x)}, ${showY(best.p.y)}`];
        setTip({ x: sx(best.p.x), y: sy(best.p.y), rows, guide: model.byMoment });
    };
    const onClick = (e) => {
        if (!onPointClick || dragged.current) return;
        const { fx, fy } = fromEvent(e);
        const best = nearest(fx, fy);
        if (best) onPointClick({ series: best.i, index: best.p.index, x: best.p.rawX, y: best.p.rawY, name: best.s.name });
    };

    const xTicks = model.xType === 'category'
        ? model.names.map((name, at) => ({ at, text: name })).filter((t) => t.at >= xr[0] && t.at <= xr[1] && t.at % Math.max(1, Math.ceil(model.names.length / (W / 40))) === 0)
        : model.xType === 'time' ? timeTicks(xr[0], xr[1], Math.max(2, Math.round(W / 100)))
            : niceTicks(xr[0], xr[1], 6, model.xType === 'date' && xr[1] - xr[0] < 6 * DAY).map((at) => ({ at, text: showX(at) }));
    const yTicks = niceTicks(yr[0], yr[1], own && H < 250 ? 4 : 6, !!(y && y.whole));
    const barWidth = (s) => {
        const sorted = s.points.map((p) => p.x).sort((a, b) => a - b);
        const gaps = sorted.slice(1).map((v, i) => v - sorted[i]).filter((g) => g > 0);
        const unit = model.xType === 'category' ? 1 : gaps.length ? Math.min(...gaps) : (xr[1] - xr[0]) / 10;
        return Math.max(1, Math.abs(sx(xr[0] + unit) - sx(xr[0])) * 0.7);
    };
    // a line or a step, broken where a value is missing
    const path = (s) => {
        const sorted = [...s.all].sort((a, b) => a.x - b.x);
        let d = ''; let on = false;
        sorted.forEach((p) => {
            if (p.y === null) { on = false; return; }
            if (!on) d += `M${sx(p.x)} ${sy(p.y)} `;
            else d += s.kind === 'step' ? `H${sx(p.x)} V${sy(p.y)} ` : `L${sx(p.x)} ${sy(p.y)} `;
            on = true;
        });
        return d.trim();
    };
    return (
        <div ref={box} className={own ? 'mff-graph' : 'mff-graph mff-graph-full'}>
            {title ? <div className="mff-graph-title">{title}</div> : null}
            <svg ref={svg} className={own ? undefined : 'mff-graph-fill'} width={own ? '100%' : undefined} height={own ? H : undefined}
                viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label || title || 'Plot'} data-testid="plot"
                onWheel={onWheel} onDoubleClick={() => setZoom(null)} onClick={onClick} style={onPointClick ? { cursor: 'pointer' } : undefined}
                onMouseLeave={() => { setTip(null); dragging.current = null; }}
                onMouseDown={(e) => { dragged.current = false; dragging.current = { x: e.clientX, y: e.clientY, xr: [...xr], yr: [...yr] }; }}
                onMouseUp={() => { dragging.current = null; }} onMouseMove={onMove}>
                <defs><clipPath id={clip}><rect x={edge.left} y={edge.top} width={W - edge.left - edge.right} height={H - edge.top - edge.bottom} /></clipPath></defs>
                {yTicks.map((t) => <g key={`y${t}`}><line x1={edge.left} x2={W - edge.right} y1={sy(t)} y2={sy(t)} stroke="var(--line)" /><text x={edge.left - 5} y={sy(t) + 3} textAnchor="end" fontSize="10" fill="var(--ink-muted)">{showY(t)}</text></g>)}
                {xTicks.map((t) => (
                    <g key={`x${t.at}`}>
                        <line x1={sx(t.at)} x2={sx(t.at)} y1={edge.top} y2={H - edge.bottom} stroke="var(--line)" />
                        {model.xType === 'category'
                            ? <text transform={`translate(${sx(t.at)} ${H - edge.bottom + 9}) rotate(-35)`} textAnchor="end" fontSize="10" fill="var(--ink-muted)">{String(t.text).slice(0, 14)}</text>
                            : <text x={sx(t.at)} y={H - edge.bottom + 13} textAnchor="middle" fontSize="10" fill="var(--ink-muted)">{t.text}</text>}
                        {t.under ? <text x={sx(t.at)} y={H - edge.bottom + 24} textAnchor="middle" fontSize="9" fill="var(--ink-muted)">{t.under}</text> : null}
                    </g>
                ))}
                <rect x={edge.left} y={edge.top} width={W - edge.left - edge.right} height={H - edge.top - edge.bottom} fill="none" stroke="var(--line)" />
                <text x={(edge.left + W - edge.right) / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="var(--ink)">{x && x.label}</text>
                <text transform={`translate(11 ${(edge.top + H - edge.bottom) / 2}) rotate(-90)`} textAnchor="middle" fontSize="11" fill="var(--ink)">{y && y.label}</text>
                <g clipPath={`url(#${clip})`}>
                    {model.lines.map((l, i) => (l.axis === 'x'
                        ? <g key={`l${i}`}><line x1={sx(l.value)} x2={sx(l.value)} y1={edge.top} y2={H - edge.bottom} stroke={l.colourCss} strokeDasharray="5 3" />{l.label ? <text x={sx(l.value) + 3} y={edge.top + 10} fontSize="10" fill={l.colourCss}>{l.label}</text> : null}</g>
                        : <g key={`l${i}`}><line x1={edge.left} x2={W - edge.right} y1={sy(l.value)} y2={sy(l.value)} stroke={l.colourCss} strokeDasharray="5 3" />{l.label ? <text x={W - edge.right - 3} y={sy(l.value) - 3} textAnchor="end" fontSize="10" fill={l.colourCss}>{l.label}</text> : null}</g>))}
                    {model.series.map((s, i) => {
                        const pts = s.points;
                        if (s.kind === 'bar') {
                            const w = barWidth(s);
                            return <g key={i} fill={s.colourCss}>{pts.map((p, k) => <rect key={k} x={sx(p.x) - w / 2} y={Math.min(sy(p.y), sy(0))} width={w} height={Math.abs(sy(p.y) - sy(0))} />)}</g>;
                        }
                        const d = s.kind === 'line' || s.kind === 'step' ? path(s) : '';
                        return (
                            <g key={i} stroke={s.colourCss} fill={s.colourCss}>
                                {d ? <path d={d} fill="none" strokeWidth="1.5" strokeDasharray={s.dashed || undefined} /> : null}
                                {pts.map((p, k) => (
                                    <g key={k}>
                                        {p.err ? <line x1={sx(p.x)} x2={sx(p.x)} y1={sy(p.y - p.err)} y2={sy(p.y + p.err)} /> : null}
                                        {s.kind === 'scatter' || (s.kind === 'line' && pts.length < 60) ? (s.marker === 'cross'
                                            ? <path d={`M${sx(p.x) - 3} ${sy(p.y) - 3}L${sx(p.x) + 3} ${sy(p.y) + 3}M${sx(p.x) + 3} ${sy(p.y) - 3}L${sx(p.x) - 3} ${sy(p.y) + 3}`} strokeWidth="1.5" />
                                            : <circle cx={sx(p.x)} cy={sy(p.y)} r="2.6" stroke="none" />) : null}
                                    </g>
                                ))}
                            </g>
                        );
                    })}
                    {tip && tip.guide ? <line x1={tip.x} x2={tip.x} y1={edge.top} y2={H - edge.bottom} stroke="var(--ink-muted)" strokeDasharray="2 2" /> : null}
                </g>
            </svg>
            {tip ? (
                <div className="mff-graph-tip" role="status" style={{ left: `${(tip.x / W) * 100}%`, top: `${(tip.y / H) * 100}%`, transform: tip.x > W / 2 ? 'translate(calc(-100% - 8px), -50%)' : 'translate(8px, -50%)' }}>
                    {tip.rows.map((row, k) => <div key={k}>{row}</div>)}
                </div>
            ) : null}
            {legend !== false && model.series.some((s) => s.name) ? (
                <div className="mff-graph-legend">
                    {model.series.map((s, i) => (
                        <span key={i}>
                            {s.dashed
                                ? <svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke={s.colourCss} strokeWidth="2" strokeDasharray={s.dashed} /></svg>
                                : <i style={{ background: s.colourCss }} />}
                            {s.name}
                        </span>
                    ))}
                </div>
            ) : null}
        </div>
    );
}
