// A colour is a theme role (accent, ok, warn, danger, muted) or an index 0-9 into the theme's chart palette.
const ROLE_COLOURS = { accent: 'var(--brand)', ok: 'var(--status-ok)', warn: 'var(--status-warn)', danger: 'var(--danger)', muted: 'var(--ink-muted)', brand: 'var(--brand)' };
export function colourOf(colour, fallbackIndex = 0) {
  if (typeof colour === 'string' && ROLE_COLOURS[colour]) return ROLE_COLOURS[colour];
  const n = Number(colour);
  if (colour !== null && colour !== undefined && colour !== '' && Number.isInteger(n)) return `var(--chart-${((n % 10) + 10) % 10})`;
  return `var(--chart-${((fallbackIndex % 10) + 10) % 10})`;
}
