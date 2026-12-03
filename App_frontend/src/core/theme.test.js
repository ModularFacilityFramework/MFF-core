/* eslint-disable testing-library/no-node-access */
// The theme: the logo colours and the shell's measurements live in ONE place (styles/theme.css), light and dark, and
// coreApi.theme names them.
import fs from 'fs';
import path from 'path';
import theme, { setMode, getMode, applySavedMode } from './theme';

const css = fs.readFileSync(path.join(__dirname, 'styles', 'theme.css'), 'utf8');
const block = (selector) => {
    const start = css.indexOf(`${selector} {`);
    return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
};
const vars = (selector) => Object.fromEntries([...block(selector).matchAll(/--([a-z-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim().replace(/\s*\/\*.*$/, '')]));
const light = vars(':root');
const dark = vars(':root[data-theme="dark"]');

describe('the palette (from the facility logo)', () => {
    test('light values', () => {
        expect(light).toMatchObject({
            brand: '#2b71a9', 'brand-light': '#3884c2', chrome: '#05365f', accent: '#e9ab40', info: '#00769b', danger: '#c4261b', ink: '#231f20'
        });
    });
    test('dark: the chrome is darker; the logo colours stay', () => {
        expect(dark.chrome).toBe('#0a2238');
        expect(dark.surface).not.toBe(light.surface);
    });
    test('status colours are their own variables, not the brand colours', () => {
        expect(light['status-ok']).toBeDefined();
        expect(light['status-warn']).toBeDefined();
        expect(light['status-ok']).not.toBe(light.brand);
    });
    test('every colour coreApi.theme.color names exists in the light palette', () => {
        for (const value of Object.values(theme.color)) {
            const name = value.replace(/^var\(--/, '').replace(/\)$/, '');
            expect(light[name]).toBeDefined();
        }
    });
});

describe('the shell measurements', () => {
    test('the CSS variables and coreApi.theme.sizes carry the same numbers', () => {
        const px = (name) => parseInt(light[name], 10);
        expect(px('header-height')).toBe(theme.sizes.header);
        expect(px('tabrow-height')).toBe(theme.sizes.tabRow);
        expect(px('menu-width')).toBe(theme.sizes.menu);
        expect(px('menu-width-folded')).toBe(theme.sizes.menuFolded);
        expect(px('menu-row-height')).toBe(theme.sizes.menuRow);
        expect(px('page-padding')).toBe(theme.sizes.pagePadding);
    });
    test('what sits above a module: header 32 + tab row 30 = 62 px, the target', () => {
        expect(theme.sizes.header + theme.sizes.tabRow).toBeLessThanOrEqual(62);
    });
});

describe('mode', () => {
    afterEach(() => { document.documentElement.removeAttribute('data-theme'); localStorage.clear(); });
    test('light by default; setMode switches and is remembered; a wrong mode is refused', () => {
        expect(getMode()).toBe('light');
        setMode('dark');
        expect(getMode()).toBe('dark');
        document.documentElement.removeAttribute('data-theme');
        applySavedMode();
        expect(getMode()).toBe('dark');
        expect(() => setMode('purple')).toThrow(/light.*dark/);
    });
});
