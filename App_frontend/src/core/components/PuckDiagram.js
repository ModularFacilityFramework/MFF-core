import React, { useId, useState } from 'react';
import { beginDrag, endDrag, dragTakes, takeDragged } from './DragDrop';
import { colourOr, darker, lighter } from './itemColours';
import { bitePath } from './itemGeometry';
import { GridBoxArt } from './GridBoxDiagram';
import { PUCK_KINDS } from './puckKinds';
import { errorBox } from './plainStyles';
import PuckSide from './PuckSide';

// THE drawing of a puck (coreApi.ui.PuckDiagram): a round holder seen from above, its wells (or pin sockets) holding grid boxes
// (or pins). It is an item viewer, not a graph. The kind says which puck is drawn; every module that shows a puck (CryoEM, Lab, MX,
// Help) uses this one drawing. The numbers of each kind are measured from photographs of the real puck and are in puckKinds.js.
//
//   <coreApi.ui.PuckDiagram kind="mitegen-gen2-cryoem" positions={{ 1: { boxNumber: '629', colour: '#7b4fa3', label: 'Lysozyme',
//        clipped: [1], unclipped: [2] } }} selected={1} onSelect={(n) => setSelected(n)} />
//
//   kind        'mitegen-gen2-cryoem' (MiTeGen Gen 2.0 cryo-EM puck M-CEMG2-1, 12 wells, violet, clear lid with a slot),
//               'moldim-cryoem' (Molecular Dimensions cryo-EM puck, 11 wells, red, no lid) or
//               'unipuck' (the MX Unipuck, 16 pin sockets, dark). PuckDiagram.kinds lists them. An unknown kind shows a short notice.
//   positions   what is in each position: { number: { boxNumber, boxName, kind, colour, label, sample, clipped, unclipped } }. kind 'clipped4' draws
//               the box of 4 clipped grids (as GridBoxDiagram kind="clipped4"; clipped = [1..4]); boxName (a box with a name, not a number) is written
//               on the label of the well (long names are cut), and is the tooltip, in place of boxNumber.
//               Cryo-EM pucks: a grid box is drawn in the well as a small GridBoxDiagram, notch down, with its number on a small
//               white label at the top of the well; colour is the hex value of the box's record (none: grey); clipped / unclipped
//               (optional, positions 1-4) show which of its places hold a grid. Unipuck: a pin is a steel cap with a small dot in
//               colour. label (and sample / boxNumber) is the tooltip. A position not in the list is empty.
//   selected    the position that is chosen: a gold ring
//   onSelect    (position) => ... when a position is clicked (or Enter or Space on it). Not given: not clickable.
//   dropAccept, onDropWell, dropDisabled   (top view; core v0.1.436) drag and drop onto a position, with coreApi.ui.DragItem items:
//               onDropWell(n, { type, id, data }) is called when an item whose type is in dropAccept (a type or a list; not given: any) is dropped
//               on position n; the position shows an accent ring and data-over="true" while one is over it. dropDisabled: true, or a function
//               of n, for positions that take nothing. onDropWell not given: nothing is dropped.
//   positions[n].drag   { type, id, data, label }: what is in position n can be picked up and dragged (half opacity while dragged), to be dropped
//               on a DropZone or on another position (onDropWell). Not given: not draggable.
//   size        width in px (default 360)
//   view        'top' (default) or 'side': the SAME puck standing on a shelf seen from the front, a true elevation, at the SAME scale as the
//               top view (its width is the top view's diameter; same colours, rim and lid slot, all from puckKinds.js). It shows the round
//               barcode label with the letters of the puck's number engraved on its left and the digits on its right. Drawn for the kinds in
//               PuckDiagram.sideKinds; any other kind is drawn from the top. In the side view positions / selected / onSelect have no
//               meaning, and caption (the puck's number, e.g. AG03148) is engraved on the body instead of drawn under the puck.
//   caption     a short text (e.g. the puck's number) drawn under the puck, large enough to read at 90 px; not given: none

const shorten = (t, n = 7) => { const x = String(t); return x.length > n ? `${x.slice(0, n - 1)}…` : x; };   // a box name on the small label of a well
const toDeg = (r) => (r * 180) / Math.PI;
const tipOf = (n, item) => {
    if (!item || typeof item !== 'object') return `Position ${n}: empty`;
    const what = item.boxName != null && item.boxName !== '' ? `box ${item.boxName}` : item.boxNumber != null && item.boxNumber !== '' ? `box ${item.boxNumber}` : item.sample ? String(item.sample) : 'in place';
    return `Position ${n}: ${what}${item.label ? ` - ${item.label}` : ''}`;
};

export default function PuckDiagram({ kind = 'mitegen-gen2-cryoem', positions, selected, onSelect, size = 360, caption, view = 'top', dropAccept, onDropWell, dropDisabled }) {
    const gradient = `puck${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const [overPos, setOverPos] = useState(null);
    const [draggingPos, setDraggingPos] = useState(null);
    const k = PUCK_KINDS[kind];
    if (view === 'side' && k && k.side) return <PuckSide kind={kind} size={size} caption={caption} />;
    if (!k) return <div style={errorBox} role="alert">This puck kind is not drawn here: {String(kind)}.</div>;
    const items = positions && typeof positions === 'object' ? positions : {};
    const clickable = typeof onSelect === 'function';
    const u = k.R / 275;                                        // one drawing unit of the MiTeGen frame, for strokes and text
    const margin = 12 * u;
    const capText = caption != null && caption !== '' ? String(caption) : '';
    const capH = capText ? 0.3 * k.R * 2 : 0;                    // room under the puck for the caption
    const viewBox = `${k.cx - k.R - margin} ${k.cy - k.R - margin} ${2 * (k.R + margin)} ${2 * (k.R + margin) + capH}`;
    const wells = k.family === 'wells';
    const slot = k.lid;

    const droppable = typeof onDropWell === 'function';
    const dropOff = (n) => (typeof dropDisabled === 'function' ? !!dropDisabled(n) : !!dropDisabled);
    const hasDrag = (item) => !!item && typeof item === 'object' && !!item.drag && typeof item.drag === 'object';
    // the handlers of a position: it takes dropped items (onDropWell) and, when what is in it has `drag`, it can be dragged away
    const dnd = (n, item) => ({
        ...(droppable && !dropOff(n) ? {
            onDragOver: (e) => { if (dragTakes(dropAccept)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOverPos(n); } },
            onDragLeave: () => setOverPos((o) => (o === n ? null : o)),
            onDrop: (e) => { setOverPos(null); if (!dragTakes(dropAccept)) return; e.preventDefault(); const dropped = takeDragged(); if (dropped) onDropWell(n, dropped); }
        } : {}),
        ...(hasDrag(item) ? {
            draggable: true,
            onDragStart: (e) => { beginDrag(item.drag, e); setDraggingPos(n); },
            onDragEnd: () => { endDrag(); setDraggingPos(null); }
        } : {})
    });
    const hitArea = (n, item) => clickable || (droppable && !dropOff(n)) || hasDrag(item);

    const interactive = (n, tip, isSelected) => (clickable ? {
        role: 'button', tabIndex: 0, 'aria-label': tip, 'aria-pressed': isSelected,
        onClick: () => onSelect(n),
        onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n); } },
        style: { cursor: 'pointer' }
    } : {});

    // the lid: a faint white overlay on the whole puck, cut away at the slot and at the window over the screw; thin white lines on their edges
    const lid = slot && (() => {
        const half = (slot.slotRight - slot.slotLeft) / 2;
        const bottomY = k.cy + Math.sqrt(k.R * k.R - half * half);
        const c = slot.slotTopCentreY;
        const slotD = `M${slot.slotLeft},${bottomY.toFixed(1)} L${slot.slotLeft},${c} A${half},${half} 0 0 1 ${slot.slotRight},${c} L${slot.slotRight},${bottomY.toFixed(1)} A${k.R},${k.R} 0 0 1 ${slot.slotLeft},${bottomY.toFixed(1)} Z`;
        const circle = (x, y, r) => `M${x - r},${y} a${r},${r} 0 1 0 ${2 * r},0 a${r},${r} 0 1 0 ${-2 * r},0 Z`;
        return { slotD, discD: `${circle(k.cx, k.cy, k.R)} ${slotD} ${circle(k.screw.x, k.screw.y, k.screw.window)}` };
    })();

    return (
        <svg role="img" aria-label={k.label} viewBox={viewBox} style={{ width: size, maxWidth: '100%', height: 'auto', display: 'block' }}>
            <title>{k.label}</title>
            <defs>
                <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" style={{ stopColor: k.body[0] }} />
                    <stop offset="1" style={{ stopColor: k.body[1] }} />
                </linearGradient>
            </defs>
            <path data-part="body" d={bitePath({ cx: k.cx, cy: k.cy, R: k.R, bite: k.bite })} fill={`url(#${gradient})`} style={{ stroke: darker(k.body[1], 40), strokeWidth: 3 * u }} strokeLinejoin="round" />

            {/* holes of the metal, under the wells */}
            {k.smallHoles && k.smallHoles.map((h) => <circle key={`sh${h.x}`} data-part="hole" cx={h.x} cy={h.y} r={h.r} style={{ fill: k.wellFill }} />)}
            {k.bigHole && <g data-part="big-hole"><circle cx={k.bigHole.x} cy={k.bigHole.y} r={k.bigHole.r} style={{ fill: k.wellFill, stroke: lighter(k.body[0], 40), strokeWidth: 3 * u }} /></g>}
            {k.throughHole && <circle data-part="through-hole" cx={k.throughHole.x} cy={k.throughHole.y} r={k.throughHole.r} style={{ fill: 'var(--surface)', stroke: darker(k.body[1], 30), strokeWidth: 3 * u }} />}
            {k.darkHoles && k.darkHoles.map((h) => <circle key={`dh${h.x}`} data-part="hole" cx={h.x} cy={h.y} r={h.r} style={{ fill: k.wellFill }} />)}

            {wells ? k.wells.map((well) => {
                const item = items[well.n];
                const hasBox = item && typeof item === 'object';
                const tip = tipOf(well.n, item);
                const isSelected = selected === well.n;
                const theta = Math.atan2(well.y - k.cy, well.x - k.cx);
                const colour = hasBox ? colourOr(item.colour, 'var(--item-box-grey)') : null;
                const shown = !hasBox ? '' : item.boxName != null && item.boxName !== '' ? shorten(item.boxName) : item.boxNumber != null && item.boxNumber !== '' ? String(item.boxNumber) : '';
                const scale = (k.wellR - 2 * u) / 125;
                const labelW = Math.min(1.6 * k.wellR, Math.max(0.78 * k.wellR, (shown.length * 0.2 + 0.3) * k.wellR));
                const edge = darker(k.wellFill, 40);
                return (
                    <g key={`w${well.n}`} data-part="well" data-position={well.n} data-selected={isSelected ? 'true' : undefined} data-over={overPos === well.n ? 'true' : undefined} data-dragging={draggingPos === well.n ? 'true' : undefined} {...interactive(well.n, tip, isSelected)} {...dnd(well.n, item)}>
                        <title>{tip}</title>
                        {k.lobes && [1, -1].map((s) => (
                            <circle key={s} data-part="lobe" cx={well.x + k.wellR * Math.cos(theta + s * k.lobes.angle)} cy={well.y + k.wellR * Math.sin(theta + s * k.lobes.angle)} r={k.lobes.r}
                                style={{ fill: k.wellFill, stroke: edge, strokeWidth: 1.5 * u }} />
                        ))}
                        <circle cx={well.x} cy={well.y} r={k.wellR} style={{ fill: k.wellFill, stroke: edge, strokeWidth: 1.5 * u }} />
                        <circle cx={well.x} cy={well.y} r={k.wellR - 5 * u} style={{ fill: k.floorFill }} />
                        {hasBox ? (
                            <g data-part="box-top" style={draggingPos === well.n ? { opacity: 0.5 } : undefined}>
                                <g transform={`translate(${well.x} ${well.y}) scale(${scale})`}>
                                    <GridBoxArt base={colour} down kind={item.kind === 'clipped4' ? 'clipped4' : 'hybrid'} clippedSet={new Set((item.clipped || []).map(Number))} unclippedSet={new Set((item.unclipped || []).map(Number))} />
                                </g>
                                {shown && (
                                    <g data-part="box-label">
                                        <rect x={well.x - labelW / 2} y={well.y - k.wellR * 0.86} width={labelW} height={0.32 * k.wellR} rx={3 * u} style={{ fill: 'var(--item-on-dark)', stroke: edge, strokeWidth: u }} />
                                        <text data-part="box-number" x={well.x} y={well.y - k.wellR * 0.86 + 0.16 * k.wellR} textAnchor="middle" dominantBaseline="central"
                                            style={{ fill: 'var(--item-on-light)', fontSize: 0.24 * k.wellR, fontWeight: 700 }}>{shown}</text>
                                    </g>
                                )}
                            </g>
                        ) : (
                            <text data-part="empty-number" x={well.x} y={well.y} textAnchor="middle" dominantBaseline="central" style={{ fill: lighter(k.floorFill, 45), fontSize: 46 * u, fontWeight: 600 }}>{well.n}</text>
                        )}
                        {isSelected && <circle data-part="selection" cx={well.x} cy={well.y} r={k.wellR + 7 * u} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 6 * u }} />}
                        {overPos === well.n && <circle data-part="drop-ring" cx={well.x} cy={well.y} r={k.wellR + 7 * u} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 5 * u, strokeDasharray: `${12 * u} ${7 * u}` }} />}
                        {hitArea(well.n, item) && <circle cx={well.x} cy={well.y} r={k.wellR + 8 * u} style={{ fill: 'transparent' }} />}
                    </g>
                );
            }) : k.wells.map((well) => {
                // Unipuck: a steel ring round a dark hole; a pin in place is a steel cap with a small coloured dot
                const item = items[well.n];
                const hasPin = item && typeof item === 'object';
                const tip = tipOf(well.n, item);
                const isSelected = selected === well.n;
                return (
                    <g key={`s${well.n}`} data-part="socket" data-position={well.n} data-selected={isSelected ? 'true' : undefined} data-over={overPos === well.n ? 'true' : undefined} data-dragging={draggingPos === well.n ? 'true' : undefined} {...interactive(well.n, tip, isSelected)} {...dnd(well.n, item)}>
                        <title>{tip}</title>
                        <circle cx={well.x} cy={well.y} r={k.socketR} style={{ fill: 'var(--item-steel)', stroke: darker('var(--item-steel)', 45), strokeWidth: 1.5 * u }} />
                        <circle cx={well.x} cy={well.y} r={k.holeR} style={{ fill: 'var(--item-unipuck-b)' }} />
                        {hasPin && (
                            <g data-part="pin" style={draggingPos === well.n ? { opacity: 0.5 } : undefined}>
                                <circle cx={well.x} cy={well.y} r={k.holeR - 3 * u} style={{ fill: lighter('var(--item-steel)', 25), stroke: darker('var(--item-steel)', 45), strokeWidth: 2 * u }} />
                                <circle data-part="pin-dot" cx={well.x} cy={well.y} r={7 * u} style={{ fill: colourOr(item.colour, 'var(--item-box-grey)'), stroke: darker('var(--item-steel)', 55), strokeWidth: u }} />
                            </g>
                        )}
                        {isSelected && <circle data-part="selection" cx={well.x} cy={well.y} r={k.socketR + 6 * u} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 6 * u }} />}
                        {overPos === well.n && <circle data-part="drop-ring" cx={well.x} cy={well.y} r={k.socketR + 6 * u} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 5 * u, strokeDasharray: `${12 * u} ${7 * u}` }} />}
                        {hitArea(well.n, item) && <circle cx={well.x} cy={well.y} r={k.socketR + 8 * u} style={{ fill: 'transparent' }} />}
                    </g>
                );
            })}

            {/* the screw under the lid's window, the centre pin, the hex screw */}
            {k.screw && <g data-part="screw" style={{ pointerEvents: 'none' }}><circle cx={k.screw.x} cy={k.screw.y} r={k.screw.r} style={{ fill: lighter(k.body[0], 20), stroke: darker(k.body[1], 40), strokeWidth: 2 * u }} />
                <line x1={k.screw.x - k.screw.r * 0.7} y1={k.screw.y + k.screw.r * 0.3} x2={k.screw.x + k.screw.r * 0.7} y2={k.screw.y - k.screw.r * 0.3} style={{ stroke: darker(k.body[1], 40), strokeWidth: 3 * u, strokeLinecap: 'round' }} /></g>}
            {k.pin && <g data-part="centre-pin" style={{ pointerEvents: 'none' }}><circle cx={k.pin.x} cy={k.pin.y} r={k.pin.r} style={{ fill: lighter(k.body[0], 20), stroke: darker(k.body[1], 40), strokeWidth: 2 * u }} />
                <line x1={k.pin.x - k.pin.r * 0.7} y1={k.pin.y + k.pin.r * 0.3} x2={k.pin.x + k.pin.r * 0.7} y2={k.pin.y - k.pin.r * 0.3} style={{ stroke: darker(k.body[1], 40), strokeWidth: 3 * u, strokeLinecap: 'round' }} /></g>}
            {k.hexScrew && (
                <polygon data-part="hex-screw" style={{ fill: 'var(--item-steel)', stroke: darker('var(--item-steel)', 50), strokeWidth: 2 * u, pointerEvents: 'none' }} strokeLinejoin="round"
                    points={[0, 1, 2, 3, 4, 5].map((i) => `${(k.hexScrew.x + k.hexScrew.r * Math.cos(i * Math.PI / 3)).toFixed(1)},${(k.hexScrew.y + k.hexScrew.r * Math.sin(i * Math.PI / 3)).toFixed(1)}`).join(' ')} />
            )}

            {lid && (
                <g data-part="lid" style={{ pointerEvents: 'none' }}>
                    <path d={lid.discD} fillRule="evenodd" style={{ fill: 'var(--item-on-dark)', fillOpacity: 0.12 }} />
                    <circle cx={k.cx} cy={k.cy} r={k.R - 4 * u} style={{ fill: 'none', stroke: 'var(--item-on-dark)', strokeWidth: 1.5 * u, opacity: 0.7 }} />
                    <path d={lid.slotD} style={{ fill: 'none', stroke: 'var(--item-on-dark)', strokeWidth: 1.5 * u, opacity: 0.7 }} />
                    <circle cx={k.screw.x} cy={k.screw.y} r={k.screw.window} style={{ fill: 'none', stroke: 'var(--item-on-dark)', strokeWidth: 1.5 * u, opacity: 0.7 }} />
                </g>
            )}

            {/* the numbers: printed on the lid (MiTeGen), engraved reading outward (Molecular Dimensions), engraved beside each socket (Unipuck) */}
            {k.numbers.map((num) => {
                const rotate = k.rotateNumbers ? toDeg(Math.atan2(num.y - k.cy, num.x - k.cx)) : 0;
                return (
                    <text key={`n${num.n}`} data-part="number" data-position={num.n} x={num.x} y={num.y} textAnchor="middle" dominantBaseline="central"
                        transform={rotate ? `rotate(${rotate.toFixed(1)} ${num.x} ${num.y})` : undefined}
                        style={{ fill: k.family === 'pins' ? 'var(--item-steel)' : 'var(--item-on-dark)', fontSize: k.numberSize, fontWeight: 600, opacity: 0.88, pointerEvents: 'none' }}>{num.n}</text>
                );
            })}
            {capText && (
                <text data-part="caption" x={k.cx} y={k.cy + k.R + margin + capH * 0.5} textAnchor="middle" dominantBaseline="central"
                    style={{ fill: 'var(--ink)', fontSize: Math.min(capH * 0.45, (2 * k.R) / (Math.max(capText.length, 3) * 0.7)), fontWeight: 700 }}>{capText}</text>
            )}
        </svg>
    );
}

PuckDiagram.kinds = Object.keys(PUCK_KINDS);
PuckDiagram.sideKinds = Object.keys(PUCK_KINDS).filter((n) => PUCK_KINDS[n].side);
