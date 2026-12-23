import React, { useId } from 'react';
import { darker, lighter } from './itemColours';
import { PUCK_KINDS } from './puckKinds';
import { errorBox } from './plainStyles';

// The SIDE view of a puck (coreApi.ui.PuckDiagram view="side"): the same puck as the top view, standing on a shelf, seen straight from the
// front, a true elevation. It is built from the same definition as the top view (puckKinds.js: the colours, the diameter 2R, the lid slot,
// and the `side` heights), in the same units and with the same margin, so at one size both views are drawn at one scale and cannot differ.
// How the heights were found (the user's oblique photo of 23/12/2026) is written beside `side` in puckKinds.js: the puck is 0.36 of its
// diameter high.
//
// The number of the puck (caption, e.g. AG03148) is engraved either side of the round barcode label: its letters on the left, its digits
// on the right (no letters: digits only, on the right).

// the letters at the start of a puck number and the rest
export const splitNumber = (text) => {
    const m = /^([A-Za-z]*)(.*)$/.exec(String(text == null ? '' : text).trim());
    return { letters: m[1], digits: m[2] };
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
    const k = PUCK_KINDS[kind];
    if (!k || !k.side) return <div style={errorBox} role="alert">This puck kind has no side view: {String(kind)}.</div>;
    const { lidH, bodyH, labelR, labelY } = k.side;
    const u = k.R / 275;                                       // the same drawing unit as the top view
    const margin = 12 * u;
    const D = 2 * k.R;
    const H = lidH + bodyH;
    const foot = 12 * u;                                       // the rounded foot
    const { letters, digits } = splitNumber(caption);
    const cy = lidH + labelY * bodyH;
    const cell = (2 * labelR * 0.6) / 11;
    const ox = D / 2 - 5.5 * cell;
    const oy = cy - 5.5 * cell;
    const half = k.lid ? (k.lid.slotRight - k.lid.slotLeft) / 2 : 0;
    const slotX = k.lid ? k.lid.slotLeft - (k.cx - k.R) : 0;   // the slot, as in the top view, measured from the left edge of the puck
    const edge = darker(k.body[1], 40);
    const bodyD = `M0,${lidH} H${D} V${H - foot} Q${D},${H} ${D - foot},${H} H${foot} Q0,${H} 0,${H - foot} Z`;
    const lidD = `M0,${lidH} V${6 * u} Q0,0 ${6 * u},0 H${D - 6 * u} Q${D},0 ${D},${6 * u} V${lidH} Z`;
    const textStyle = { fill: 'var(--item-on-dark)', opacity: 0.9, fontSize: 30 * u, fontWeight: 700, letterSpacing: 1.5 * u };
    const engraveY = lidH + 0.58 * bodyH;
    return (
        <svg role="img" aria-label={k.label} viewBox={`${-margin} ${-margin} ${D + 2 * margin} ${H + 2 * margin}`} style={{ width: size, maxWidth: '100%', height: 'auto', display: 'block' }}>
            <title>{`${k.label}, side view`}</title>
            <defs>
                <linearGradient id={`${id}b`} x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0" style={{ stopColor: k.body[1] }} />
                    <stop offset="0.3" style={{ stopColor: k.body[0] }} />
                    <stop offset="0.7" style={{ stopColor: k.body[0] }} />
                    <stop offset="1" style={{ stopColor: k.body[1] }} />
                </linearGradient>
            </defs>

            <path data-part="body" d={bodyD} fill={`url(#${id}b)`} style={{ stroke: edge, strokeWidth: 3 * u }} strokeLinejoin="round" />

            {/* the lid: the body's colour under the same faint white overlay as the top view, with the slot cut in it at the front */}
            <g data-part="lid">
                <path d={lidD} fill={`url(#${id}b)`} />
                <path d={lidD} style={{ fill: 'var(--item-on-dark)', fillOpacity: 0.22, stroke: 'var(--item-on-dark)', strokeOpacity: 0.7, strokeWidth: 1.5 * u }} />
            </g>
            {k.lid && <rect data-part="slot" x={slotX} y={-1} width={2 * half} height={lidH + 10 * u} style={{ fill: k.wellFill, stroke: edge, strokeWidth: 2 * u }} />}

            {/* the round barcode label of the side: a brass disc with a data matrix */}
            <g data-part="label">
                <circle cx={D / 2} cy={cy} r={labelR} style={{ fill: 'var(--item-brass)', stroke: 'var(--item-brass-dark)', strokeWidth: 2.5 * u }} />
                <circle cx={D / 2} cy={cy} r={labelR - 5 * u} style={{ fill: lighter('var(--item-brass)', 35), stroke: 'var(--item-brass-dark)', strokeWidth: u }} />
                {matrix(11).map(([row, col]) => (
                    <rect key={`${row}-${col}`} x={ox + col * cell} y={oy + row * cell} width={cell * 0.92} height={cell * 0.92} style={{ fill: 'var(--item-on-light)' }} />
                ))}
            </g>

            {/* the puck's number: letters left of the label, digits right of it */}
            {letters && <text data-part="letters" x={D * 0.2} y={engraveY} textAnchor="middle" dominantBaseline="central" style={textStyle}>{letters}</text>}
            {digits && <text data-part="digits" x={D * 0.8} y={engraveY} textAnchor="middle" dominantBaseline="central" style={textStyle}>{digits}</text>}
        </svg>
    );
}
