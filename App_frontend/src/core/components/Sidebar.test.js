import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, useNavigate, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: () => Promise.resolve({ data: {} }) },
    buildFileUrl: (p) => p || ''
}));

import Sidebar from './Sidebar';
import { registerDashboardTab, registerMenuPage } from '../moduleSlots';
import { setActiveDashboardTab } from '../dashboardTabState';

const C = () => null;
registerDashboardTab('abcfold', { key: 'abcfold', label: 'ABCFold', component: C, sidebarEntry: true });
registerDashboardTab('slurm', { key: 'slurm', label: 'SLURM Monitor', component: C, sidebarEntry: true });
registerMenuPage('bookings', { key: 'bookings', label: 'Bookings', path: '/bookings', component: C });

const activeModules = [{ id: 'abcfold' }, { id: 'slurm' }, { id: 'bookings' }];
let nav;
function Grab() { nav = useNavigate(); return null; }

const renderAt = (url) => render(
    <MemoryRouter initialEntries={[url]}>
        <Grab />
        <Sidebar userData={{ user: {}, roles: [] }} isDeveloper={false} activeModules={activeModules} availableRoles={[]} allUsers={[]} />
    </MemoryRouter>
);
const blue = () => screen.getAllByRole('button').filter((b) => b.className.includes('navButtonActive')).map((b) => b.getAttribute('aria-label'));

test('only the open module tab is blue, Dashboard only when no module tab is selected', async () => {
    await act(async () => { setActiveDashboardTab('setup'); });
    await act(async () => { renderAt('/dashboard'); });
    expect(blue()).toEqual(['Dashboard']);

    await act(async () => { setActiveDashboardTab('slurm'); });
    expect(blue()).toEqual(['SLURM Monitor']);

    await act(async () => { setActiveDashboardTab('abcfold'); });
    expect(blue()).toEqual(['ABCFold']);

    // just clicked a shortcut, Dashboard has not consumed ?tab= yet
    await act(async () => { nav('/dashboard?tab=slurm'); });
    expect(blue()).toEqual(['SLURM Monitor']);

    await act(async () => { nav('/bookings'); });
    expect(blue()).toEqual(['Bookings']);
});

test('the developer "view as user" drop-down lists "First Last (username)" sorted by first name then last name', async () => {
    const allUsers = [
        { id: 1, first_name: 'Zoe', last_name: 'Young', username: 'zoe', email: 'z@x' },
        { id: 2, first_name: 'amy', last_name: 'Brown', username: 'amy', email: 'a@x' },
        { id: 3, first_name: 'Amy', last_name: 'Adams', username: 'amya', email: 'b@x' }
    ];
    await act(async () => {
        render(
            <MemoryRouter initialEntries={['/dashboard']}>
                <Sidebar userData={{ user: {}, roles: [] }} isDeveloper={true} activeModules={[]} availableRoles={[]} allUsers={allUsers} />
            </MemoryRouter>
        );
    });
    const select = screen.getAllByRole('combobox').filter((s) => Array.from(s.options).some((o) => o.textContent === '-- Current --'))[1]; // [0] is View as Role
    const labels = Array.from(select.options).map((o) => o.textContent).filter((t) => t !== '-- Current --');
    expect(labels).toEqual(['Amy Adams (amya)', 'amy Brown (amy)', 'Zoe Young (zoe)']);
});

describe('registerMenuPage onSelect', () => {
    const calls = [];
    let behaviour = () => {};
    let where;
    function Where() { const l = useLocation(); where = l.pathname; return null; }
    registerMenuPage('desktop', {
        key: 'desktop', label: 'Desktop', path: '/desktop', component: C,
        // the address at the moment of the call: it must still be the page the click was made on
        onSelect: (...args) => { calls.push({ args, from: where }); return behaviour(); }
    });
    beforeEach(() => { calls.length = 0; behaviour = () => {}; });

    const open = async (url) => {
        await act(async () => {
            render(
                <MemoryRouter initialEntries={[url]}>
                    <Grab /><Where />
                    <Sidebar userData={{ user: {}, roles: [] }} isDeveloper={false} activeModules={[{ id: 'desktop' }, { id: 'bookings' }]} availableRoles={[]} allUsers={[]} />
                </MemoryRouter>
            );
        });
    };
    const click = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

    test('is called inside the click, before navigating, on every click - also on the open page', async () => {
        await open('/bookings');
        // synchronous: already called when the click event returns, which window.open() needs
        act(() => { screen.getByRole('button', { name: 'Desktop' }).click(); expect(calls).toHaveLength(1); });
        expect(calls[0]).toEqual({ args: [], from: '/bookings' });
        expect(where).toBe('/desktop');
        await click('Desktop');
        expect(calls).toHaveLength(2);
        expect(calls[1].from).toBe('/desktop');
    });

    test('is not called by showing the page, another menu entry, a navigation in code or back/forward', async () => {
        await open('/desktop');
        await click('Bookings');
        await act(async () => { nav('/desktop'); });
        await act(async () => { nav(-1); });
        await act(async () => { nav(1); });
        expect(where).toBe('/desktop');
        expect(calls).toHaveLength(0);
    });

    test('a throw or a rejected promise is logged and the page still opens', async () => {
        const log = jest.spyOn(console, 'error').mockImplementation(() => {});
        await open('/bookings');
        behaviour = () => { throw new Error('boom'); };
        await click('Desktop');
        expect(where).toBe('/desktop');
        await click('Bookings');
        behaviour = () => Promise.reject(new Error('later boom'));
        await click('Desktop');
        expect(where).toBe('/desktop');
        expect(log.mock.calls.filter((c) => String(c[0]).includes("Module 'desktop'")).map((c) => c[1].message)).toEqual(['boom', 'later boom']);
        log.mockRestore();
    });

    test('anything but a function is refused at registration', () => {
        expect(() => registerMenuPage('x', { key: 'x', label: 'X', path: '/x', component: C, onSelect: 'open' })).toThrow(/onSelect must be a function/);
    });
});

describe('registerMenuPage underModule', () => {
    registerMenuPage('zzmx', { key: 'zzmx', label: 'MX', path: '/zzmx', component: C });
    registerMenuPage('zzeye', { key: 'zzeye', label: 'CrystalEye', path: '/zzeye', component: C, underModule: 'zzmx', pageKey: 'view' });
    registerMenuPage('zzalpha', { key: 'zzalpha', label: 'Alpha under MX', path: '/zzalpha', component: C, underModule: 'zzmx' });
    registerMenuPage('zzdeep', { key: 'zzdeep', label: 'Deep', path: '/zzdeep', component: C, underModule: 'zzeye' });
    registerMenuPage('zzzed', { key: 'zzzed', label: 'Zed', path: '/zzzed', component: C });
    registerDashboardTab('zzdash', { key: 'zzdash', label: 'Tabbed host', component: C, sidebarEntry: true });
    registerMenuPage('zzguest', { key: 'zzguest', label: 'Guest', path: '/zzguest', component: C, underModule: 'zzdash' });

    // "label" for a top entry, "> label" for one shown under another
    const menu = async (ids, url = '/dashboard') => {
        let view;
        await act(async () => {
            view = render(
                <MemoryRouter initialEntries={[url]}>
                    <Sidebar userData={{ user: {}, roles: [] }} isDeveloper={false} activeModules={ids.map((m) => (typeof m === 'string' ? { id: m } : m))} availableRoles={[]} allUsers={[]} />
                </MemoryRouter>
            );
        });
        const out = Array.from(view.container.querySelectorAll('li')).map((li) => `${li.className.includes('navChild') ? '> ' : ''}${li.querySelector('button').getAttribute('aria-label')}`);
        view.unmount();
        return out;
    };

    test('follows the host module\'s entry, indented, alphabetical among its siblings', async () => {
        expect(await menu(['zzzed', 'zzeye', 'zzmx', 'zzalpha']))
            .toEqual(['Dashboard', 'MX', '> Alpha under MX', '> CrystalEye', 'Zed']);
    });
    test('without the host entry it is an ordinary entry in alphabetical order', async () => {
        expect(await menu(['zzzed', 'zzeye', 'zzalpha'])).toEqual(['Dashboard', 'Alpha under MX', 'CrystalEye', 'Zed']);
    });
    test('access is each module\'s own: seeing the host never shows a page the user may not use', async () => {
        expect(await menu(['zzmx', { id: 'zzeye', pages: [] }])).toEqual(['Dashboard', 'MX']);
    });
    test('a dashboard-tab shortcut can be the host', async () => {
        expect(await menu(['zzdash', 'zzguest', 'zzzed'])).toEqual(['Dashboard', 'Tabbed host', '> Guest', 'Zed']);
    });
    test('one level only: a page cannot sit under a page that itself sits under another', async () => {
        expect(await menu(['zzmx', 'zzeye', 'zzdeep'])).toEqual(['Dashboard', 'Deep', 'MX', '> CrystalEye']);
    });
    test('the indented entry opens its own page and only it is highlighted', async () => {
        await act(async () => {
            render(
                <MemoryRouter initialEntries={['/zzmx']}>
                    <Sidebar userData={{ user: {}, roles: [] }} isDeveloper={false} activeModules={[{ id: 'zzmx' }, { id: 'zzeye' }]} availableRoles={[]} allUsers={[]} />
                </MemoryRouter>
            );
        });
        expect(blue()).toEqual(['MX']);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'CrystalEye' })); });
        expect(blue()).toEqual(['CrystalEye']);
    });
    test('a module listed under another has no dashboard-tab shortcut of its own at top level', async () => {
        registerDashboardTab('zzboth', { key: 'zzboth', label: 'Both shortcut', component: C, sidebarEntry: true });
        registerMenuPage('zzboth', { key: 'zzboth', label: 'Both page', path: '/zzboth', component: C, underModule: 'zzmx' });
        expect(await menu(['zzboth', 'zzmx'])).toEqual(['Dashboard', 'MX', '> Both page']);
        // without the host, its tab and its page (same key) are one entry, not two
        expect(await menu(['zzboth'])).toEqual(['Dashboard', 'Both page']);
    });
    test('a module that asks to sit under another never hosts, not even by its shortcut', async () => {
        registerDashboardTab('zzask', { key: 'zzask', label: 'Asking shortcut', component: C, sidebarEntry: true });
        registerMenuPage('zzask', { key: 'zzask', label: 'Asking page', path: '/zzask', component: C, underModule: 'zzmx' });
        registerMenuPage('zzleaf', { key: 'zzleaf', label: 'Leaf', path: '/zzleaf', component: C, underModule: 'zzask' });
        expect(await menu(['zzmx', 'zzask', 'zzleaf'])).toEqual(['Dashboard', 'Leaf', 'MX', '> Asking page']);
    });
    test('anything but a module id is refused at registration', () => {
        for (const bad of ['', 5, null]) {
            expect(() => registerMenuPage('x', { key: 'x2', label: 'X', path: '/x2', component: C, underModule: bad })).toThrow(/underModule/);
        }
    });
});
