import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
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
