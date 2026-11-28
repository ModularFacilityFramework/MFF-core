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
const blue = () => screen.getAllByRole('button').filter((b) => b.className.includes('navButtonActive')).map((b) => b.textContent);

test('only the open module tab is blue, Dashboard only when no module tab is selected', async () => {
    await act(async () => { setActiveDashboardTab('setup'); });
    await act(async () => { renderAt('/dashboard'); });
    expect(blue()).toEqual(['🏠 Dashboard']);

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
