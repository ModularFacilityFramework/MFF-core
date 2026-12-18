/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// Whoever approves a registration sees whether the server has a Linux account of that user name: in the pending
// table, on the approval screen and on "Approve & merge".
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement from './UsersManagement';
import { linuxAccountText } from './LinuxAccount';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const base = { roles: [], account_type: 'standard', status: 'inactive', registration_pending: 1, last_login: null, last_name: 'Person' };
const users = [
    { ...base, id: 30, username: 'jdoe', first_name: 'Jane', email: 'jane@x' },
    { ...base, id: 31, username: 'nobody1', first_name: 'No', email: 'no@x' },
    { ...base, id: 32, username: 'odd', first_name: 'Odd', email: 'odd@x' },
    { ...base, id: 12, username: 'rec', first_name: 'Rec', email: 'rec@x', account_type: 'no_login', status: 'active', registration_pending: 0 }
];
const ACCOUNTS = {
    30: { username: 'jdoe', status: 'found', account: 'jdoe', full_name: 'Jane Doe' },
    31: { username: 'nobody1', status: 'none' },
    32: { username: 'odd', status: 'unknown' },
    12: { username: 'rec', status: 'found', account: 'rec', full_name: 'Rec Ord' }
};
let lookupFails;

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    lookupFails = false;
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        if (url.startsWith('/users/linux-accounts?ids=')) {
            if (lookupFails) throw new Error('down');
            return { data: { accounts: Object.fromEntries(url.split('=')[1].split(',').map((id) => [id, ACCOUNTS[id]])) } };
        }
        if (/\/project-options$/.test(url)) return { data: { available: true, projects: [] } };
        if (/\/merge-candidates$/.test(url)) {
            const r = { id: 12, username: 'rec', first_name: 'Rec', last_name: 'Person', email: 'rec@x', status: 'active', reasons: ['same name'] };
            return { data: { source: { id: 30, first_name: 'Jane', last_name: 'Person', username: 'jdoe', email: 'jane@x' }, problem: null, linked_target_id: 12, suggestions: [r], records: [r] } };
        }
        return { data: [] };
    });
    api.post.mockImplementation(async () => ({ data: { plan: { source: { id: 30 }, target: { id: 12 }, changes: [], blockers: [], warnings: [], fields: [], kept: [], moved: [], dropped: [], fingerprint: 'fp' } } }));
});

const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const open = async () => { const view = render(<UsersManagement userData={admin} />); await screen.findByText('User Management'); return view; };
const pendingTable = () => screen.getByText('Pending Approval').parentElement.querySelector('table');
const rowOf = (email) => within(pendingTable()).getByText(email).closest('tr');

test('the wording of each answer', () => {
    expect(linuxAccountText(undefined)).toBe('Checking…');
    expect(linuxAccountText({ status: 'none' })).toBe('no Linux account');
    expect(linuxAccountText({ status: 'unknown' })).toBe('could not check');
    expect(linuxAccountText({ status: 'found', username: 'root', account: 'root', full_name: 'root', refused: 'system' })).toBe('this name is a system account');
    expect(linuxAccountText({ status: 'none', refused: 'blocked' })).toBe('no Linux account - this name is blocked');
    expect(linuxAccountText({ status: 'found', username: 'a', account: 'a', full_name: '' })).toBe('account exists, no full name');
    expect(linuxAccountText({ status: 'found', username: 'JDoe', account: 'jdoe', full_name: 'Jane Doe' })).toBe('Jane Doe (account jdoe)');
});

test('the pending table shows each answer, sorts by it, and asks only about the waiting people', async () => {
    await open();
    expect(await within(pendingTable()).findByText('Jane Doe')).toBeInTheDocument();
    expect(within(rowOf('no@x')).getByText('no Linux account')).toBeInTheDocument();
    expect(within(rowOf('odd@x')).getByText('could not check')).toBeInTheDocument();
    const asked = api.get.mock.calls.map(([url]) => url).filter((url) => url.startsWith('/users/linux-accounts'));
    expect(asked).toHaveLength(1);
    expect(asked[0].split('=')[1].split(',').sort()).toEqual(['30', '31', '32']);

    const order = () => [...pendingTable().querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td').textContent);
    fireEvent.click(within(pendingTable()).getByRole('button', { name: /Linux account.*ascending/i }));
    await waitFor(() => expect(order()).toEqual(['32', '30', '31']));
    fireEvent.click(within(pendingTable()).getByRole('button', { name: /Linux account.*descending/i }));
    await waitFor(() => expect(order()).toEqual(['31', '30', '32']));
});

test('a check that fails never says there is no account', async () => {
    lookupFails = true;
    await open();
    await waitFor(() => expect(within(pendingTable()).getAllByText('could not check')).toHaveLength(3));
    expect(screen.queryByText('no Linux account')).not.toBeInTheDocument();
});

test('the approval dialog shows it with the name and e-mail', async () => {
    await open();
    fireEvent.click(within(rowOf('no@x')).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('dialog', { name: 'Approve No Person' });
    expect(within(dialog).getByText('nobody1, no@x')).toBeInTheDocument();
    expect(await within(dialog).findByText('no Linux account')).toBeInTheDocument();
});

test('Approve & merge shows it for the registration and for the record\'s own user name', async () => {
    await open();
    fireEvent.click(within(rowOf('jane@x')).getByRole('button', { name: /Approve & merge/ }));
    expect(await screen.findByText('Jane Doe')).toBeInTheDocument();
    expect(await screen.findByText('Rec Ord')).toBeInTheDocument();
});

test('Blocked user names: open, add, remove, with the server\'s refusal shown; open state and typed name are kept', async () => {
    let names = [{ username: 'frontdesk', added_by_username: 'boss', added_at: '2026-03-05T10:00:00Z' }];
    const original = api.get.getMockImplementation();
    api.get.mockImplementation(async (url) => (url === '/users/blocked-names' ? { data: { names } } : original(url)));
    api.post.mockImplementation(async (url, body) => {
        if (body.username === 'taken') throw Object.assign(new Error('409'), { response: { data: { message: 'That name is already on the list' } } });
        names = [...names, { username: body.username, added_by_username: 'boss', added_at: '2026-03-06T10:00:00Z' }];
        return { data: {} };
    });
    api.delete.mockImplementation(async () => { names = names.filter((n) => n.username !== 'frontdesk'); return { data: {} }; });

    const view = await open();
    fireEvent.click(screen.getByRole('button', { name: /Blocked user names/ }));
    expect(await screen.findByText('frontdesk')).toBeInTheDocument();
    expect(screen.getByText('05/03/2026')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Block a name' }));
    const type = (value) => fireEvent.change(screen.getByLabelText('Name to block'), { target: { value } });
    type('taken');
    fireEvent.click(screen.getByText('Block this name'));
    expect(await within(screen.getByRole('dialog', { name: 'Block a name' })).findByText('That name is already on the list')).toBeInTheDocument();
    type('kiosk');
    fireEvent.click(screen.getByText('Block this name'));
    expect(await screen.findByText('kiosk')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();                         // Block closes the dialog
    expect(api.post).toHaveBeenCalledWith('/users/blocked-names', { username: 'kiosk' });
    fireEvent.click(screen.getByRole('button', { name: 'Remove frontdesk' }));
    await waitFor(() => expect(screen.queryByText('frontdesk')).not.toBeInTheDocument());
    expect(api.delete).toHaveBeenCalledWith('/users/blocked-names/frontdesk');

    fireEvent.click(screen.getByRole('button', { name: 'Block a name' }));
    type('half-typed');
    view.unmount();
    await open();
    expect(await screen.findByLabelText('Name to block')).toHaveValue('half-typed');   // the dialog is still open
});
