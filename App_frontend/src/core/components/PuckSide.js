import React, { useId } from 'react';
import { darker, lighter } from './itemColours';
import { errorBox } from './plainStyles';

// The SIDE view of a puck (coreApi.ui.PuckDiagram view="side"): the puck standing on a shelf, seen straight from the front, a true
// elevation. Drawn from a photograph of the MiTeGen Gen 2.0 puck taken obliquely from above (the user's photo of 23/12/2026):
//   tilt     the top face is an ellipse, minor / major axis 0.77 (the labels of wells 3, 4, 5, 6, 10, 11 fitted to the top view
//            give 0.76, the width of the lid and its front edge 0.77): the camera is 50 degrees above the horizontal.
//   height   the wall seen in the photo is 170 px tall, the lid band 45 px; the photo shows 1.7 px per unit of the top view; a
//            vertical size is shortened by cos 50 = 0.64, so the wall is 170 / (1.7 x 0.64) = 155 units of a 550 unit
//            diameter (0.28), the lid 41 units (0.075). The puck is 0.36 of its diameter high: a squat cylinder.
// The numbers are in D = 1000 units (the diameter), so a change is made here, in one table. Only kinds whose shape is known are here;
// the others are drawn from the top (PuckDiagram does that).
export const PUCK_SIDES = {
    'mitegen-gen2-cryoem': {
        label: 'MiTeGen Gen 2.0 cryo-EM puck, side view',
        body: ['var(--item-puck-blue-a)', 'var(--item-puck-blue-b)'],
        well: 'var(--item-puck-blue-well)',
        lid: 'var(--item-puck-lid)',
        lidH: 75, bodyH: 285,                         // the clear lid on top, the anodised body under it
        slot: 250,                                    // the slot of the lid seen from the front: 0.25 of the diameter wide
        labelR: 100, labelY: 0.56,                    // the round barcode label: radius, and its centre as a part of the body's height
        engraved: [{ x: 190, text: 'MTG' }, { x: 810, text: null }]   // text: null = the puck's number (caption)
    }
};

// a small fixed pattern of squares for the barcode (a data matrix): the same every time
const matrix = (n) => {
    const out = [];
    for (let r = 0; r < n; r += 1) {
        for (let c = 0; c < n; c += 1) {
            const edge = c === 0 || r === n - 1;                                  // the solid L of a data matrix
            const alt = (r === 0 && c % 2 === 0) || (c === n - 1 && r % 2 === 1); // the dotted opposite sides
            const hash = ((r * 7 + c * 13 + r * c * 5) % 3) !== 0;
            if (edge || alt || (r > 0 && c > 0 && r < n - 1 && c < n - 1 && hash)) out.push([r, c]);
        }
    }
    return out;
};

export default function PuckSide({ kind, size = 360, caption }) {
    const id = `ps${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const k = PUCK_SIDES[kind];
    if (!k) return <div style={errorBox} role="alert">This puck kind has no side view: {String(kind)}.</div>;
    const W = 1000;
    const H = k.lidH + k.bodyH;
    const m = 12;
    const r = 26;                                                            // rounded foot
    const text = caption != null && caption !== '' ? String(caption) : '';
    const cy = k.lidH + k.labelY * k.bodyH;
    const cell = (2 * k.labelR * 0.6) / 11;
    const ox = W / 2 - 5.5 * cell;
    const oy = cy - 5.5 * cell;
    const engraveY = k.lidH + 0.64 * k.bodyH;
    const bodyD = `M0,${k.lidH} H${W} V${H - r} Q${W},${H} ${W - r},${H} H${r} Q0,${H} 0,${H - r} Z`;
    return (
        <svg role="img" aria-label={k.label} viewBox={`${-m} ${-m} ${W + 2 * m} ${H + 2 * m}`} style={{ width: size, maxWidth: '100%', height: 'auto', display: 'block' }}>
            <title>{k.label}</title>
            <defs>
                <linearGradient id={`${id}b`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" style={{ stopColor: k.body[1] }} />
                    <stop offset="0.3" style={{ stopColor: k.body[0] }} />
                    <stop offset="0.7" style={{ stopColor: k.body[0] }} />
                    <stop offset="1" style={{ stopColor: k.body[1] }} />
                </linearGradient>
                <linearGradient id={`${id}l`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" style={{ stopColor: darker(k.lid, 22) }} />
                    <stop offset="0.35" style={{ stopColor: lighter(k.lid, 25) }} />
                    <stop offset="0.7" style={{ stopColor: k.lid }} />
                    <stop offset="1" style={{ stopColor: darker(k.lid, 28) }} />
                </linearGradient>
            </defs>

            <path data-part="body" d={bodyD} fill={`url(#${id}b)`} style={{ stroke: darker(k.body[1], 40), strokeWidth: 3 }} strokeLinejoin="round" />
            <line x1="6" x2={W - 6} y1={H - 12} y2={H - 12} style={{ stroke: darker(k.body[1], 35), strokeWidth: 2, opacity: 0.6 }} />

            {/* the lid: a lighter band over the top of the body, with the slot cut in it at the front */}
            <path data-part="lid" d={`M0,${k.lidH} V12 Q0,0 12,0 H${W - 12} Q${W},0 ${W},12 V${k.lidH} Z`} fill={`url(#${id}l)`} style={{ stroke: darker(k.lid, 45), strokeWidth: 2 }} />
            <rect data-part="slot" x={(W - k.slot) / 2} y={0} width={k.slot} height={k.lidH + 30} style={{ fill: k.well, stroke: darker(k.well, 40), strokeWidth: 2 }} />

            {/* the round barcode label of the side: a brass disc with a data matrix */}
            <g data-part="label">
                <circle cx={W / 2} cy={cy} r={k.labelR} style={{ fill: 'var(--item-brass)', stroke: 'var(--item-brass-dark)', strokeWidth: 4 }} />
                <circle cx={W / 2} cy={cy} r={k.labelR - 10} style={{ fill: lighter('var(--item-brass)', 35), stroke: 'var(--item-brass-dark)', strokeWidth: 1.5 }} />
                {matrix(11).map(([row, col]) => (
                    <rect key={`${row}-${col}`} x={ox + col * cell} y={oy + row * cell} width={cell * 0.92} height={cell * 0.92} style={{ fill: 'var(--item-on-light)' }} />
                ))}
            </g>

            {/* engraved: MTG on the left, the puck's number on the right */}
            {k.engraved.map((e, i) => {
                const t = e.text == null ? text : e.text;
                return t ? (
                    <text key={i} data-part={e.text == null ? 'number' : 'maker'} x={e.x} y={engraveY} textAnchor="middle" dominantBaseline="central"
                        style={{ fill: 'var(--item-on-dark)', opacity: 0.85, fontSize: 58, fontWeight: 600, letterSpacing: 4 }}>{t}</text>
                ) : null;
            })}
        </svg>
    );
}
