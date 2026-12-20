// Shared outline of the physical-item drawings: a circle of radius R centred (cx, cy) with ONE round bite taken out of it
// (the notch of a grid box, a puck or a Unipuck). bite = { x, y, r } is the bite's centre (relative to the circle's centre) and radius.
// The path goes from the bite's end on the clockwise side the long way round the circle to its end on the other side, then back
// along the bite's own circle (through the inside of the outline). Whether that inner arc is the small or the large one of the
// bite's circle depends on whether its centre lies outside the chord (small) or inside (large): both are handled.
export function bitePath({ cx = 0, cy = 0, R, bite }) {
    const d = Math.hypot(bite.x, bite.y);
    const a = (R * R - bite.r * bite.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(R * R - a * a, 0));
    const ux = bite.x / d, uy = bite.y / d;
    const vx = -uy, vy = ux;                           // 90 degrees clockwise of the bite's direction (y points down)
    const f = (n) => n.toFixed(2);
    const cw = [cx + ux * a + vx * h, cy + uy * a + vy * h];
    const ccw = [cx + ux * a - vx * h, cy + uy * a - vy * h];
    const large = d < a ? 1 : 0;
    return `M${f(cw[0])},${f(cw[1])} A${R},${R} 0 1 1 ${f(ccw[0])},${f(ccw[1])} A${bite.r},${bite.r} 0 ${large} 0 ${f(cw[0])},${f(cw[1])} Z`;
}
