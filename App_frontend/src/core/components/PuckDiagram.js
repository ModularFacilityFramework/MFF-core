import React from 'react';
import { colourOr, darker, lighter, inkOn } from './itemColours';
import { errorBox } from './plainStyles';

// THE drawing of a puck (coreApi.ui.PuckDiagram): a round holder of wells, each well holding one grid box (or, for another kind,
// a cane or a pin), seen from above. It is an item viewer, not a graph. The kind says which puck is drawn; every module that shows
// a puck (CryoEM, Lab, MX, Help) uses this one drawing.
//
//   <coreApi.ui.PuckDiagram kind="mitegen-gen2-cryoem" positions={{ 1: { boxNumber: '629', colour: '#7b4fa3', label: 'Lysozyme' } }}
//        selected={1} onSelect={(n) => setSelected(n)} />
//
//   kind        which puck: 'mitegen-gen2-cryoem' (the MiTeGen Gen 2.0 cryo-EM puck, M-CEMG2-1, 12 wells, violet). More kinds come
//               when the facility names them; PuckDiagram.kinds lists the ones this core draws. An unknown kind shows a short notice.
//   positions   what is in each well: { position: { boxNumber, colour, label } }. colour is a hex value of the box's record (none: grey,
//               #C8CACD); label is the tooltip. A well that is not in the list is drawn empty, with its number faintly in it.
//   selected    the position that is chosen (drawn with a ring), if any
//   onSelect    (position) => ... when a well is clicked (or Enter or Space on it). Not given: the wells are not clickable.
//   size        width in px (default 360)
// A grid box in a well is drawn as its top: a disc in the box's colour with the position number and the box number on it.
// mitegen-gen2-cryoem: wells 1 to 8 on the outside with their numbers engraved on the rim beside them, 9 to 12 inside; two round
// notches in the rim (top and bottom); a clear lid with a slot from the top rim down to near the centre, drawn as a faint outline;
// a screw in the centre. Colours: the puck's own violet and the theme's --item-* variables.

const point = (name, x, y) => ({ n: name, x, y });
const PUCK_KINDS = {
    'mitegen-gen2-cryoem': {
        label: 'MiTeGen Gen 2.0 cryo-EM puck (M-CEMG2-1)',
        frame: 1850, cx: 925, cy: 925, radius: 900,
        colour: 'var(--item-puck-violet)',
        wellRadius: 158,
        lobe: { r: 40 },                                   // the two tweezer slots of a well
        notches: [{ angle: -90, r: 75 }, { angle: 90, r: 75 }],
        wells: [
            point(1, 1140, 380), point(2, 1500, 680), point(3, 1520, 1110), point(4, 1100, 1400),
            point(5, 650, 1400), point(6, 250, 1040), point(7, 300, 640), point(8, 680, 380),
            point(9, 1110, 700), point(10, 1080, 1080), point(11, 650, 1080), point(12, 690, 700)
        ],
        numbered: [1, 2, 3, 4, 5, 6, 7, 8],                 // engraved on the rim
        lid: { slotHalf: 150, slotEndY: 810, radius: 885 }, // slot 300 wide, rounded end centred at y 810, so down to y 960
        screw: { r: 70 }
    }
};

// the rim with a round bite out of it at each notch. The bite's centre is on the rim, so its end points are at a = R - r^2 / 2R, h = sqrt(R^2 - a^2).
export function rimPath(kind) {
    const { cx, cy, radius: R, notches } = kind;
    const f = (n) => n.toFixed(1);
    const order = [...notches].sort((p, q) => p.angle - q.angle);          // clockwise on the screen (y points down)
    const pts = order.map(({ angle, r }) => {
        const t = (angle * Math.PI) / 180;
        const a = R - (r * r) / (2 * R);
        const h = Math.sqrt(R * R - a * a);
        const [ux, uy] = [Math.cos(t), Math.sin(t)];
        const [vx, vy] = [-uy, ux];
        return { r, enter: [cx + ux * a - vx * h, cy + uy * a - vy * h], exit: [cx + ux * a + vx * h, cy + uy * a + vy * h] };
    });
    // exit of one bite, clockwise along the rim to the entry of the next, then through the bite (the concave arc)
    let d = `M${f(pts[0].exit[0])},${f(pts[0].exit[1])}`;
    for (let i = 0; i < pts.length; i += 1) {
        const next = pts[(i + 1) % pts.length];
        d += ` A${R},${R} 0 0 1 ${f(next.enter[0])},${f(next.enter[1])} A${next.r},${next.r} 0 0 0 ${f(next.exit[0])},${f(next.exit[1])}`;
    }
    return `${d} Z`;
}

// the clear lid: a faint disc outline with the slot cut from the top rim down to near the centre
function lidPath(kind) {
    const { cx, cy } = kind;
    const { slotHalf, slotEndY, radius } = kind.lid;
    const edgeY = cy - Math.sqrt(radius * radius - slotHalf * slotHalf);
    const x1 = cx - slotHalf, x2 = cx + slotHalf;
    return `M${x1},${edgeY.toFixed(1)} L${x1},${slotEndY} A${slotHalf},${slotHalf} 0 0 0 ${x2},${slotEndY} L${x2},${edgeY.toFixed(1)} A${radius},${radius} 0 1 1 ${x1},${edgeY.toFixed(1)} Z`;
}

// the two tweezer slots of a well sit on opposite sides, along the ring (at right angles to the way to the puck's centre)
function lobesOf(kind, well) {
    const dx = well.x - kind.cx, dy = well.y - kind.cy;
    const len = Math.hypot(dx, dy) || 1;
    const tx = -dy / len, ty = dx / len;
    return [1, -1].map((s) => ({ x: well.x + s * tx * kind.wellRadius, y: well.y + s * ty * kind.wellRadius }));
}

const sizeOfText = (text) => { const l = String(text).length; return l <= 3 ? 84 : l <= 5 ? 64 : 48; };

export default function PuckDiagram({ kind = 'mitegen-gen2-cryoem', positions, selected, onSelect, size = 360 }) {
    const k = PUCK_KINDS[kind];
    if (!k) return <div style={errorBox} role="alert">This puck kind is not drawn here: {String(kind)}.</div>;
    const body = k.colour;
    const recess = darker(body, 42);
    const edge = darker(body, 55);
    const engraved = lighter(body, 55);
    const items = positions && typeof positions === 'object' ? positions : {};
    const clickable = typeof onSelect === 'function';
    const select = (n) => clickable && onSelect(n);

    return (
        <svg role="img" aria-label={k.label} viewBox={`0 0 ${k.frame} ${k.frame}`} style={{ width: size, maxWidth: '100%', height: 'auto', display: 'block' }}>
            <title>{k.label}</title>
            <path data-part="rim" d={rimPath(k)} style={{ fill: body, stroke: edge, strokeWidth: 14 }} strokeLinejoin="round" />
            {/* the numbers engraved on the rim, beside wells 1 to 8, further out than the well */}
            {k.wells.filter((w) => k.numbered.includes(w.n)).map((w) => {
                const dx = w.x - k.cx, dy = w.y - k.cy;
                const dist = Math.hypot(dx, dy);
                const at = k.radius - 34;      // all on the rim, just inside its edge (wells 6 and 7 leave no more room than this)
                return (
                    <text key={`e${w.n}`} data-part="engraved-number" data-position={w.n} x={k.cx + (dx / dist) * at} y={k.cy + (dy / dist) * at} textAnchor="middle" dominantBaseline="central"
                        style={{ fill: engraved, fontSize: 58, fontWeight: 600 }}>{w.n}</text>
                );
            })}
            {/* wells: the strokes of every well and slot first, then their fill, so each well and its two slots read as one shape */}
            <g data-part="well-outlines" style={{ fill: edge, stroke: edge, strokeWidth: 14 }}>
                {k.wells.map((w) => (
                    <g key={`o${w.n}`}>
                        <circle cx={w.x} cy={w.y} r={k.wellRadius} />
                        {lobesOf(k, w).map((l, i) => <circle key={i} cx={l.x} cy={l.y} r={k.lobe.r} />)}
                    </g>
                ))}
            </g>
            {k.wells.map((w) => {
                const item = items[w.n];
                const hasBox = item && typeof item === 'object';
                const colour = hasBox ? colourOr(item.colour, 'var(--item-box-grey)') : null;
                const shown = hasBox && item.boxNumber != null && item.boxNumber !== '' ? String(item.boxNumber) : '';
                const tip = hasBox ? `Position ${w.n}${shown ? `: box ${shown}` : ''}${item.label ? ` - ${item.label}` : ''}` : `Position ${w.n}: empty`;
                const isSelected = selected === w.n;
                const interactive = clickable ? {
                    role: 'button', tabIndex: 0, 'aria-label': tip, 'aria-pressed': isSelected,
                    onClick: () => select(w.n),
                    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(w.n); } },
                    style: { cursor: 'pointer' }
                } : {};
                return (
                    <g key={`w${w.n}`} data-part="well" data-position={w.n} data-selected={isSelected ? 'true' : undefined} {...interactive}>
                        <title>{tip}</title>
                        <circle cx={w.x} cy={w.y} r={k.wellRadius} style={{ fill: recess }} />
                        {lobesOf(k, w).map((l, i) => <circle key={i} cx={l.x} cy={l.y} r={k.lobe.r} style={{ fill: recess }} />)}
                        {hasBox ? (
                            <g data-part="box-top">
                                <circle cx={w.x} cy={w.y} r={k.wellRadius - 14} style={{ fill: colour, stroke: darker(colour, 45), strokeWidth: 8 }} />
                                <text x={w.x} y={w.y - 52} textAnchor="middle" dominantBaseline="central" style={{ fill: inkOn(colour), fontSize: 54, fontWeight: 500 }} data-part="position-number">{w.n}</text>
                                {shown && <text x={w.x} y={w.y + 34} textAnchor="middle" dominantBaseline="central" style={{ fill: inkOn(colour), fontSize: sizeOfText(shown), fontWeight: 700 }} data-part="box-number">{shown}</text>}
                            </g>
                        ) : (
                            <text x={w.x} y={w.y} textAnchor="middle" dominantBaseline="central" style={{ fill: engraved, fontSize: 70, fontWeight: 500, opacity: 0.8 }} data-part="empty-number">{w.n}</text>
                        )}
                        {isSelected && <circle data-part="selection" cx={w.x} cy={w.y} r={k.wellRadius + 34} style={{ fill: 'none', stroke: 'var(--brand)', strokeWidth: 22 }} />}
                        {clickable && <circle cx={w.x} cy={w.y} r={k.wellRadius + 30} style={{ fill: 'transparent' }} />}
                    </g>
                );
            })}
            {/* the clear lid with its slot, over the puck, faint; the screw in the middle */}
            <path data-part="lid" d={lidPath(k)} style={{ fill: 'none', stroke: lighter(body, 60), strokeWidth: 9, opacity: 0.7, pointerEvents: 'none' }} strokeLinejoin="round" />
            <g data-part="screw" style={{ pointerEvents: 'none' }}>
                <circle cx={k.cx} cy={k.cy} r={k.screw.r} style={{ fill: lighter(body, 25), stroke: edge, strokeWidth: 10 }} />
                <line x1={k.cx - k.screw.r * 0.7} y1={k.cy + k.screw.r * 0.3} x2={k.cx + k.screw.r * 0.7} y2={k.cy - k.screw.r * 0.3} style={{ stroke: edge, strokeWidth: 16, strokeLinecap: 'round' }} />
            </g>
        </svg>
    );
}

PuckDiagram.kinds = Object.keys(PUCK_KINDS);
