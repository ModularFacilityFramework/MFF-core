// The custom widgets core ships once for every program's screens, registered under the Qt class names so a program's
// promoted widgets find them: ImageView, Plot (QCustomPlot), PieChart (PieChartWidget), MarkedProgressBar, PdfView
// (QPdfView). A module may register its own under the same class name (registry.js: the owner of the program wins).
// Props come from the binding's "props" (expressions already evaluated); data comes in the shapes nucleo owns:
//   Plot {"plot": 1, title, x, y, series: [{name, kind: line|scatter|bar|step, x, y, err, colour, marker}], lines, legend}
//   PieChart {"pie": 1, slices: [{label, value, colour}]}      MarkedProgressBar {value, marker, text} (fractions 0-1)
// A colour is a theme role (accent, ok, warn, danger, muted) or an index 0-9 into the theme's chart palette.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import DrillDownPie from '../components/charts/DrillDownPie';
import { formatDate } from '../dates';
import styles from './screens.module.css';

const ROLE_COLOURS = { accent: 'var(--brand)', ok: 'var(--status-ok)', warn: 'var(--status-warn)', danger: 'var(--danger)', muted: 'var(--ink-muted)', brand: 'var(--brand)' };
export function colourOf(colour, fallbackIndex = 0) {
  if (typeof colour === 'string' && ROLE_COLOURS[colour]) return ROLE_COLOURS[colour];
  const n = Number(colour);
  if (colour !== null && colour !== undefined && colour !== '' && Number.isInteger(n)) return `var(--chart-${((n % 10) + 10) % 10})`;
  return `var(--chart-${((fallbackIndex % 10) + 10) % 10})`;
}

// ── ImageView: zoom, pan, click as a fraction, numbered marks ───────────
const MIN_ZOOM = 1;
const MAX_ZOOM = 40;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * props: { image: {root, path} | url string, max, marks: [{x, y, label}] (x and y are fractions of the picture) }.
 * The widget's value is the last click, { x, y } as fractions; the binding's on.clicked steps run with it ($click).
 */
export function ImageView({ props, setValue, image, emit }) {
  const source = props.image || props.src;
  const url = typeof source === 'string' ? source : (source && source.root ? image(source, { max: props.max }) : '');
  const box = useRef(null);
  const [natural, setNatural] = useState(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const drag = useRef(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => { setNatural(null); setFailed(false); setView({ zoom: 1, x: 0, y: 0 }); }, [url]);
  useEffect(() => {
    const measure = () => { if (box.current) setSize({ w: box.current.clientWidth, h: box.current.clientHeight }); };
    measure();
    // the box changes size with the splitter, Focus mode and the window, not only with the window
    const observer = typeof ResizeObserver !== 'undefined' && box.current ? new ResizeObserver(measure) : null;
    if (observer) observer.observe(box.current);
    window.addEventListener('resize', measure);
    return () => { window.removeEventListener('resize', measure); if (observer) observer.disconnect(); };
  }, []);

  const fit = natural && size.w && size.h ? Math.min(size.w / natural.w, size.h / natural.h) : 1;
  const scale = fit * view.zoom;
  const offset = natural ? { x: (size.w - natural.w * scale) / 2 + view.x, y: (size.h - natural.h * scale) / 2 + view.y } : { x: 0, y: 0 };

  const zoomAt = (factor, cx, cy) => setView((v) => {
    const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    if (zoom === v.zoom) return v;
    const ratio = zoom / v.zoom;
    // keep the point under the cursor where it is
    const centreX = size.w / 2; const centreY = size.h / 2;
    return { zoom, x: (v.x + (cx - centreX)) * ratio - (cx - centreX), y: (v.y + (cy - centreY)) * ratio - (cy - centreY) };
  });
  const onWheel = (e) => {
    if (!box.current) return;
    const rect = box.current.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - rect.left, e.clientY - rect.top);
  };
  const onDown = (e) => { drag.current = { x: e.clientX, y: e.clientY, moved: false, vx: view.x, vy: view.y }; };
  const onMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x; const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    if (d.moved && view.zoom > 1) setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const onUp = (e) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !natural || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const fx = (e.clientX - rect.left - offset.x) / (natural.w * scale);
    const fy = (e.clientY - rect.top - offset.y) / (natural.h * scale);
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) return;
    const click = { x: Number(fx.toFixed(5)), y: Number(fy.toFixed(5)) };
    setValue(click);
    emit('clicked', { click, event: click });
  };

  const marks = Array.isArray(props.marks) ? props.marks : [];
  return (
    <div ref={box} className={styles.imageView} data-testid="image-view" onWheel={onWheel} onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={() => { drag.current = null; }}>
      <div className={styles.imageTools}>
        <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.5, size.w / 2, size.h / 2)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.5, size.w / 2, size.h / 2)}>−</button>
        <button type="button" aria-label="Fit the picture" onClick={() => setView({ zoom: 1, x: 0, y: 0 })}>⤢</button>
      </div>
      {url && !failed ? (
        <div className={styles.imageLayer} style={{ width: natural ? natural.w : undefined, height: natural ? natural.h : undefined, transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`, visibility: natural ? 'visible' : 'hidden' }}>
          <img src={url} alt={props.alt || ''} draggable={false} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })} onError={() => setFailed(true)} />
          {marks.map((m, i) => (
            <span key={i} className={styles.mark} style={{ left: `${Number(m.x) * 100}%`, top: `${Number(m.y) * 100}%`, transform: `translate(-50%, -50%) scale(${1 / scale})` }}>{m.label !== undefined ? m.label : i + 1}</span>
          ))}
        </div>
      ) : <div className={styles.imageEmpty}>{failed ? 'The picture could not be loaded' : 'No picture'}</div>}
    </div>
  );
}

// ── Plot: a small SVG chart of nucleo's plot format 1 ────────────────────
const PLOT = { w: 600, h: 320, left: 54, right: 14, top: 12, bottom: 38 };
const asNumber = (v, type) => (type === 'date' ? Date.parse(v) : Number(v));
const niceTicks = (min, max, count = 6) => {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) out.push(Number(t.toPrecision(12)));
  return out;
};

export function Plot({ props }) {
  const spec = props.plot || props.spec || props.data;
  const [zoom, setZoom] = useState(null);     // { x: [min, max], y: [min, max] } or null for everything
  const [tip, setTip] = useState(null);
  const svg = useRef(null);
  const dragging = useRef(null);

  const model = useMemo(() => {
    if (!spec || typeof spec !== 'object' || !Array.isArray(spec.series)) return null;
    const xType = (spec.x && spec.x.type) || 'number';
    const logX = spec.x && spec.x.scale === 'log';
    const logY = spec.y && spec.y.scale === 'log';
    const tx = (v) => { const n = asNumber(v, xType); return logX ? Math.log10(n) : n; };
    const ty = (v) => { const n = Number(v); return logY ? Math.log10(n) : n; };
    const series = spec.series.map((s, i) => ({
      ...s, colourCss: colourOf(s.colour, i),
      points: (s.x || []).map((x, k) => ({ x: tx(x), y: ty((s.y || [])[k]), rawX: x, rawY: (s.y || [])[k], err: s.err ? Number(Array.isArray(s.err) ? s.err[k] : s.err) : null })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    }));
    const all = series.flatMap((s) => s.points);
    const lines = (spec.lines || []).map((l) => ({ ...l, value: l.axis === 'x' ? tx(l.value) : ty(l.value), colourCss: colourOf(l.colour, 3) }));
    let xs = all.map((p) => p.x); let ys = all.flatMap((p) => [p.y - (p.err || 0), p.y + (p.err || 0)]);
    lines.forEach((l) => (l.axis === 'x' ? xs.push(l.value) : ys.push(l.value)));
    if (spec.series.some((s) => s.kind === 'bar')) ys.push(0);
    if (!xs.length) xs = [0, 1];
    if (!ys.length) ys = [0, 1];
    const pad = (lo, hi) => (hi === lo ? [lo - 1, hi + 1] : [lo - (hi - lo) * 0.04, hi + (hi - lo) * 0.04]);
    const xr = [spec.x && spec.x.min !== null && spec.x.min !== undefined ? tx(spec.x.min) : Math.min(...xs), spec.x && spec.x.max !== null && spec.x.max !== undefined ? tx(spec.x.max) : Math.max(...xs)];
    const yr = [spec.y && spec.y.min !== null && spec.y.min !== undefined ? ty(spec.y.min) : Math.min(...ys), spec.y && spec.y.max !== null && spec.y.max !== undefined ? ty(spec.y.max) : Math.max(...ys)];
    return { series, lines, xType, logX, logY, xr: pad(...xr), yr: pad(...yr) };
  }, [spec]);

  if (!model) return <div className={styles.imageEmpty}>No data</div>;
  const xr = zoom ? zoom.x : model.xr;
  const yr = zoom ? zoom.y : model.yr;
  const sx = (v) => PLOT.left + ((v - xr[0]) / (xr[1] - xr[0] || 1)) * (PLOT.w - PLOT.left - PLOT.right);
  const sy = (v) => PLOT.h - PLOT.bottom - ((v - yr[0]) / (yr[1] - yr[0] || 1)) * (PLOT.h - PLOT.top - PLOT.bottom);
  const showX = (v) => (model.xType === 'date' ? formatDate(new Date(model.logX ? 10 ** v : v).toISOString()) : String(Number((model.logX ? 10 ** v : v).toPrecision(5))));
  const showY = (v) => String(Number((model.logY ? 10 ** v : v).toPrecision(5)));

  const fromEvent = (e) => {
    const rect = svg.current.getBoundingClientRect();
    return { fx: (e.clientX - rect.left) / rect.width, fy: (e.clientY - rect.top) / rect.height, rect };
  };
  const onWheel = (e) => {
    const { fx, fy } = fromEvent(e);
    const factor = e.deltaY < 0 ? 0.8 : 1.25;
    const px = (fx * PLOT.w - PLOT.left) / (PLOT.w - PLOT.left - PLOT.right);
    const py = 1 - (fy * PLOT.h - PLOT.top) / (PLOT.h - PLOT.top - PLOT.bottom);
    const cx = xr[0] + px * (xr[1] - xr[0]); const cy = yr[0] + py * (yr[1] - yr[0]);
    setZoom({ x: [cx - (cx - xr[0]) * factor, cx + (xr[1] - cx) * factor], y: [cy - (cy - yr[0]) * factor, cy + (yr[1] - cy) * factor] });
  };
  const onMove = (e) => {
    const { fx, fy, rect } = fromEvent(e);
    const d = dragging.current;
    if (d) {
      const dx = ((e.clientX - d.x) / rect.width) * PLOT.w / (PLOT.w - PLOT.left - PLOT.right) * (d.xr[1] - d.xr[0]);
      const dy = ((e.clientY - d.y) / rect.height) * PLOT.h / (PLOT.h - PLOT.top - PLOT.bottom) * (d.yr[1] - d.yr[0]);
      setZoom({ x: [d.xr[0] - dx, d.xr[1] - dx], y: [d.yr[0] + dy, d.yr[1] + dy] });
      return;
    }
    // the point nearest to the pointer
    let best = null;
    model.series.forEach((s) => s.points.forEach((p) => {
      const dist = Math.hypot(sx(p.x) / PLOT.w - fx, sy(p.y) / PLOT.h - fy);
      if (dist < 0.03 && (!best || dist < best.dist)) best = { dist, p, s };
    }));
    setTip(best ? { x: sx(best.p.x), y: sy(best.p.y), text: `${best.s.name}: ${showX(best.p.x)}, ${showY(best.p.y)}` } : null);
  };

  const xTicks = niceTicks(xr[0], xr[1]);
  const yTicks = niceTicks(yr[0], yr[1]);
  const barWidth = (s) => {
    const xsSorted = s.points.map((p) => p.x).sort((a, b) => a - b);
    const gaps = xsSorted.slice(1).map((v, i) => v - xsSorted[i]).filter((g) => g > 0);
    const unit = gaps.length ? Math.min(...gaps) : (xr[1] - xr[0]) / 10;
    return Math.max(1, Math.abs(sx(xr[0] + unit) - sx(xr[0])) * 0.7);
  };
  return (
    <div className={styles.plot} style={{ position: 'relative' }}>
      {spec.title ? <div style={{ textAlign: 'center', fontWeight: 600, padding: '2px 0' }}>{spec.title}</div> : null}
      <svg ref={svg} className={styles.plotSvg} viewBox={`0 0 ${PLOT.w} ${PLOT.h}`} role="img" aria-label={spec.title || 'Plot'} data-testid="plot"
        onWheel={onWheel} onDoubleClick={() => setZoom(null)} onMouseLeave={() => { setTip(null); dragging.current = null; }}
        onMouseDown={(e) => { dragging.current = { x: e.clientX, y: e.clientY, xr: [...xr], yr: [...yr] }; }} onMouseUp={() => { dragging.current = null; }} onMouseMove={onMove}>
        <defs><clipPath id="plotClip"><rect x={PLOT.left} y={PLOT.top} width={PLOT.w - PLOT.left - PLOT.right} height={PLOT.h - PLOT.top - PLOT.bottom} /></clipPath></defs>
        {yTicks.map((t) => <g key={`y${t}`}><line x1={PLOT.left} x2={PLOT.w - PLOT.right} y1={sy(t)} y2={sy(t)} stroke="var(--line)" /><text x={PLOT.left - 5} y={sy(t) + 3} textAnchor="end" fontSize="10" fill="var(--ink-muted)">{showY(t)}</text></g>)}
        {xTicks.map((t) => <g key={`x${t}`}><line x1={sx(t)} x2={sx(t)} y1={PLOT.top} y2={PLOT.h - PLOT.bottom} stroke="var(--line)" /><text x={sx(t)} y={PLOT.h - PLOT.bottom + 13} textAnchor="middle" fontSize="10" fill="var(--ink-muted)">{showX(t)}</text></g>)}
        <rect x={PLOT.left} y={PLOT.top} width={PLOT.w - PLOT.left - PLOT.right} height={PLOT.h - PLOT.top - PLOT.bottom} fill="none" stroke="var(--line)" />
        <text x={(PLOT.left + PLOT.w - PLOT.right) / 2} y={PLOT.h - 4} textAnchor="middle" fontSize="11" fill="var(--ink)">{spec.x && spec.x.label}</text>
        <text transform={`translate(11 ${(PLOT.top + PLOT.h - PLOT.bottom) / 2}) rotate(-90)`} textAnchor="middle" fontSize="11" fill="var(--ink)">{spec.y && spec.y.label}</text>
        <g clipPath="url(#plotClip)">
          {model.lines.map((l, i) => (l.axis === 'x'
            ? <line key={`l${i}`} x1={sx(l.value)} x2={sx(l.value)} y1={PLOT.top} y2={PLOT.h - PLOT.bottom} stroke={l.colourCss} strokeDasharray="5 3" />
            : <g key={`l${i}`}><line x1={PLOT.left} x2={PLOT.w - PLOT.right} y1={sy(l.value)} y2={sy(l.value)} stroke={l.colourCss} strokeDasharray="5 3" />{l.label ? <text x={PLOT.w - PLOT.right - 3} y={sy(l.value) - 3} textAnchor="end" fontSize="10" fill={l.colourCss}>{l.label}</text> : null}</g>))}
          {model.series.map((s, i) => {
            const pts = s.points;
            if (s.kind === 'bar') {
              const w = barWidth(s);
              return <g key={i} fill={s.colourCss}>{pts.map((p, k) => <rect key={k} x={sx(p.x) - w / 2} y={Math.min(sy(p.y), sy(0))} width={w} height={Math.abs(sy(p.y) - sy(0))} />)}</g>;
            }
            const sorted = s.kind === 'line' || s.kind === 'step' ? [...pts].sort((a, b) => a.x - b.x) : [];
            let d = '';
            if (s.kind === 'line') d = sorted.map((p, k) => `${k ? 'L' : 'M'}${sx(p.x)} ${sy(p.y)}`).join(' ');
            if (s.kind === 'step') d = sorted.map((p, k) => (k ? `H${sx(p.x)} V${sy(p.y)}` : `M${sx(p.x)} ${sy(p.y)}`)).join(' ');
            return (
              <g key={i} stroke={s.colourCss} fill={s.colourCss}>
                {d ? <path d={d} fill="none" strokeWidth="1.5" /> : null}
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
        </g>
      </svg>
      {tip ? <div className={styles.plotTip} style={{ left: `${(tip.x / PLOT.w) * 100}%`, top: `${(tip.y / PLOT.h) * 100}%`, transform: 'translate(8px, -120%)' }}>{tip.text}</div> : null}
      {spec.legend !== false ? <div className={styles.legend}>{model.series.map((s, i) => <span key={i}><i className={styles.swatch} style={{ background: s.colourCss }} />{s.name}</span>)}</div> : null}
    </div>
  );
}

// ── PieChart: core's one pie, fed with nucleo's slices ───────────────────
export function PieChart({ props }) {
  const spec = props.pie || props.data || props;
  const slices = Array.isArray(spec && spec.slices) ? spec.slices : [];
  const data = slices.map((s, i) => ({ key: s.label, name: String(s.label), value: Number(s.value) || 0, color: colourOf(s.colour, i) }));
  return <DrillDownPie title={props.title || (spec && spec.title)} data={data} height={props.height || 220} />;
}

// ── MarkedProgressBar: a fraction, a marker line, a text ─────────────────
export function MarkedProgressBar({ props }) {
  const frac = (v) => clamp(Number(v) || 0, 0, 1);
  return (
    <div className={styles.marked} role="progressbar" aria-valuemin={0} aria-valuemax={1} aria-valuenow={frac(props.value)} aria-label={props.text || undefined}>
      <div className={styles.markedFill} style={{ width: `${frac(props.value) * 100}%` }} />
      {props.marker !== undefined && props.marker !== null ? <div className={styles.markedMarker} style={{ left: `${frac(props.marker) * 100}%` }} data-testid="marker" /> : null}
      {props.text ? <div className={styles.markedText}>{props.text}</div> : null}
    </div>
  );
}

// ── PdfView: the browser's own PDF viewer on a file served through core ──
export function PdfView({ props, image }) {
  const source = props.file || props.pdf;
  const url = typeof source === 'string' ? source : (source && source.root ? image(source, {}) : '');
  if (!url) return <div className={styles.imageEmpty}>No document</div>;
  return <object className={styles.pdf} data={url} type="application/pdf" aria-label={props.title || 'PDF document'}><a href={url}>Open the PDF</a></object>;
}

export const BUILTIN_WIDGETS = {
  ImageView, QCustomPlot: Plot, Plot, PieChart, PieChartWidget: PieChart, MarkedProgressBar, PdfView, QPdfView: PdfView
};

export function registerBuiltins(register) {
  Object.keys(BUILTIN_WIDGETS).forEach((name) => register('core', name, BUILTIN_WIDGETS[name]));
}

// (used by the tests)
export const _internal = { niceTicks };
