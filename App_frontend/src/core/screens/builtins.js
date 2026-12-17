// The custom widgets core ships once for every program's screens, registered under the Qt class names so a program's
// promoted widgets find them: ImageView, Plot (QCustomPlot), PieChart (PieChartWidget), MarkedProgressBar, PdfView
// (QPdfView). A module may register its own under the same class name (registry.js: the owner of the program wins).
// Props come from the binding's "props" (expressions already evaluated); data comes in the shapes nucleo owns:
//   Plot {"plot": 1, title, x, y, series: [{name, kind: line|scatter|bar|step, x, y, err, colour, marker}], lines, legend}
//   PieChart {"pie": 1, slices: [{label, value, colour}]}      MarkedProgressBar {value, marker, text} (fractions 0-1)
// A colour is a theme role (accent, ok, warn, danger, muted) or an index 0-9 into the theme's chart palette.
import React, { useEffect, useRef, useState } from 'react';
import { colourOf } from './colours';
import Graph from '../components/charts/Plot';
import { niceTicks } from '../components/charts/format';
import DrillDownPie from '../components/charts/DrillDownPie';
import styles from './screens.module.css';

export { colourOf };

// ── ImageView: zoom, pan, click as a fraction, numbered marks ───────────
const MIN_ZOOM = 1;
const MAX_ZOOM = 40;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * props: { image: {root, path} | url string, max, marks: [{x, y, label}] (x and y are fractions of the picture) }.
 * The widget's value is the last click, { x, y } as fractions; the binding's on.clicked steps run with it ($event.x, $event.y,
 * and $event.width / $event.height: the pixels of the picture as loaded, so the scaled size when "max" is given).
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
    emit('clicked', { ...click, width: natural.w, height: natural.h });     // the pixel size of the picture as loaded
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

// ── Plot: nucleo's plot format 1, drawn by core's one graph (components/charts/Plot.js) ──
export function Plot({ props }) {
  const spec = props.plot || props.spec || props.data;
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.series)) return <div className={styles.imageEmpty}>No data</div>;
  const { title, x, y, series, lines, legend } = spec;
  return <Graph title={title} x={x} y={y} series={series} lines={lines} legend={legend} />;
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
