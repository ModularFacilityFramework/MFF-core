import React from 'react';
import { usePageState } from '../hooks/usePageState';
import { colourOr, darker } from './itemColours';

// THE drawing of a cryo-EM grid box (coreApi.ui.GridBoxDiagram): the NanoSoft Hybrid Grid Box (SKU 14011042), the only grid box
// type the facility uses, seen from above. It is an item viewer, not a graph. Every module that shows a grid box (CryoEM, Lab, MX,
// Help) uses this one drawing; none draws its own.
//
//   <coreApi.ui.GridBoxDiagram boxNumber="629" colour="#7b4fa3" clipped={[1, 3]} unclipped={[2]}
//        clippedLabels={{ 1: 'Lysozyme' }} unclippedLabels={{ 2: 'Apoferritin' }} />
//
//   boxNumber        the box's number (shown under the drawing as "Box 629")
//   colour           the colour of the box's record, a hex value like '#7b4fa3'; none (or anything else) is grey, #C8CACD
//   clipped          the positions that hold an autogrid (clipped grid), 1 to 4: [1, 3], or [{ position: 1, label: 'Lysozyme' }]
//                    (the label is then written beside it), or an object {1: true}
//   unclipped        the positions that hold an unclipped grid, 1 to 4
//   clippedLabels    {position: text} written beside that position on the clipped side (also the tooltip)
//   unclippedLabels  the same for the unclipped side
//   orientation      'down' | 'up': where the notch is. Given: the drawing is always that way and there is no switch.
//                    Not given: the person's own choice, notch down (the facility's usual way) until they choose, kept per user
//   size             width in px, or 'small' (150, for a table row: no switch shown, the person's own notch choice is still used) or 'normal' (280, the default)
//   rememberAs       key of the person's orientation choice (default 'core.gridBoxDiagram.orientation')
// Left of the drawing (notch up) are the 2 clipped pockets with 2 autogrid seats each, right are the 4 unclipped diamond pockets.
// Positions 1 to 4 run from the notch end; an autogrid moves straight across to the unclipped pocket with the same number.
// Notch down turns the drawing 180 degrees; the numbers, the labels and the words "Clipped" and "Unclipped" stay upright.
// Copper means a grid is in place; an empty pocket is drawn plain. Colours: the box's own colour, and the theme's --item-* variables.

export const GRID_BOX_COLOUR = 'var(--item-box-grey)';
const R = 125;
const NOTCH = { x: 40, y: -118, r: 20 };
const SEAT_Y = [-74, -30, 22, 66];                 // positions 1 to 4
const CLIPPED_POCKETS = [{ x: -74, y: -85, w: 40, h: 77 }, { x: -74, y: 0, w: 40, h: 82 }];
const SEAT = { x: -88, w: 68, h: 14 };
const DIAMOND = { x: 47, hw: 35, hh: 20 };
const THROUGH = [{ x: 2, y: -54, r: 14 }, { x: 96, y: -2, r: 11 }, { x: -1, y: 92, r: 11 }];
const SHALLOW = [{ x: -104, y: -2, r: 11 }, { x: 87, y: -56, r: 10 }, { x: 88, y: 52, r: 10 }];
const POSITIONS = [1, 2, 3, 4];

// the outline: circle R with a round bite (the notch) taken out of the rim. Exported for the test.
export function outlinePath() {
    const d = Math.hypot(NOTCH.x, NOTCH.y);
    const a = (R * R - NOTCH.r * NOTCH.r + d * d) / (2 * d);
    const h = Math.sqrt(R * R - a * a);
    const ux = NOTCH.x / d, uy = NOTCH.y / d;
    const vx = -uy, vy = ux;
    const p = (s) => [ux * a + s * vx * h, uy * a + s * vy * h];
    const [rx, ry] = p(1);        // the intersection on the right of the notch
    const [lx, ly] = p(-1);       // on the left
    const f = (n) => n.toFixed(2);
    // right point, the long way round the box clockwise to the left point, then back along the notch's own circle
    return `M${f(rx)},${f(ry)} A${R},${R} 0 1 1 ${f(lx)},${f(ly)} A${NOTCH.r},${NOTCH.r} 0 0 0 ${f(rx)},${f(ry)} Z`;
}

// the positions named by clipped / unclipped: [1, 3], [{ position: 1, label: 'x' }] or { 1: true }
const entryNumber = (e) => Number(e && typeof e === 'object' ? e.position : e);
const asSet = (v) => {
    if (Array.isArray(v)) return new Set(v.map(entryNumber));
    if (v && typeof v === 'object') return new Set(Object.keys(v).filter((k) => v[k]).map(Number));
    return new Set();
};
// the labels written inside the array form: [{ position, label }]
const labelsIn = (v) => (Array.isArray(v) ? Object.fromEntries(v.filter((e) => e && typeof e === 'object' && e.label).map((e) => [entryNumber(e), e.label])) : {});
const SIZES = { small: 150, normal: 280 };
const clip = (text, n = 16) => { const t = String(text == null ? '' : text); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ORIENTATIONS = ['down', 'up'];

export default function GridBoxDiagram({ boxNumber, colour, clipped, unclipped, clippedLabels, unclippedLabels, orientation, size = 'normal', rememberAs = 'core.gridBoxDiagram.orientation' }) {
    const [chosen, setChosen] = usePageState(rememberAs, 'down', { validate: ORIENTATIONS });
    const forced = ORIENTATIONS.includes(orientation);
    const way = forced ? orientation : chosen;
    const down = way === 'down';
    const base = colourOr(colour, GRID_BOX_COLOUR);
    const pocket = darker(base, 24);
    const seat = darker(base, 42);
    const edge = darker(base, 50);
    const clippedSet = asSet(clipped);
    const unclippedSet = asSet(unclipped);
    const cLabels = { ...labelsIn(clipped), ...(clippedLabels || {}) };
    const uLabels = { ...labelsIn(unclipped), ...(unclippedLabels || {}) };
    const hasLabels = POSITIONS.some((n) => cLabels[n] || uLabels[n]);

    // a point of the drawing as it lands on the screen: notch down turns it 180 degrees about the centre
    const sx = (x) => (down ? -x : x);
    const sy = (y) => (down ? -y : y);
    const half = hasLabels ? 235 : 150;
    const viewBox = `${-half} -165 ${2 * half} 335`;
    const rim = (y) => Math.sqrt(Math.max(R * R - y * y, 0));      // x of the rim at height y

    const named = boxNumber != null && boxNumber !== '' ? `Grid box ${boxNumber}` : 'Grid box';
    const inUse = (set) => [...set].sort((a, b) => a - b).join(', ') || 'none';
    const summary = `${named}, notch ${down ? 'down' : 'up'}; clipped positions in use: ${inUse(clippedSet)}; unclipped positions in use: ${inUse(unclippedSet)}`;

    return (
        <div style={{ display: 'inline-block', maxWidth: '100%' }}>
            <svg role="img" aria-label={summary} viewBox={viewBox} style={{ width: SIZES[size] || size, maxWidth: '100%', height: 'auto', display: 'block' }}>
                <title>{summary}</title>
                <g transform={down ? 'rotate(180)' : undefined}>
                    <path data-part="outline" d={outlinePath()} style={{ fill: base, stroke: edge, strokeWidth: 2.5 }} />
                    {/* the centre hole with its bore, and the holes through the box and the shallow ones */}
                    <circle data-part="centre-hole" cx="0" cy="0" r="22" style={{ fill: pocket, stroke: edge, strokeWidth: 1.5 }} />
                    <circle data-part="centre-bore" cx="0" cy="0" r="12" style={{ fill: 'var(--surface)', stroke: edge, strokeWidth: 1.5 }} />
                    {THROUGH.map((h) => <circle key={`t${h.x}`} data-part="through-hole" cx={h.x} cy={h.y} r={h.r} style={{ fill: 'var(--surface)', stroke: edge, strokeWidth: 1.5 }} />)}
                    {SHALLOW.map((h) => <circle key={`s${h.x}`} data-part="shallow-hole" cx={h.x} cy={h.y} r={h.r} style={{ fill: pocket, stroke: edge, strokeWidth: 1.2 }} />)}
                    {/* the clipped side: 2 pockets, 2 seats in each */}
                    {CLIPPED_POCKETS.map((p) => <rect key={p.y} data-part="clipped-pocket" x={p.x} y={p.y} width={p.w} height={p.h} rx="9" style={{ fill: pocket, stroke: edge, strokeWidth: 1.5 }} />)}
                    {SEAT_Y.map((y, i) => <rect key={`seat${i}`} data-part="seat" x={SEAT.x} y={y - SEAT.h / 2} width={SEAT.w} height={SEAT.h} rx="5" style={{ fill: seat, stroke: edge, strokeWidth: 1 }} />)}
                    {SEAT_Y.map((y, i) => clippedSet.has(i + 1) && (
                        <g key={`ag${i}`} data-part="autogrid" data-position={i + 1}>
                            <ellipse cx="-54" cy={y} rx="34" ry="6" style={{ fill: 'var(--item-copper)', stroke: 'var(--item-copper-dark)', strokeWidth: 1.2 }} />
                            <ellipse cx="-54" cy={y} rx="24" ry="2.6" style={{ fill: 'none', stroke: 'var(--item-copper-dark)', strokeWidth: 1 }} />
                        </g>
                    ))}
                    {/* the unclipped side: 4 diamond pockets */}
                    {SEAT_Y.map((y, i) => (
                        <polygon key={`dm${i}`} data-part="diamond-pocket" points={`${DIAMOND.x - DIAMOND.hw},${y} ${DIAMOND.x},${y - DIAMOND.hh} ${DIAMOND.x + DIAMOND.hw},${y} ${DIAMOND.x},${y + DIAMOND.hh}`}
                            strokeLinejoin="round" style={{ fill: pocket, stroke: edge, strokeWidth: 1.5 }} />
                    ))}
                    {SEAT_Y.map((y, i) => unclippedSet.has(i + 1) && (
                        <g key={`gr${i}`} data-part="grid" data-position={i + 1}>
                            <ellipse cx={DIAMOND.x} cy={y} rx="22" ry="9" style={{ fill: 'var(--item-copper)', stroke: 'var(--item-copper-dark)', strokeWidth: 1.2 }} />
                            <ellipse cx={DIAMOND.x} cy={y} rx="13" ry="4" style={{ fill: 'none', stroke: 'var(--item-copper-dark)', strokeWidth: 1 }} />
                        </g>
                    ))}
                </g>
                {/* words and numbers stay upright, at the place the drawing puts them */}
                <g style={{ fill: 'var(--ink)', fontSize: 13, fontFamily: 'inherit' }} textAnchor="middle">
                    <text data-part="side-clipped" x={sx(-62)} y="-146" style={{ fontWeight: 600 }}>Clipped</text>
                    <text data-part="side-unclipped" x={sx(52)} y="-146" style={{ fontWeight: 600 }}>Unclipped</text>
                </g>
                {SEAT_Y.map((y, i) => {
                    const n = i + 1;
                    const edgeX = rim(y) + 11;
                    const labelC = cLabels[n];
                    const labelU = uLabels[n];
                    // the clipped side is the drawing's left, the unclipped side its right; notch down swaps them on the screen
                    const cx = sx(-edgeX), ux = sx(edgeX);
                    const cLeft = cx < 0;
                    const uLeft = ux < 0;
                    return (
                        <g key={`n${n}`} style={{ fill: 'var(--ink)', fontSize: 12 }}>
                            <text data-part="clipped-number" data-position={n} x={cx} y={sy(y) + 4} textAnchor="middle" style={{ fontWeight: clippedSet.has(n) ? 700 : 400 }}>{n}</text>
                            <text data-part="unclipped-number" data-position={n} x={ux} y={sy(y) + 4} textAnchor="middle" style={{ fontWeight: unclippedSet.has(n) ? 700 : 400 }}>{n}</text>
                            {labelC && (
                                <text data-part="clipped-label" data-position={n} x={cx + (cLeft ? -10 : 10)} y={sy(y) + 4} textAnchor={cLeft ? 'end' : 'start'} style={{ fill: 'var(--ink-muted)', fontSize: 11 }}>
                                    <title>{String(labelC)}</title>{clip(labelC)}
                                </text>
                            )}
                            {labelU && (
                                <text data-part="unclipped-label" data-position={n} x={ux + (uLeft ? -10 : 10)} y={sy(y) + 4} textAnchor={uLeft ? 'end' : 'start'} style={{ fill: 'var(--ink-muted)', fontSize: 11 }}>
                                    <title>{String(labelU)}</title>{clip(labelU)}
                                </text>
                            )}
                        </g>
                    );
                })}
                {boxNumber != null && boxNumber !== '' && (
                    <text data-part="box-number" x="0" y="160" textAnchor="middle" style={{ fill: 'var(--ink)', fontSize: 14, fontWeight: 700 }}>
                        Box {String(boxNumber)}
                    </text>
                )}
            </svg>
            {!forced && size !== 'small' && (
                <div role="group" aria-label="Notch position" style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 4 }}>
                    <button type="button" className="mff-btn mff-btn-small" aria-pressed={down} onClick={() => setChosen('down')}>Notch down</button>
                    <button type="button" className="mff-btn mff-btn-small" aria-pressed={!down} onClick={() => setChosen('up')}>Notch up</button>
                </div>
            )}
        </div>
    );
}
