// Colours of the physical-item viewers (GridBoxDiagram, PuckDiagram). A box's colour is data (a hex value of its record);
// everything else comes from the theme's --item-* variables. Shades are made in CSS (color-mix), so dark mode needs no code.
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

// the colour of a record if it is a hex value, else the fallback (a CSS variable); a value of any other shape is ignored
export const colourOr = (value, fallback) => (typeof value === 'string' && HEX.test(value.trim()) ? value.trim().toLowerCase() : fallback);

// pct percent darker / lighter than colour (a hex value or a var(--x))
export const darker = (colour, pct) => `color-mix(in srgb, ${colour} ${100 - pct}%, black)`;
export const lighter = (colour, pct) => `color-mix(in srgb, ${colour} ${100 - pct}%, white)`;

// readable text on a hex colour: dark ink on a light colour, white on a dark one. A variable (no hex) is taken as mid-light.
export function inkOn(colour) {
    const m = typeof colour === 'string' && HEX.exec(colour);
    if (!m) return 'var(--item-on-light)';
    let h = colour.slice(1);
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? 'var(--item-on-light)' : 'var(--item-on-dark)';
}
