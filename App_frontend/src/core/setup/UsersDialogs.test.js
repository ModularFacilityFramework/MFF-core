/* eslint-disable testing-library/render-result-naming-convention */
// Users & Groups -> Users: everything that is added or edited opens in core's dialog over the list (the user's rule 4a):
// Edit User, Create No-Login User, Block a name, Approve (with its project step) and Approve & merge. Save/Create closes
// it; Cancel, the x and Escape close it WITHOUT saving and drop the draft; a half-typed form is still there after leaving
// or reloading. The lists under it have core's search box (rule 4b).
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement from './UsersManagement';
import { __resetPageStateForTests, getPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const base = { roles: [{ role: 'facility_user' }], account_type: 'standard', status: 'active', registration_pending: 0, last_login: null };
const users = [
    { ...base, id: 1, username: 'abell', first_name: 'Anna', last_name: 'Bell', email: 'anna@lab.example' },
    { ...base, id: 2, username: 'zorro', first_name: 'Carl', last_name: 'Annable', email: 'carl@other.example' },
    { ...base, id: 3, username: 'newbie', first_name: 'Nell', last_name: 'New', email: 'nell@x', status: 'inactive', registration_pending: 1 }
];
const record = { id: 12, username: 'rec', first_name: 'Rec', last_name: 'Person', email: 'rec@x', status: 'active', reasons: ['same name'] };
const blocked = [
    { username: 'frontdesk', added_by_username: 'boss', added_at: '2026-03-05T10:00:00Z' },
    { username: 'kiosk', added_by_username: 'ana', added_at: '2026-03-06T10:00:00Z' }
];
const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        if (url === '/users/blocked-names') return { data: { names: blocked } };
        if (url === '/users/merge-log') return { data: { entries: [
            { id: 1, created_at: '2026-11-27T10:00:00Z', action: 'merge', performed_by: 7, performed_by_username: 'boss', source_user_id: 30, source_username: 'qrs123', target_user_id: 12, target_username: 'qrs123' },
            { id: 2, created_at: '2026-11-28T10:00:00Z', action: 'reject', performed_by: 7, performed_by_username: 'ana', source_user_id: 31, source_username: 'other', target_user_id: null, target_username: null }
        ] } };
        if (/\/project-options$/.test(url)) return { data: { available: false, projects: [] } };
        if (/\/merge-candidates$/.test(url)) return { data: { source: { id: 3, first_name: 'Nell', last_name: 'New', username: 'newbie', email: 'nell@x' }, problem: null, linked_target_id: null, suggestions: [record], records: [record] } };
        if (url.startsWith('/users/linux-accounts')) return { data: { accounts: {} } };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: { success: true } });
    api.post.mockResolvedValue({ data: { success: true, id: 99 } });
});

const open = async () => { const view = render(<UsersManagement userData={admin} />); await screen.findByText('User Management'); return view; };
const reload = (view) => { view.unmount(); __resetPageStateForTests(); return render(<UsersManagement userData={admin} />); };
const dialog = (name) => screen.getByRole('dialog', { name });
const noDialog = () => expect(screen.queryByRole('dialog')).toBeNull();

describe('Edit User', () => {
    const edit = (name = 'abell') => fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }));

    test('"Edit" is on the user\'s own row and opens a dialog over the list, which stays where it is', async () => {
        await open();
        edit();
        const form = dialog('Edit User');
        expect(within(form).getByLabelText('Username')).toHaveValue('abell');
        expect(within(form).getByLabelText('First Name')).toHaveValue('Anna');
        expect(screen.getByText('Active Users')).toBeInTheDocument();      // not replaced by the form
        expect(screen.getAllByText('Edit User')).toHaveLength(1);
    });

    test('Cancel, the x and Escape close it without saving and drop what was typed', async () => {
        await open();
        for (const how of ['Cancel', 'x', 'Escape']) {
            edit();
            const form = dialog('Edit User');
            fireEvent.change(within(form).getByLabelText('First Name'), { target: { name: 'first_name', value: 'Typed' } });
            if (how === 'Cancel') fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
            else if (how === 'x') fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
            else fireEvent.keyDown(form, { key: 'Escape' });
            noDialog();
            expect(getPageState('core.users.editForm')).toBeFalsy();
            edit();
            expect(within(dialog('Edit User')).getByLabelText('First Name')).toHaveValue('Anna');
            fireEvent.keyDown(dialog('Edit User'), { key: 'Escape' });
        }
        expect(api.put).not.toHaveBeenCalled();
    });

    test('Save sends the change and closes the dialog; a refusal is shown inside it and it stays', async () => {
        await open();
        edit('zorro');
        const form = dialog('Edit User');
        fireEvent.change(within(form).getByLabelText('Last Name'), { target: { name: 'last_name', value: 'Annabel' } });
        api.put.mockRejectedValueOnce({ response: { data: { message: 'That e-mail is taken.' } } });
        fireEvent.click(within(form).getByRole('button', { name: 'Save Changes' }));
        expect(await within(form).findByRole('alert')).toHaveTextContent('That e-mail is taken.');
        fireEvent.click(within(form).getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(api.put).toHaveBeenLastCalledWith('/users/2', expect.objectContaining({ last_name: 'Annabel' })));
        await waitFor(() => noDialog());
    });

    test('what was typed is still there after leaving or reloading, the password never is', async () => {
        const view = await open();
        edit();
        fireEvent.change(within(dialog('Edit User')).getByLabelText('First Name'), { target: { name: 'first_name', value: 'Half typed' } });
        reload(view);
        expect(await screen.findByRole('dialog', { name: 'Edit User' })).toBeInTheDocument();
        expect(within(dialog('Edit User')).getByLabelText('First Name')).toHaveValue('Half typed');
        expect(JSON.stringify(getPageState('core.users.editForm'))).not.toMatch(/password/);
    });
});

describe('Create No-Login User', () => {
    const start = () => fireEvent.click(screen.getByRole('button', { name: '+ Create No-Login User' }));

    test('opens as a dialog; Escape and Cancel drop the draft; Create closes it', async () => {
        const view = await open();
        start();
        let form = dialog('Create No-Login User');
        fireEvent.change(within(form).getByLabelText('Username *'), { target: { name: 'username', value: 'half' } });
        fireEvent.keyDown(form, { key: 'Escape' });
        noDialog();
        start();
        form = dialog('Create No-Login User');
        expect(within(form).getByLabelText('Username *')).toHaveValue('');
        fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
        noDialog();
        expect(api.post).not.toHaveBeenCalled();

        start();
        form = dialog('Create No-Login User');
        const fill = (label, value) => fireEvent.change(within(form).getByLabelText(label), { target: { value } });
        fill('Username *', 'phd1'); fill('First name *', 'Pia'); fill('Last name *', 'Student'); fill('Email *', 'pia@x.org');
        reload(view);                                                        // still open with the draft
        form = await screen.findByRole('dialog', { name: 'Create No-Login User' });
        expect(within(form).getByLabelText('Username *')).toHaveValue('phd1');
        fireEvent.click(within(form).getByRole('button', { name: 'Create No-Login User' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/users/no-login', expect.objectContaining({ username: 'phd1', email: 'pia@x.org' })));
        await waitFor(() => noDialog());
    });
});

describe('Blocked user names', () => {
    const show = async () => { await open(); fireEvent.click(screen.getByRole('button', { name: /Blocked user names/ })); await screen.findByText('frontdesk'); };

    test('"Block a name" opens a dialog; Cancel and Escape drop the typed name; Block saves and closes', async () => {
        await show();
        for (const how of ['Cancel', 'Escape']) {
            fireEvent.click(screen.getByRole('button', { name: 'Block a name' }));
            const form = dialog('Block a name');
            expect(within(form).getByRole('button', { name: 'Block this name' })).toBeDisabled();
            fireEvent.change(within(form).getByLabelText('Name to block'), { target: { value: 'typed' } });
            if (how === 'Cancel') fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
            else fireEvent.keyDown(form, { key: 'Escape' });
            noDialog();
        }
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Block a name' }));
        expect(within(dialog('Block a name')).getByLabelText('Name to block')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('Name to block'), { target: { value: 'lobby' } });
        fireEvent.click(screen.getByRole('button', { name: 'Block this name' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/users/blocked-names', { username: 'lobby' }));
        await waitFor(() => noDialog());
    });

    test('the search box above the list filters as you type', async () => {
        await show();
        const box = screen.getByRole('searchbox', { name: 'Search blocked names' });
        fireEvent.change(box, { target: { value: 'ana' } });                 // who added it
        expect(screen.getByText('kiosk')).toBeInTheDocument();
        expect(screen.queryByText('frontdesk')).toBeNull();
        fireEvent.change(box, { target: { value: 'zzz' } });
        expect(screen.getByText('No blocked name matches.')).toBeInTheDocument();
    });
});

describe('Approve and Approve & merge', () => {
    test('Approve opens a dialog over the list; Escape closes it and approves nobody', async () => {
        api.get.mockImplementation(async (url) => {
            if (url === '/users') return { data: { users } };
            if (/\/project-options$/.test(url)) return { data: { available: true, projects: [{ id: 5, number: 'P-5', title: 'Kinases', owner_label: 'Ann', target_access: 'none' }] } };
            return { data: url === '/users/job-positions' ? { jobPositions: [] } : [] };
        });
        await open();
        fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
        const form = await screen.findByRole('dialog', { name: 'Approve Nell New' });
        await within(form).findByTestId('project-assignment');
        expect(screen.getByText('Pending Approval')).toBeInTheDocument();
        fireEvent.keyDown(form, { key: 'Escape' });
        noDialog();
        expect(api.post).not.toHaveBeenCalled();
        expect(getPageState('core.users.approval')).toBeFalsy();
    });

    test('Approve & merge opens a dialog over the list; the x and Cancel close it and merge nothing', async () => {
        await open();
        fireEvent.click(screen.getByRole('button', { name: /Approve & merge…/ }));
        let form = await screen.findByRole('dialog', { name: 'Approve & merge' });
        expect(within(form).getByRole('button', { name: 'Approve & merge' })).toBeDisabled();
        fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
        noDialog();
        fireEvent.click(screen.getByRole('button', { name: /Approve & merge…/ }));
        form = await screen.findByRole('dialog', { name: 'Approve & merge' });
        fireEvent.keyDown(form, { key: 'Escape' });
        noDialog();
        expect(api.post).not.toHaveBeenCalled();
        expect(getPageState('core.users.merge')).toBeUndefined();
    });

    test('the merge log has the search box above it', async () => {
        await open();
        fireEvent.click(screen.getByRole('button', { name: /Merge log/ }));
        const box = await screen.findByRole('searchbox', { name: 'Search the merge log' });
        expect(screen.getByText('Approved and merged')).toBeInTheDocument();
        fireEvent.change(box, { target: { value: 'rejected' } });
        expect(screen.queryByText('Approved and merged')).toBeNull();
        expect(screen.getByText('Registration rejected')).toBeInTheDocument();
        fireEvent.change(box, { target: { value: 'zzz' } });
        expect(screen.getByText('No merge log entry matches.')).toBeInTheDocument();
    });
});
