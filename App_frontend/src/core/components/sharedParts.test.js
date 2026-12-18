// The shared parts with behaviour (their looks are the classes of styles/shared.css).
import React from 'react';
import fs from 'fs';
import path from 'path';
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import Dialog from './Dialog';
import LogViewer from './LogViewer';

describe('Dialog', () => {
    test('is named by its title, takes the keyboard, closes with Escape and ×', () => {
        const onClose = jest.fn();
        render(<Dialog title="Edit file" onClose={onClose} actions={<button type="button">Save</button>}>body</Dialog>);
        const dialog = screen.getByRole('dialog', { name: 'Edit file' });
        expect(dialog).toHaveFocus();
        fireEvent.keyDown(dialog, { key: 'Escape' });
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(onClose).toHaveBeenCalledTimes(2);
        expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });
    test('without onClose there is no × and Escape does nothing; a field with autoFocus keeps the keyboard', () => {
        render(<Dialog title="Wait"><input aria-label="name" autoFocus /></Dialog>);
        expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
        expect(screen.getByLabelText('name')).toHaveFocus();
    });
});

describe('LogViewer', () => {
    const box = () => screen.getByLabelText('Log');
    const at = (top) => {
        Object.defineProperty(box(), 'scrollHeight', { value: 1000, configurable: true });
        Object.defineProperty(box(), 'clientHeight', { value: 200, configurable: true });
        box().scrollTop = top;
        fireEvent.scroll(box());
    };
    test('dates in the text are day first', () => {
        render(<LogViewer text="2026-11-28 14:20:01 started" />);
        expect(box()).toHaveTextContent('28/11/2026 14:20:01 started');
    });
    test('follows the newest line until the user scrolls up; "Latest" brings them back', () => {
        const { rerender } = render(<LogViewer text="one" />);
        at(100);
        rerender(<LogViewer text={'one\ntwo'} />);
        expect(box().scrollTop).toBe(100);
        fireEvent.click(screen.getByRole('button', { name: '↓ Latest' }));
        expect(box().scrollTop).toBe(1000);
        rerender(<LogViewer text={'one\ntwo\nthree'} />);
        expect(box().scrollTop).toBe(1000);
        expect(screen.queryByRole('button', { name: '↓ Latest' })).toBeNull();
    });
    test('only the last lines are drawn, and that is said; an empty log says so', () => {
        const { rerender } = render(<LogViewer text={'a\nb\nc'} maxLines={2} note="The whole file is in Files." />);
        expect(box().textContent).toBe('b\nc');
        expect(screen.getByText('Showing the last 2 lines (1 earlier lines not shown). The whole file is in Files.')).toBeInTheDocument();
        rerender(<LogViewer text="x" cut />);
        expect(screen.getByText('Only the end of the log is shown.')).toBeInTheDocument();
        rerender(<LogViewer text="" empty="No log yet" />);
        expect(screen.getByText('No log yet')).toBeInTheDocument();
    });
});

test('every shared class starts with mff- and takes its colours from the theme', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'styles', 'shared.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const classes = [...css.matchAll(/\.([a-z][A-Za-z0-9_-]*)/g)].map((m) => m[1]);
    expect(classes.length).toBeGreaterThan(40);
    expect(classes.filter((c) => !c.startsWith('mff-'))).toEqual([]);
    expect(css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g)).toBeNull();
});

// Colours are written in styles/theme.css only (the user's order of 17/12/2026); installed modules are not read.
test('core writes no colour outside the theme', () => {
    const root = path.join(__dirname, '..');
    const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'node_modules' || fs.existsSync(path.join(full, 'module.manifest.json')) ? [] : files(full);
        return /\.(js|css)$/.test(e.name) && !/\.test\.js$/.test(e.name) && e.name !== 'theme.css' ? [full] : [];
    });
    const all = files(root);
    expect(all.length).toBeGreaterThan(80);
    const found = [];
    for (const file of all) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
            // colours that are data, not looks: the saved tag colours, a colour box's value, words on a data colour
            if (/^\s*(\/\/|\*|\/\*)/.test(line) || /TAG_COLOURS = \[|a colour box takes|data colour|a colour that comes from data/.test(line)) return;
            const written = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})(?![0-9A-Za-z_-])|\brgba?\(|\bhsla?\(/.test(line)
                || /(color|background|border)[\w-]*\s*:[^,;}]*['\s](white|black|red|green|orange|gr[ae]y|yellow)(?=['";\s])/i.test(line);
            if (written) found.push(`${path.relative(root, file)}:${i + 1}`);
        });
    }
    expect(found).toEqual([]);
});

// Menus and tabs have ONE font and size (--menu-font-size): every tab of core is drawn with the shared mff-tab class
// (coreApi.ui.Tabs does), and no core stylesheet gives a tab a size of its own.
test('every tab of core is an mff-tab, and none has a font size of its own', () => {
    const root = path.join(__dirname, '..');
    const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) return e.name === 'node_modules' || fs.existsSync(path.join(full, 'module.manifest.json')) ? [] : files(full);
        return /\.(js|css)$/.test(e.name) && !/\.test\.js$/.test(e.name) ? [full] : [];
    });
    const bad = [];
    for (const file of files(root)) {
        const text = fs.readFileSync(file, 'utf8');
        const name = path.relative(root, file);
        if (/\.js$/.test(name)) {
            // a button with role="tab" must carry mff-tab (looked for in the same tag, which can have arrow functions in it)
            for (const m of text.matchAll(/<button\b/g)) {
                const tag = text.slice(m.index, m.index + 500);
                const head = tag.slice(0, tag.search(/>\s*[^=\s]|>\s*$/m) > 0 ? 500 : 500);
                if (/role=["{']+tab/.test(head.split(/\n\s*>/)[0]) && !/mff-tab/.test(head.split(/\n\s*>/)[0])) bad.push(`${name}: ${tag.slice(0, 60).replace(/\s+/g, ' ')}`);
            }
        } else {
            const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
            for (const m of css.matchAll(/(\.(?:mff-tab|tab|tabs|tabOn|tabActive|tabBehind|partTab|partTabOn|navButton|navButtonActive|hostTabs|tabBar|helpTab))\b[^{}]*\{([^}]*)\}/g)) {
                if (/font-size:\s*[0-9.]+(px|rem)/.test(m[2]) && !/navIcon/.test(m[0])) bad.push(`${name}: ${m[1]}`);
            }
        }
    }
    expect(bad).toEqual([]);
});
