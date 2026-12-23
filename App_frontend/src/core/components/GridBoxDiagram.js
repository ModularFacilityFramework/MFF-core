import React from 'react';
import { usePageState } from '../hooks/usePageState';
import { colourOr, darker } from './itemColours';
import { bitePath } from './itemGeometry';

// THE drawing of a cryo-EM grid box (coreApi.ui.GridBoxDiagram): the NanoSoft Hybrid Grid Box (SKU 14011042), the only grid box
// type the facility uses, seen from above. It is an item viewer, not a graph. Every module that shows a grid box (CryoEM, Lab, MX,
// Help) uses this one drawing; none draws its own.
//
//   <coreApi.ui.GridBoxDiagram boxNumber="629" colour="#7b4fa3" clipped={[1, 3]} unclipped={[2]}
//        clippedLabels={{ 1: 'Lysozyme' }} unclippedLabels={{ 2: 'Apoferritin' }} />
//
//   kind             'hybrid' (default: the NanoSoft Hybrid Grid Box described above) or 'clipped4' (core v0.1.437: the box of 4 clipped
//                    grids, identified by a NAME, not a number). GridBoxDiagram.kinds lists them. The clipped4 box has the same round outline,
//                    notch, centre hole and colours; 4 pockets in 2 rows of 2, numbered 1 to 4 (notch up: 1 top left, 2 top right, 3 bottom
//                    left, 4 bottom right), each holding one autogrid (copper) or empty. `clipped` says which are in place; `unclipped` and
//                    the words Clipped / Unclipped do not exist for it. Its geometry is a sensible drawing, not yet measured from a photograph.
//   boxName          the box's name, shown under the drawing as written (the clipped4 box has no number); not given: boxNumber as "Box 629"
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
const NOTCH = { x: 0, y: -125, r: 20 };            // exactly on the line between the clipped and the unclipped side
const SEAT_Y = [-74, -30, 22, 66];                 // positions 1 to 4
const CLIPPED_POCKETS = [{ x: -74, y: -85, w: 40, h: 77 }, { x: -74, y: 0, w: 40, h: 82 }];
const SEAT = { x: -88, w: 68, h: 14 };
const DIAMOND = { x: 47, hw: 35, hh: 20 };
const THROUGH = [{ x: 2, y: -54, r: 14 }, { x: 96, y: -2, r: 11 }, { x: -1, y: 92, r: 11 }];
const SHALLOW = [{ x: -104, y: -2, r: 11 }, { x: 87, y: -56, r: 10 }, { x: 88, y: 52, r: 10 }];
const POSITIONS = [1, 2, 3, 4];

// the outline: circle R with a round bite (the notch) taken out of the rim. Exported for the test.
export const outlinePath = () => bitePath({ R, bite: NOTCH });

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

// the box of 4 clipped grids ('clipped4'): 4 pockets in 2 rows of 2 round the centre hole; position n is at SEATS4[n - 1] (notch up)
export const GRID_BOX_KINDS = ['hybrid', 'clipped4'];
const SEATS4 = [{ x: -50, y: -56 }, { x: 50, y: -56 }, { x: -50, y: 56 }, { x: 50, y: 56 }];
const POCKET4 = { w: 76, h: 48 };

// the box itself (no words): exported for PuckDiagram, which draws a small one, notch down, in a well
export function GridBoxArt({ base, down, clippedSet = new Set(), unclippedSet = new Set(), kind = 'hybrid' }) {
    const pocket = darker(base, 24);
    const seat = darker(base, 42);
    const edge = darker(base, 50);
    if (kind === 'clipped4') {
        return (
            <g transform={down ? 'rotate(180)' : undefined}>
                <path data-part="outline" d={outlinePath()} style={{ fill: base, stroke: edge, strokeWidth: 2.5 }} />
                <circle data-part="centre-hole" cx="0" cy="0" r="22" style={{ fill: pocket, stroke: edge, strokeWidth: 1.5 }} />
                <circle data-part="centre-bore" cx="0" cy="0" r="12" style={{ fill: 'var(--surface)', stroke: edge, strokeWidth: 1.5 }} />
                {SEATS4.map((p, i) => (
                    <g key={`p${i}`} data-part="clipped-pocket" data-position={i + 1}>
                        <rect x={p.x - POCKET4.w / 2} y={p.y - POCKET4.h / 2} width={POCKET4.w} height={POCKET4.h} rx="9" style={{ fill: pocket, stroke: edge, strokeWidth: 1.5 }} />
                        <rect data-part="seat" x={p.x - 30} y={p.y - 7} width="60" height="14" rx="5" style={{ fill: seat, stroke: edge, strokeWidth: 1 }} />
                        {clippedSet.has(i + 1) && (
                            <g data-part="autogrid" data-position={i + 1}>
                                <ellipse cx={p.x} cy={p.y} rx="30" ry="6" style={{ fill: 'var(--item-copper)', stroke: 'var(--item-copper-dark)', strokeWidth: 1.2 }} />
                                <ellipse cx={p.x} cy={p.y} rx="21" ry="2.6" style={{ fill: 'none', stroke: 'var(--item-copper-dark)', strokeWidth: 1 }} />
                            </g>
                        )}
                    </g>
                ))}
            </g>
        );
    }
    return (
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
    );
}

export default function GridBoxDiagram({ boxNumber, boxName, kind = 'hybrid', colour, clipped, unclipped, clippedLabels, unclippedLabels, orientation, size = 'normal', rememberAs = 'core.gridBoxDiagram.orientation' }) {
    const [chosen, setChosen] = usePageState(rememberAs, 'down', { validate: ORIENTATIONS });
    const forced = ORIENTATIONS.includes(orientation);
    const way = forced ? orientation : chosen;
    const down = way === 'down';
    const base = colourOr(colour, GRID_BOX_COLOUR);
    const clippedSet = asSet(clipped);
    const four = kind === 'clipped4';
    const unclippedSet = four ? new Set() : asSet(unclipped);
    const cLabels = { ...labelsIn(clipped), ...(clippedLabels || {}) };
    const uLabels = four ? {} : { ...labelsIn(unclipped), ...(unclippedLabels || {}) };
    const hasLabels = POSITIONS.some((n) => cLabels[n] || uLabels[n]);

    // a point of the drawing as it lands on the screen: notch down turns it 180 degrees about the centre
    const sx = (x) => (down ? -x : x);
    const sy = (y) => (down ? -y : y);
    const half = hasLabels ? 235 : 150;
    const viewBox = `${-half} -165 ${2 * half} 335`;
    const rim = (y) => Math.sqrt(Math.max(R * R - y * y, 0));      // x of the rim at height y

    // the box's name: boxName, else (clipped4, which has no number) boxNumber as the name; shown as written
    const nameText = boxName != null && boxName !== '' ? String(boxName) : four && boxNumber != null && boxNumber !== '' ? String(boxNumber) : '';
    const hasName = nameText !== '';
    const named = hasName ? `Grid box ${nameText}` : boxNumber != null && boxNumber !== '' ? `Grid box ${boxNumber}` : 'Grid box';
    const inUse = (set) => [...set].sort((a, b) => a - b).join(', ') || 'none';
    const summary = four ? `Clipped grid box (4 positions)${hasName ? ` ${nameText}` : ''}, notch ${down ? 'down' : 'up'}; positions in use: ${inUse(clippedSet)}` : `${named}, notch ${down ? 'down' : 'up'}; clipped positions in use: ${inUse(clippedSet)}; unclipped positions in use: ${inUse(unclippedSet)}`;

    return (
        <div style={{ display: 'inline-block', maxWidth: '100%' }}>
            <svg role="img" aria-label={summary} viewBox={viewBox} style={{ width: SIZES[size] || size, maxWidth: '100%', height: 'auto', display: 'block' }}>
                <title>{summary}</title>
                <GridBoxArt base={base} down={down} clippedSet={clippedSet} unclippedSet={unclippedSet} kind={kind} />
                {/* words and numbers stay upright, at the place the drawing puts them */}
                {!four && (
                    <g style={{ fill: 'var(--ink)', fontSize: 13, fontFamily: 'inherit' }} textAnchor="middle">
                        <text data-part="side-clipped" x={sx(-62)} y="-146" style={{ fontWeight: 600 }}>Clipped</text>
                        <text data-part="side-unclipped" x={sx(52)} y="-146" style={{ fontWeight: 600 }}>Unclipped</text>
                    </g>
                )}
                {four && SEATS4.map((p, i) => {
                    // the clipped4 box: each number and label sits outside the rim on the row of its pocket; the left column of the drawing on the left
                    const n = i + 1;
                    const x = sx(p.x < 0 ? -(rim(p.y) + 11) : rim(p.y) + 11);
                    const left = x < 0;
                    return (
                        <g key={`n${n}`} style={{ fill: 'var(--ink)', fontSize: 12 }}>
                            <text data-part="clipped-number" data-position={n} x={x} y={sy(p.y) + 4} textAnchor="middle" style={{ fontWeight: clippedSet.has(n) ? 700 : 400 }}>{n}</text>
                            {cLabels[n] && (
                                <text data-part="clipped-label" data-position={n} x={x + (left ? -10 : 10)} y={sy(p.y) + 4} textAnchor={left ? 'end' : 'start'} style={{ fill: 'var(--ink-muted)', fontSize: 11 }}>
                                    <title>{String(cLabels[n])}</title>{clip(cLabels[n])}
                                </text>
                            )}
                        </g>
                    );
                })}
                {!four && SEAT_Y.map((y, i) => {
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
                {hasName ? (
                    <text data-part="box-name" x="0" y="160" textAnchor="middle" style={{ fill: 'var(--ink)', fontSize: 14, fontWeight: 700 }}>{clip(nameText, 28)}<title>{nameText}</title></text>
                ) : boxNumber != null && boxNumber !== '' && (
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

GridBoxDiagram.kinds = GRID_BOX_KINDS;
