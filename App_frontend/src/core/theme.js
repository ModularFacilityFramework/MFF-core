// coreApi.theme - the MFF colours and measurements, as CSS variables defined once in styles/theme.css (light and dark).
// A module never writes its own hex colours: it uses var(--brand) etc. in its CSS / inline styles, or the same
// strings through coreApi.theme.color.brand (handy in style objects).
//
//   style={{ background: coreApi.theme.color.chrome, borderColor: coreApi.theme.color.line }}
//   .button { background: var(--brand); } .button:hover { background: var(--brand-light); }
//
// Roles: brand (active entry, primary buttons, active tab, links) - brandLight (hover, focus rings) - brandDark -
// chrome (header and left menu) - accent (highlights, banner) - info (info badges) - danger (errors and delete ONLY) -
// ink / inkMuted (text) - surface / surfaceAlt / surfaceHover / line (backgrounds, borders) - statusOk / statusWarn /
// statusDanger (status colours, separate from the brand ones).
// Mode: coreApi.theme.setMode('dark' | 'light'), coreApi.theme.getMode(). Feature test: coreApi.theme exists.
const color = {
    brand: 'var(--brand)',
    brandLight: 'var(--brand-light)',
    brandDark: 'var(--brand-dark)',
    chrome: 'var(--chrome)',
    onChrome: 'var(--on-chrome)',
    accent: 'var(--accent)',
    onAccent: 'var(--on-accent)',
    info: 'var(--info)',
    danger: 'var(--danger)',
    ink: 'var(--ink)',
    inkMuted: 'var(--ink-muted)',
    surface: 'var(--surface)',
    surfaceAlt: 'var(--surface-alt)',
    surfaceHover: 'var(--surface-hover)',
    line: 'var(--line)',
    statusOk: 'var(--status-ok)',
    statusWarn: 'var(--status-warn)',
    statusDanger: 'var(--status-danger)'
};

// The categorical chart palette: chart(3) is 'var(--chart-3)'. A program gives each series a fixed index, the theme chooses the colour.
const CHART_COLORS = 10;
const chart = (index) => `var(--chart-${((Number(index) % CHART_COLORS) + CHART_COLORS) % CHART_COLORS})`;

// The shell's measurements in px (the CSS variables carry the same numbers): what a module can rely on being above it.
const sizes = { header: 32, tabRow: 30, menu: 172, menuFolded: 48, menuRow: 26, pagePadding: 8, focusLine: 3 };

const MODES = ['light', 'dark'];
const MODE_KEY = 'mff.themeMode';

export function getMode() {
    const attr = typeof document !== 'undefined' ? document.documentElement.getAttribute('data-theme') : null;
    return attr === 'dark' ? 'dark' : 'light';
}

export function setMode(mode) {
    if (!MODES.includes(mode)) throw new Error("theme.setMode: mode must be 'light' or 'dark'");
    document.documentElement.setAttribute('data-theme', mode);
    try { localStorage.setItem(MODE_KEY, mode); } catch (_) { /* private window: the mode lasts for this page */ }
}

// Called once at start: the mode this browser last used.
export function applySavedMode() {
    try {
        const saved = localStorage.getItem(MODE_KEY);
        if (MODES.includes(saved)) document.documentElement.setAttribute('data-theme', saved);
    } catch (_) { /* nothing saved */ }
}

const theme = { color, sizes, chart, chartColors: CHART_COLORS, setMode, getMode, modes: MODES };
export default theme;
