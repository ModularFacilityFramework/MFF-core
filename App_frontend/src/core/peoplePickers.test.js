/* eslint-disable testing-library/no-node-access */
// People are added the same way as in sharing: on the Collaboration page, a ticket's "Assign to" and the notification
// recipients. (Daily reports, group PIs, Windows computers and the Access page have their own tests.)
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import CollaborationPage from './CollaborationPage';
import Tickets from './Tickets';
import PreferencesTab from './setup/PreferencesTab';
import api from './api/client';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() }, buildFileUrl: () => '', buildPublicAssetUrl: () => '' }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const users = [
    { id: 3, username: 'ann', first_name: 'Ann', last_name: 'Person', email: 'ann@example.org', label: 'Ann Person (ann)', account_type: 'standard', status: 'active', roles: [] },
    { id: 4, username: 'bob', first_name: 'Bob', last_name: 'Person', email: 'bob@example.org', label: 'Bob Person (bob)', account_type: 'standard', status: 'active', roles: ['administrator'] }
];
const rowOf = async (list, name) => (await within(await screen.findByRole('list', { name: list })).findByText(name)).closest('li');

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    api.post.mockResolvedValue({ data: { success: true } });
    api.put.mockResolvedValue({ data: { success: true } });
    api.delete.mockResolvedValue({ data: { success: true } });
});

test('collaboration: people are picked by name to share with; a level change replaces the share; Remove ends it', async () => {
    let shares = [{ id: 21, target_user_id: 3, can_edit: 0 }];
    api.get.mockImplementation((url, config) => {
        if (url === '/shares') return Promise.resolve({ data: { items: shares } });
        if (url === '/comments') return Promise.resolve({ data: { items: [] } });
        if (url === '/directory') return Promise.resolve({ data: { users: config.params.ids ? users.filter((u) => config.params.ids.split(',').includes(String(u.id))) : users, groups: [] } });
        return Promise.resolve({ data: {} });
    });
    render(<CollaborationPage />);
    fireEvent.change(screen.getByPlaceholderText('Entity ID'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    const ann = await rowOf('Shared with', 'Ann Person (ann)');
    expect(screen.queryByPlaceholderText('Target user ID')).toBeNull();

    fireEvent.click(within(await rowOf('Add people', 'Bob Person (bob)')).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/shares', { entity: 'files', entityId: 12, targetUserId: 4, canEdit: false }));

    const level = within(ann).getByRole('combobox', { name: 'Level for Ann Person (ann)' });
    await waitFor(() => expect(level).toBeEnabled());
    fireEvent.change(level, { target: { value: 'edit' } });
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/shares/21'));
    expect(api.post).toHaveBeenCalledWith('/shares', { entity: 'files', entityId: 12, targetUserId: 3, canEdit: true });

    shares = [{ id: 22, target_user_id: 3, can_edit: 1 }, { id: 23, target_user_id: 3, can_edit: 0 }];
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    const remove = within(await rowOf('Shared with', 'Ann Person (ann)')).getByRole('button', { name: 'Remove' });
    await waitFor(() => expect(remove).toBeEnabled());
    await waitFor(() => expect(within(ann).getByRole('combobox')).toHaveValue('edit'));
    api.delete.mockClear();
    fireEvent.click(remove);                                  // both of this person's shares
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/shares/23'));
    expect(api.delete).toHaveBeenCalledWith('/shares/22');
});

test('tickets: "Assign to" picks one of the ticket recipients by name', async () => {
    api.get.mockImplementation((url) => {
        if (url === '/tickets') return Promise.resolve({ data: [{ id: 7, title: 'Broken', status: 'open', priority: 'low', category: 'technical', description: 'x', assigned_to: 'Unassigned', created_at: '2026-01-01' }] });
        if (url === '/tickets/notification-users') return Promise.resolve({ data: users });
        return Promise.resolve({ data: {} });
    });
    render(<Tickets userData={{ roles: [{ role: 'administrator' }] }} />);
    const box = await screen.findByRole('searchbox', { name: 'Assign to...' });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'bob' } });
    expect(screen.queryByRole('button', { name: 'Ann Person (ann)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Bob Person (bob)' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/tickets/7/assign', { assigned_to_id: 4 }));
    expect(api.get).not.toHaveBeenCalledWith('/directory', expect.anything());
});

test('notification recipients: added and removed at once; an administrator cannot be removed', async () => {
    api.get.mockImplementation((url) => {
        if (url === '/users') return Promise.resolve({ data: users });
        if (url === '/user-preferences') return Promise.resolve({ data: { ticket_notification_user_ids: '4' } });
        return Promise.resolve({ data: {} });
    });
    render(<PreferencesTab userData={{ user: { can_list_users: true }, roles: [{ role: 'administrator' }] }} accessiblePages={{}} />);
    const tickets = within(await screen.findByRole('group', { name: /Ticket Notifications/ }));
    const bob = (await tickets.findByText('Bob Person (bob) - bob@example.org')).closest('li');
    expect(within(bob).queryByRole('button', { name: 'Remove' })).toBeNull();
    const ann = (await within(tickets.getByRole('list', { name: 'Add people' })).findByText('Ann Person (ann)')).closest('li');
    fireEvent.click(within(ann).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/user-preferences', expect.objectContaining({ ticket_notification_user_ids: '4,3' })));
    const listed = (await tickets.findByText('Ann Person (ann) - ann@example.org')).closest('li');
    const remove = within(listed).getByRole('button', { name: 'Remove' });
    await waitFor(() => expect(remove).toBeEnabled());
    fireEvent.click(remove);
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith('/user-preferences', expect.objectContaining({ ticket_notification_user_ids: '4' })));
});
