/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// The search box on Users: narrows all three tables while typing, counts what is shown, is kept per user and leaves
// the column sort alone.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement, { matchesUserSearch } from './UsersManagement';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const base = { roles: [{ role: 'facility_user' }], account_type: 'standard', status: 'active', registration_pending: 0, last_login: null };
const users = [
    { ...base, id: 1, username: 'abell', first_name: 'Anna', last_name: 'Bell', email: 'anna@lab.example', group_name: 'Proteins' },
    { ...base, id: 2, username: 'zorro', first_name: 'Carl', last_name: 'Annable', email: 'carl@other.example', group_name: 'Microscopy' },
    { ...base, id: 3, username: 'dee', first_name: 'Dee', last_name: 'Ray', email: 'dee@lab.example', roles: [{ role: 'facility_staff' }] },
    { ...base, id: 4, username: 'old1', first_name: 'Eve', last_name: 'Old', email: 'eve@x', status: 'inactive' },
    { ...base, id: 5, username: '~reg-1', requested_username: 'newbie', first_name: 'Finn', last_name: 'New', email: '~reg-1@x', requested_email: 'finn@new.example', status: 'inactive', registration_pending: 1 }
];

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        if (url.startsWith('/users/linux-accounts')) return { data: { accounts: {} } };
        return { data: [] };
    });
});

const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const open = async () => { const view = render(<UsersManagement userData={admin} />); await screen.findByText('User Management'); return view; };
const box = () => screen.getByRole('searchbox', { name: 'Search users' });
const type = (value) => fireEvent.change(box(), { target: { value } });
const tableUnder = (title) => screen.getByText(title).parentElement.querySelector('table');
const idsIn = (title) => [...tableUnder(title).querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td').textContent);

test('what is matched: name, user name, e-mail, group and role, any capitals', () => {
    const user = users[0];
    for (const s of ['', '  ', 'ABE', 'ann', 'bel', 'anna bell', '@lab.', 'prote', 'facility_u', 'Facility User']) expect(matchesUserSearch(user, s)).toBe(true);
    for (const s of ['zorro', 'bell anna', 'staff']) expect(matchesUserSearch(user, s)).toBe(false);
    // a registration that matched a record: what the person asked for, not the stored placeholder
    expect(matchesUserSearch(users[4], 'newbie')).toBe(true);
    expect(matchesUserSearch(users[4], 'finn@new')).toBe(true);
    expect(matchesUserSearch(users[4], '~reg')).toBe(false);
});

test('typing filters the three tables and the count; clearing brings everyone back', async () => {
    await open();
    expect(screen.getByText('5 of 5 users')).toBeInTheDocument();
    type('Ann');
    expect(screen.getByText('2 of 5 users')).toBeInTheDocument();
    expect(idsIn('Active Users')).toEqual(['1', '2']);
    expect(within(tableUnder('Inactive Users')).getByText('No inactive users match the search')).toBeInTheDocument();
    expect(within(tableUnder('Pending Approval')).getByText('No pending users match the search')).toBeInTheDocument();
    type('staff');
    expect(idsIn('Active Users')).toEqual(['3']);
    type('');
    expect(screen.getByText('5 of 5 users')).toBeInTheDocument();
    expect(idsIn('Active Users')).toEqual(['1', '2', '3']);
});

test('the sort buttons still work on what is found, and search and sort are kept after leaving', async () => {
    const view = await open();
    type('ann');
    fireEvent.click(within(tableUnder('Active Users')).getByRole('button', { name: /Username.*descending/i }));
    await waitFor(() => expect(idsIn('Active Users')).toEqual(['2', '1']));
    view.unmount();
    await open();
    expect(box()).toHaveValue('ann');
    expect(screen.getByText('2 of 5 users')).toBeInTheDocument();
    expect(idsIn('Active Users')).toEqual(['2', '1']);
});
