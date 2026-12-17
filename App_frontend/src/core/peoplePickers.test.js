/* eslint-disable testing-library/no-unnecessary-act */
// People are chosen in the boxes of names, or one at a time in the person picker: the Collaboration page, a ticket's
// "Assign to" and the notification recipients. (The other places have their own tests.)
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import CollaborationPage from './CollaborationPage';
import Tickets from './Tickets';
import PreferencesTab from './setup/PreferencesTab';
import api from './api/client';
import { names, clickChip, dragChip } from './components/boxTesting';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() }, buildFileUrl: () => '', buildPublicAssetUrl: () => '' }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const users = [
    { id: 3, username: 'ann', first_name: 'Ann', last_name: 'Person', email: 'ann@example.org', label: 'Ann Person (ann)', account_type: 'standard', status: 'active', roles: [] },
    { id: 4, username: 'bob', first_name: 'Bob', last_name: 'Person', email: 'bob@example.org', label: 'Bob Person (bob)', account_type: 'standard', status: 'active', roles: ['administrator'] }
];

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    api.post.mockResolvedValue({ data: { success: true } });
    api.put.mockResolvedValue({ data: { success: true } });
    api.delete.mockResolvedValue({ data: { success: true } });
});

test('collaboration: two boxes, "Can edit" and "Can look"; a move replaces the share, a click ends it', async () => {
    let shares = [{ id: 21, target_user_id: 3, can_edit: 0 }, { id: 30, target_role: 'facility_staff', can_edit: 0 }];
    api.get.mockImplementation((url, config) => {
        if (url === '/shares') return Promise.resolve({ data: { items: shares } });
        if (url === '/comments') return Promise.resolve({ data: { items: [] } });
        if (url === '/directory') return Promise.resolve({ data: { users: config.params.ids ? users.filter((u) => config.params.ids.split(',').includes(String(u.id))) : users, groups: [] } });
        return Promise.resolve({ data: {} });
    });
    render(<CollaborationPage />);
    fireEvent.change(screen.getByPlaceholderText('Entity ID'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await waitFor(() => expect(names('Not shared with')).toEqual(['Bob Person (bob)']));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Can look' }).textContent).toContain('Ann Person (ann)'));
    expect(screen.getByRole('group', { name: 'Can look' }).textContent).toContain('facility_staff');
    expect(names('Can look')).toEqual(['Ann Person (ann)']);                     // a share to a role stays where it is
    expect(screen.queryByPlaceholderText('Target user ID')).toBeNull();

    clickChip('Not shared with', 'Bob Person');                                  // a click = can look
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/shares', { entity: 'files', entityId: 12, targetUserId: 4, canEdit: false }));
    await act(async () => {});
    // the boxes take nothing while a change is on its way: drag until the earlier one is through
    await waitFor(() => { dragChip('view', 'Can edit', 'user', 3); expect(api.delete).toHaveBeenCalledWith('/shares/21'); });
    expect(api.post).toHaveBeenCalledWith('/shares', { entity: 'files', entityId: 12, targetUserId: 3, canEdit: true });

    shares = [{ id: 22, target_user_id: 3, can_edit: 1 }, { id: 23, target_user_id: 3, can_edit: 0 }];
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await waitFor(() => expect(names('Can edit')).toEqual(['Ann Person (ann)']));
    await act(async () => {});
    api.delete.mockClear();
    await waitFor(() => { if (!api.delete.mock.calls.length) clickChip('Can edit', 'Ann Person'); expect(api.delete).toHaveBeenCalledWith('/shares/23'); });   // both of this person's shares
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
    await waitFor(() => expect(tickets.getByRole('group', { name: 'Recipients' }).textContent).toContain('Bob Person (bob)'));
    expect(names('Recipients', tickets)).toEqual([]);                            // Bob is locked in: nothing to take out
    clickChip('Not a recipient', 'Ann Person', tickets);
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/user-preferences', expect.objectContaining({ ticket_notification_user_ids: '4,3' })));
    await waitFor(() => expect(names('Recipients', tickets)).toEqual(['Ann Person (ann)']));
    await act(async () => {});
    clickChip('Recipients', 'Ann Person', tickets);
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith('/user-preferences', expect.objectContaining({ ticket_notification_user_ids: '4' })));
});
