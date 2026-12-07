// The docked help panel: the app is made narrower for it (never covered), its width is dragged and remembered, a "?"
// shows its own section only, and "Open the full documentation" leads on.
/* eslint-disable testing-library/no-node-access */
import React from 'react';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import api from '../api/client';
import { HelpIcon } from './HelpIcon';
import HelpPanel, { documentationPath } from './HelpPanel';
import HelpMarkdown from './HelpMarkdown';
import { sectionOf } from './HelpSection';
import { DOCKED_CLASS, appWidth, fitWidth } from './helpDock';
import { getModules } from '../config/modules';
import { registerMenuPage } from '../moduleSlots';
import { clearHelpCache } from './helpStore';
import { __resetPageStateForTests, getPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('../config/modules', () => ({ getModules: jest.fn(), onModulesChanged: () => () => {}, onModulesReset: () => () => {} }));

const TEXT = [
    'Intro.', '', '## Booking {#booking}', 'Pick a bench.', '', '### Twice {#twice}', 'Not twice.', '', '```', '## not a heading', '```',
    '', '## Cleaning {#cleaning}', 'Wipe it.', '', '<!-- staff -->', '## Keys {#keys}', 'In the drawer.', '<!-- /staff -->', '', '## Last {#last}', 'End.'
].join('\n');
const LAB = { module: 'lab', pages: [{ page: 'benches', title: 'Benches', updated: null, anchors: [{ id: 'booking', title: 'Booking' }] }], tips: {} };

const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
const html = () => document.documentElement;
const dockWidth = () => html().style.getPropertyValue('--help-dock-width');
const at = (x) => (type) => fireEvent(screen.getByRole('separator'), new MouseEvent(type, { bubbles: true, clientX: x }));

beforeEach(() => {
    localStorage.clear();
    __resetPageStateForTests();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    window.innerWidth = 1400;
    getModules.mockResolvedValue([{ id: 'lab', label: 'Lab' }]);
    api.put.mockResolvedValue({});
    api.delete.mockResolvedValue({});
    api.get.mockImplementation(async (url) => {
        if (url === '/user-help') return { data: { modules: ['lab'] } };
        if (url === '/user-help/lab') return { data: LAB };
        if (url === '/user-help/lab/page/benches') return { data: { module: 'lab', page: 'benches', title: 'Benches', updated: '04/12/2026', markdown: TEXT } };
        return { data: {} };
    });
    clearHelpCache();
});

function Where() {
    const where = useLocation();
    return <div data-testid="where">{where.pathname + where.search + where.hash}</div>;
}
const Page = () => (
    <MemoryRouter>
        <HelpIcon module="lab" page="benches" anchor="booking" />
        <Routes><Route path="*" element={<Where />} /></Routes>
        <HelpPanel />
    </MemoryRouter>
);
async function open() {
    const view = render(<Page />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Help:/ }));
    await settle();
    return view;
}
const panel = () => screen.getByTestId('help-panel');

test('a section runs to the next heading as high as it, and keeps its staff box', () => {
    expect(sectionOf(TEXT, 'booking')).toContain('Not twice.');
    expect(sectionOf(TEXT, 'booking')).toContain('## not a heading');
    expect(sectionOf(TEXT, 'booking')).not.toContain('Cleaning');
    expect(sectionOf(TEXT, 'twice')).not.toContain('Pick a bench.');
    expect(sectionOf(TEXT, 'keys')).toBe('<!-- staff -->\n## Keys {#keys}\nIn the drawer.\n<!-- /staff -->\n');
    expect(sectionOf(TEXT, 'cleaning')).toMatch(/Wipe it\.\n\n<!-- staff -->\n<!-- \/staff -->$/);
    expect(sectionOf(TEXT, '')).toBeNull();
    expect(sectionOf(TEXT, 'gone')).toBeNull();
});

test('the width leaves the app room, and half of a narrow window', () => {
    expect(fitWidth(380, 1400)).toBe(380);
    expect(fitWidth(100, 1400)).toBe(260);
    expect(fitWidth(5000, 1400)).toBe(1040);
    expect(fitWidth(380, 400)).toBe(200);
});

test('the "?" shows its section only, with no contents or search around it', async () => {
    await open();
    expect(within(panel()).getByRole('heading', { name: 'Booking' })).toBeInTheDocument();
    expect(within(panel()).getByText('Pick a bench.')).toBeInTheDocument();
    expect(within(panel()).queryByText('Wipe it.')).toBeNull();
    expect(within(panel()).queryByText('Intro.')).toBeNull();
    expect(within(panel()).queryByRole('searchbox')).toBeNull();
    expect(within(panel()).queryByRole('navigation')).toBeNull();
});

test('while open the app is narrowed by the panel\'s width; closing gives it back', async () => {
    expect(html()).not.toHaveClass(DOCKED_CLASS);
    await open();
    expect(html()).toHaveClass(DOCKED_CLASS);
    expect(dockWidth()).toBe('380px');
    expect(appWidth()).toBe(1020);
    expect(panel().parentElement).toBe(document.body);
    fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
    expect(html()).not.toHaveClass(DOCKED_CLASS);
    expect(dockWidth()).toBe('');
    expect(appWidth()).toBe(1400);
});

test('leaving the shell (signing out) undocks too', async () => {
    const view = await open();
    view.unmount();
    expect(html()).not.toHaveClass(DOCKED_CLASS);
});

test('the edge is dragged or moved with the arrows, and the width is kept', async () => {
    const view = await open();
    at(900)('pointerdown');
    at(800)('pointermove');
    expect(dockWidth()).toBe('600px');
    at(800)('pointerup');
    expect(getPageState('core.help.panelWidth')).toBe(600);
    at(700)('pointermove');
    expect(dockWidth()).toBe('600px');
    fireEvent.keyDown(screen.getByRole('separator'), { key: 'ArrowRight' });
    expect(getPageState('core.help.panelWidth')).toBe(576);
    view.unmount();
    render(<Page />);
    await settle();
    expect(dockWidth()).toBe('576px');
    act(() => { window.innerWidth = 700; window.dispatchEvent(new Event('resize')); });
    expect(dockWidth()).toBe('340px');
    expect(getPageState('core.help.panelWidth')).toBe(576);
});

test('without the documentation page, "Open the full documentation" shows all of this help in the panel', async () => {
    await open();
    fireEvent.click(within(panel()).getByRole('button', { name: 'Open the full documentation' }));
    await settle();
    expect(within(panel()).getByRole('searchbox')).toBeInTheDocument();
    expect(within(panel()).getByText('Wipe it.')).toBeInTheDocument();
});

test('with the documentation page it is a link there', async () => {
    registerMenuPage('help', { key: 'helppage', label: 'Help & documentation', path: '/help', component: () => null });
    getModules.mockResolvedValue([{ id: 'lab', label: 'Lab' }, { id: 'help', label: 'Help' }]);
    await open();
    expect(documentationPath({ module: 'lab', page: 'benches', anchor: 'booking' })).toBe('/help?doc=lab/benches#booking');
    fireEvent.click(within(panel()).getByRole('link', { name: 'Open the full documentation' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/help?doc=lab/benches#booking');
});

test('HelpMarkdown hands a help link to its caller, "#section" ones included', () => {
    const follow = jest.fn();
    render(<HelpMarkdown module="lab" page="benches" onLink={follow} text="[Keys](#keys) and [rules](core/overview)" />);
    fireEvent.click(screen.getByRole('button', { name: 'Keys' }));
    fireEvent.click(screen.getByRole('button', { name: 'rules' }));
    expect(follow.mock.calls).toEqual([['lab', 'benches', 'keys'], ['core', 'overview', '']]);
});
