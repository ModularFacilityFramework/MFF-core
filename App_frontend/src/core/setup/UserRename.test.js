/* eslint-disable testing-library/no-node-access */
// Renaming from the Edit User form: asked first, the name sent only when changed, and the server's own words shown.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement from './UsersManagement';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const users = [{ id: 1, username: 'abell', first_name: 'Anna', last_name: 'Bell', email: 'anna@lab.example', roles: [{ role: 'facility_user' }], account_type: 'standard', status: 'active', registration_pending: 0 }];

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
afterEach(() => jest.restoreAllMocks());

const edit = async () => {
    render(<UsersManagement userData={{ user: { id: 7 }, roles: [{ role: 'administrator' }] }} />);
    await screen.findByText('abell');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    return document.querySelector('input[name="username"]');
};
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

test('an unchanged user name is not sent', async () => {
    const confirm = jest.spyOn(window, 'confirm');
    api.put.mockResolvedValue({ data: { success: true } });
    await edit();
    save();
    await waitFor(() => expect(api.put).toHaveBeenCalled());
    expect(api.put.mock.calls[0][1]).not.toHaveProperty('username');
    expect(api.put.mock.calls[0][1]).not.toHaveProperty('originalUsername');
    expect(confirm).not.toHaveBeenCalled();
});

test('a new name is asked about, sent, and the answer shown', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    api.put.mockResolvedValue({ data: { success: true, renamed: { from: 'abell', to: 'ab123' }, message: 'User name changed from abell to ab123.' } });
    fireEvent.change(await edit(), { target: { name: 'username', value: ' ab123 ' } });
    save();
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('from abell to ab123'));
    expect(api.put).not.toHaveBeenCalled();
    save();
    expect(await screen.findByText('User name changed from abell to ab123.')).toBeInTheDocument();
    expect(api.put.mock.calls[0][1].username).toBe('ab123');
});

test('a refusal is shown beside the Save button, and the form stays open', async () => {
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    api.put.mockRejectedValue({ response: { status: 409, data: { message: 'Another account already has this user name.' } } });
    fireEvent.change(await edit(), { target: { name: 'username', value: 'taken' } });
    save();
    expect(await screen.findByRole('alert')).toHaveTextContent('Another account already has this user name.');
    expect(screen.getByText('Edit User')).toBeInTheDocument();
});
