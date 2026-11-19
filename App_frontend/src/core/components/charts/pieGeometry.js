// Pure geometry for DrillDownPie - no React, no DOM, so it is trivially unit-testable.

// Same twelve colours the original app used, so ported charts keep their look.
export const DEFAULT_COLORS = [
    '#0088FE', '#00C49F', '#FFBB28', '#FF8042', '#8884D8', '#82CA9D',
    '#FFC658', '#FF6B6B', '#4ECDC4', '#95E1D3', '#F38181', '#AA96DA'
];

const TWO_PI = Math.PI * 2;

/**
 * Turns raw slices into drawable ones. Anything whose value is not a positive finite number is dropped
 * (a 0-sized slice has nothing to draw and would only clutter the legend).
 * @param {Array<{key?:any,name:string,value:number|string,color?:string,children?:Array}>} data
 * @returns {{ total:number, slices:Array }} angles are radians, 0 = 12 o'clock, clockwise
 */
export function buildSlices(data, colors = DEFAULT_COLORS) {
    const palette = Array.isArray(colors) && colors.length ? colors : DEFAULT_COLORS;
    const clean = (Array.isArray(data) ? data : [])
        .map((d) => ({ ...d, value: Number(d && d.value) }))
        .filter((d) => d && Number.isFinite(d.value) && d.value > 0);
    const total = clean.reduce((sum, d) => sum + d.value, 0);
    let angle = 0;
    const slices = clean.map((d, index) => {
        const fraction = d.value / total;
        const start = angle;
        angle += fraction * TWO_PI;
        return {
            ...d,
            key: d.key !== undefined && d.key !== null ? d.key : d.name,
            index,
            color: d.color || palette[index % palette.length],
            fraction,
            start,
            end: index === clean.length - 1 ? TWO_PI : angle, // no float drift on the last slice
            mid: (start + angle) / 2,
            whole: clean.length === 1
        };
    });
    return { total, slices };
}

export function polar(cx, cy, r, angle) {
    return [cx + r * Math.sin(angle), cy - r * Math.cos(angle)];
}

const fmt = (n) => Number(n.toFixed(3));

/** SVG path for one slice (a full ring/circle when it is the only slice). */
export function slicePath(cx, cy, outer, inner, start, end, whole = false) {
    if (whole) {
        const circle = (r, sweep) =>
            `M ${fmt(cx)} ${fmt(cy - r)} A ${r} ${r} 0 1 ${sweep} ${fmt(cx)} ${fmt(cy + r)} A ${r} ${r} 0 1 ${sweep} ${fmt(cx)} ${fmt(cy - r)} Z`;
        return inner > 0 ? `${circle(outer, 1)} ${circle(inner, 0)}` : circle(outer, 1);
    }
    const large = end - start > Math.PI ? 1 : 0;
    const [x1, y1] = polar(cx, cy, outer, start);
    const [x2, y2] = polar(cx, cy, outer, end);
    if (inner > 0) {
        const [x3, y3] = polar(cx, cy, inner, end);
        const [x4, y4] = polar(cx, cy, inner, start);
        return `M ${fmt(x1)} ${fmt(y1)} A ${outer} ${outer} 0 ${large} 1 ${fmt(x2)} ${fmt(y2)} L ${fmt(x3)} ${fmt(y3)} A ${inner} ${inner} 0 ${large} 0 ${fmt(x4)} ${fmt(y4)} Z`;
    }
    return `M ${fmt(cx)} ${fmt(cy)} L ${fmt(x1)} ${fmt(y1)} A ${outer} ${outer} 0 ${large} 1 ${fmt(x2)} ${fmt(y2)} Z`;
}

export const percentText = (fraction) => `${Math.round(fraction * 100)}%`;
