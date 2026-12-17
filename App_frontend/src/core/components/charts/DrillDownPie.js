import React, { useEffect, useMemo, useRef, useState } from 'react';
import { buildSlices, slicePath, percentText, DEFAULT_COLORS } from './pieGeometry';
import { usePageState } from '../../hooks/usePageState';

// THE reusable drill-down pie of the whole app. Core's own screens and every module use this one component
// (modules receive it as coreApi.DrillDownPie) - nobody copies it. Drawn as plain SVG: no chart library, so
// no extra dependency, no vulnerability surface, and it behaves identically in the browser and in tests.
//
// Data (one of):
//   data        static array of { key, name, value, color?, children? }
//   loadData    async (path) => slices. `path` is the list of slices drilled into so far ([] at the top).
//               Called on mount, whenever `reloadKey` changes and after every drill-down / back step, so one
//               function serves the top level and every deeper level.
// Interaction (all optional, combinable):
//   drillDown   true | (slice, path) => boolean. Clicking a slice goes INTO it: its `children` if it has them,
//               else loadData([...path, slice]). A breadcrumb and Back/Reset lead out again.
//   onSelect    (slice | null) => void. "Linked" mode: clicking a slice selects it (clicking it again clears it)
//               and tells the parent, which typically filters ANOTHER pie/table by it - the original app's
//               Groups pie filtering the Job Roles pie. `selectedKey` makes the selection controlled by the parent.
//   onSliceClick(slice, path) fires for every click, before the above.
//   Reset (shown while something is drilled into or selected) returns to the top and calls onSelect(null)/onReset().
// Presentation: title, colors, theme, height, outerRadius, innerRadius (donut), valueFormatter, emptyText,
// loadingText, showLegend, showLabels. States: loading, error (from loadData), empty.
// rememberAs (page-state key, e.g. 'finance.reports.spend'): the level drilled into is kept per user and opened again
// when the page comes back. A level that is gone (or now empty) falls back towards the top.
// Theming: every colour reads a CSS variable first (--mff-chart-text, -muted, -border, -bg, -tooltip-bg,
// -tooltip-text) and falls back to the `theme` prop, then to a light default.

const VIEW = 300;

const defaultTheme = {
    text: 'var(--mff-chart-text, var(--ink))',
    muted: 'var(--mff-chart-muted, var(--ink-muted))',
    border: 'var(--mff-chart-border, var(--line))',
    background: 'var(--mff-chart-bg, transparent)',
    tooltipBackground: 'var(--mff-chart-tooltip-bg, var(--ink))',
    tooltipText: 'var(--mff-chart-tooltip-text, var(--surface))',
    error: 'var(--mff-chart-error, var(--danger))'
};

function DrillDownPie({
    title,
    data,
    loadData,
    reloadKey,
    drillDown = false,
    rootLabel = 'All',
    selectedKey,
    onSelect,
    onSliceClick,
    onReset,
    colors = DEFAULT_COLORS,
    theme,
    height = 320,
    outerRadius = 110,
    innerRadius = 0,
    valueFormatter = (v) => String(v),
    emptyText = 'No data available',
    loadingText = 'Loading...',
    showLegend = true,
    showLabels = true,
    testId = 'drilldown-pie',
    rememberAs
}) {
    const t = { ...defaultTheme, ...(theme || {}) };
    const [local, setLocal] = useState([]);
    const [saved, setSaved] = usePageState(rememberAs || 'core.pie.unused', [], Array.isArray);
    const stored = rememberAs ? saved : local;
    const storedText = JSON.stringify(stored);
    // With fixed data the kept level is found again by its keys; with loadData the kept slices are the path.
    const path = useMemo(() => {
        const kept = JSON.parse(storedText);
        if (!rememberAs) return local;
        if (loadData) return kept;
        const found = [];
        let level = Array.isArray(data) ? data : [];
        for (const step of kept) {
            const slice = level.find((d) => (d.key !== undefined && d.key !== null ? d.key : d.name) === step.key);
            if (!slice || !Array.isArray(slice.children)) break;
            found.push({ ...slice, key: step.key });
            level = slice.children;
        }
        return found;
        // loadData's identity changes on every render; only whether there is one matters
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [storedText, data, !loadData, rememberAs, local]);
    const moved = useRef(false);        // the user went somewhere since the page opened
    const setPath = (next) => {
        moved.current = true;
        if (!rememberAs) { setLocal(next); return; }
        setSaved(next.map(({ children, ...slice }) => slice));
    };
    const [loaded, setLoaded] = useState({ items: [], loading: !!loadData, error: '' });
    const [hover, setHover] = useState(null);       // { slice, x, y }
    const [internalSelected, setInternalSelected] = useState(null);
    const wrapRef = useRef(null);
    const loadRef = useRef(loadData);
    loadRef.current = loadData;

    const controlled = selectedKey !== undefined;
    const activeKey = controlled ? selectedKey : internalSelected;
    const hasSelection = activeKey !== null && activeKey !== undefined;

    // Where the slices come from at this level.
    const last = path.length ? path[path.length - 1] : null;
    const staticItems = useMemo(() => {
        if (loadData) return null;
        if (last) return Array.isArray(last.children) ? last.children : [];
        return Array.isArray(data) ? data : [];
    }, [loadData, last, data]);
    const levelHasChildren = !!(last && Array.isArray(last.children));

    useEffect(() => {
        if (!loadRef.current) return undefined;
        if (levelHasChildren) { setLoaded({ items: last.children, loading: false, error: '' }); return undefined; }
        let cancelled = false;
        setLoaded((prev) => ({ ...prev, loading: true, error: '' }));
        Promise.resolve()
            .then(() => loadRef.current(path))
            .then((items) => {
                if (cancelled) return;
                setLoaded({ items: Array.isArray(items) ? items : [], loading: false, error: '' });
                // the kept level is empty now: back to the top
                if (rememberAs && !moved.current && path.length && !(Array.isArray(items) && items.length)) setSaved([]);
            })
            .catch((err) => {
                if (!cancelled) {
                    const message = (err && err.response && err.response.data && (err.response.data.message || err.response.data.error)) || (err && err.message) || 'Failed to load data';
                    setLoaded({ items: [], loading: false, error: String(message) });
                }
            });
        return () => { cancelled = true; };
        // path/reloadKey drive reloads; the loader itself is read through a ref so a new function identity
        // on every parent render can never cause a request loop.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [path, reloadKey, levelHasChildren]);

    const items = loadData ? loaded.items : staticItems;
    const loading = loadData ? loaded.loading : false;
    const error = loadData ? loaded.error : '';
    const { total, slices } = useMemo(() => buildSlices(items, colors), [items, colors]);

    const drillable = (slice) => {
        if (typeof drillDown === 'function') return !!drillDown(slice, path);
        return !!drillDown && (Array.isArray(slice.children) || !!loadData);
    };

    const activate = (slice) => {
        if (onSliceClick) onSliceClick(slice, path);
        setHover(null);
        if (drillable(slice)) {
            setPath([...path, slice]);
            return;
        }
        if (onSelect) {
            const next = activeKey === slice.key ? null : slice;
            if (!controlled) setInternalSelected(next ? next.key : null);
            onSelect(next);
        }
    };

    const reset = () => {
        const hadSelection = hasSelection;
        setPath([]);
        setHover(null);
        if (!controlled) setInternalSelected(null);
        if (hadSelection && onSelect) onSelect(null);
        if (onReset) onReset();
    };

    const showHover = (slice, event) => {
        const rect = wrapRef.current ? wrapRef.current.getBoundingClientRect() : { left: 0, top: 0 };
        setHover({ slice, x: (event.clientX || 0) - rect.left + 12, y: (event.clientY || 0) - rect.top + 12 });
    };

    const interactive = !!(onSelect || drillDown || onSliceClick);
    const canReset = path.length > 0 || hasSelection;
    const cx = VIEW / 2;
    const cy = VIEW / 2;

    return (
        <div data-testid={testId} style={{ color: t.text, background: t.background }}>
            {(title || canReset) && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '10px', marginBottom: '8px', flexWrap: 'wrap' }}>
                    {title && <h4 style={{ margin: 0, textAlign: 'center' }}>{title}</h4>}
                    {canReset && (
                        <button
                            type="button"
                            onClick={reset}
                            className="mff-btn mff-btn-small"
                        >
                            Reset
                        </button>
                    )}
                </div>
            )}

            {path.length > 0 && (
                <nav aria-label="Drill-down path" data-testid={`${testId}-breadcrumb`} style={{ textAlign: 'center', fontSize: '12px', color: t.muted, marginBottom: '6px' }}>
                    <button type="button" onClick={() => setPath([])} style={crumbStyle}>{rootLabel}</button>
                    {path.map((p, i) => (
                        <React.Fragment key={`${p.key}-${i}`}>
                            <span aria-hidden="true"> › </span>
                            {i === path.length - 1
                                ? <strong>{p.name}</strong>
                                : <button type="button" onClick={() => setPath(path.slice(0, i + 1))} style={crumbStyle}>{p.name}</button>}
                        </React.Fragment>
                    ))}
                </nav>
            )}

            <div ref={wrapRef} style={{ position: 'relative' }}>
                {loading ? (
                    <div role="status" style={{ textAlign: 'center', padding: '40px 0', color: t.muted }}>{loadingText}</div>
                ) : error ? (
                    <div role="alert" style={{ textAlign: 'center', padding: '24px 0', color: t.error }}>{error}</div>
                ) : slices.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '40px 0', color: t.muted }}>{emptyText}</div>
                ) : (
                    <>
                        <svg viewBox={`0 0 ${VIEW} ${VIEW}`} width="100%" height={height} role="img" aria-label={title || 'Pie chart'} onMouseLeave={() => setHover(null)}>
                            {slices.map((slice) => {
                                const selected = hasSelection && activeKey === slice.key;
                                const dim = hasSelection && !selected;
                                // the selected/hovered slice steps out a little
                                const out = selected || (hover && hover.slice.key === slice.key) ? 8 : 0;
                                const dx = Math.sin(slice.mid) * out;
                                const dy = -Math.cos(slice.mid) * out;
                                const label = `${slice.name}: ${valueFormatter(slice.value)} (${percentText(slice.fraction)})`;
                                const [lx, ly] = [cx + Math.sin(slice.mid) * (outerRadius * (innerRadius ? (1 + innerRadius / outerRadius) / 2 : 0.65)), cy - Math.cos(slice.mid) * (outerRadius * (innerRadius ? (1 + innerRadius / outerRadius) / 2 : 0.65))];
                                return (
                                    <g key={String(slice.key)} transform={`translate(${dx} ${dy})`} opacity={dim ? 0.45 : 1}>
                                        <path
                                            data-testid={`${testId}-slice-${slice.key}`}
                                            d={slicePath(cx, cy, outerRadius, innerRadius, slice.start, slice.end, slice.whole)}
                                            fill={slice.color}
                                            fillRule="evenodd"
                                            stroke={selected ? t.text : 'var(--surface)'}
                                            strokeWidth={selected ? 3 : 1}
                                            style={{ cursor: interactive ? 'pointer' : 'default', outline: 'none' }}
                                            role={interactive ? 'button' : undefined}
                                            tabIndex={interactive ? 0 : undefined}
                                            aria-label={label}
                                            aria-pressed={interactive && onSelect ? selected : undefined}
                                            onClick={interactive ? () => activate(slice) : undefined}
                                            onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(slice); } } : undefined}
                                            onMouseEnter={(e) => showHover(slice, e)}
                                            onMouseMove={(e) => showHover(slice, e)}
                                            onFocus={() => setHover({ slice, x: 12, y: 12 })}
                                            onBlur={() => setHover(null)}
                                        />
                                        {showLabels && slice.fraction >= 0.06 && (
                                            <text x={lx} y={ly} textAnchor="middle" dominantBaseline="central" fontSize="12" fontWeight="bold" fill="var(--on-chrome)" stroke="var(--shade)" strokeWidth="2" paintOrder="stroke" pointerEvents="none">
                                                {percentText(slice.fraction)}
                                            </text>
                                        )}
                                    </g>
                                );
                            })}
                        </svg>
                        {hover && (
                            <div
                                role="tooltip"
                                data-testid={`${testId}-tooltip`}
                                style={{ position: 'absolute', left: hover.x, top: hover.y, pointerEvents: 'none', background: t.tooltipBackground, color: t.tooltipText, padding: '6px 9px', borderRadius: '4px', fontSize: '12px', whiteSpace: 'nowrap', zIndex: 5, boxShadow: '0 2px 6px var(--shadow)' }}
                            >
                                <strong>{hover.slice.name}</strong><br />
                                {valueFormatter(hover.slice.value)} · {percentText(hover.slice.fraction)}
                                {drillable(hover.slice) && <><br /><em style={{ opacity: 0.8 }}>click to drill down</em></>}
                            </div>
                        )}
                        {showLegend && (
                            <ul data-testid={`${testId}-legend`} style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', flexWrap: 'wrap', gap: '4px 14px', justifyContent: 'center', fontSize: '12px' }}>
                                {slices.map((slice) => {
                                    const selected = hasSelection && activeKey === slice.key;
                                    return (
                                        <li key={String(slice.key)}>
                                            <button
                                                type="button"
                                                disabled={!interactive}
                                                onClick={() => activate(slice)}
                                                style={{ background: 'none', border: 'none', padding: 0, cursor: interactive ? 'pointer' : 'default', color: t.text, fontWeight: selected ? 'bold' : 'normal', fontSize: '12px' }}
                                            >
                                                <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: slice.color, marginRight: 5 }} />
                                                {slice.name} ({valueFormatter(slice.value)})
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        <div data-testid={`${testId}-total`} style={{ textAlign: 'center', fontSize: '11px', color: t.muted, marginTop: '4px' }}>
                            Total: {valueFormatter(total)}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
}

const crumbStyle = { background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--brand)', fontSize: '12px', textDecoration: 'underline' };

export default DrillDownPie;
