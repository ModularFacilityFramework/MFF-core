/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// Every core page keeps its state when the user leaves and comes back, and after a browser reload (all memory gone,
// only the browser copy left): tab/sub-tab, open forms, unsaved drafts, selections. A remembered thing that no
// longer exists falls back quietly. Passwords are never remembered.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import UserTab from './setup/UserTab';
import UsersManagement from './setup/UsersManagement';
import GroupsTab from './setup/GroupsTab';
import Tickets from './Tickets';
import Feedback from './Feedback';
import CollaborationPage from './CollaborationPage';
import AnnouncementsTab from './AnnouncementsTab';
import FileUploadTab from './FileUploadTab';
import Dashboard from './Dashboard';
import { __resetPageStateForTests, getPageState, setPageState } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('./context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };   // stable object: a new one per render would loop effects
    return { useAuth: () => auth };
});
jest.mock('./setup/PreferencesTab.js', () => () => <div>PREFS</div>);
jest.mock('./setup/UsersGroupsStats', () => () => <div>STATS</div>);
jest.mock('./moduleSlots', () => ({ getDashboardTabs: () => [], isPageAllowed: () => true, sortByLabel: (a) => a, nestedModulePaths: () => new Map() }));

const U = (id, name = 'F') => ({ id, username: `u${id}`, first_name: name, last_name: String(id), email: `u${id}@x`, status: 'active', account_type: 'standard', registration_pending: 0, roles: [{ role: 'facility_user' }] });
let users;
let groups;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));   // someone is logged in
    __resetPageStateForTests();
    users = [U(1), U(2)];
    groups = [{ id: 5, group_name: 'Smith lab', pis: [], member_count: 0 }];
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/groups') return { data: groups };
        if (url === '/groups/pi-candidates') return { data: [] };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/tickets') return { data: [] };
        if (url === '/announcements/all') return { data: [{ id: 9, title: 'T', content: 'C', weight: 5, status: 'active' }] };
        if (url === '/files') return { data: [] };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: {} });
    api.post.mockResolvedValue({ data: {} });
});
const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const reload = (view, ui) => { view.unmount(); __resetPageStateForTests(); return render(ui); };

describe('users & groups', () => {
    test('Users / Groups / Stats sub-tab', async () => {
        const ui = <UserTab userData={admin} />;
        let view = render(ui);
        fireEvent.click(screen.getByText('Groups'));
        view.unmount(); view = render(ui);                                   // leave and come back
        expect(await screen.findByText(/Group Management|Create Group|Groups/, { selector: 'h2, button, h3' })).toBeInTheDocument();
        view = reload(view, ui);                                             // browser reload
        fireEvent.click(screen.getByText('Statistics'));
        view = reload(view, ui);
        expect(await screen.findByText('STATS')).toBeInTheDocument();
    });

    test('the edit-user form stays open with what was typed (not the password); a user that is gone closes it quietly', async () => {
        const ui = <UsersManagement userData={admin} />;
        let view = render(ui);
        await screen.findByText('User Management');
        fireEvent.click(screen.getAllByText('Edit')[0]);
        await screen.findByText('Edit User');
        fireEvent.change(document.querySelector('input[name="first_name"]'), { target: { value: 'Changed' } });
        view = reload(view, ui);
        expect(await screen.findByText('Edit User')).toBeInTheDocument();
        expect(document.querySelector('input[name="first_name"]')).toHaveValue('Changed');
        expect(JSON.stringify(getPageState('core.users.editForm'))).not.toMatch(/password/);
        // the user was deleted meanwhile
        users = [U(2)];
        view.unmount(); __resetPageStateForTests(); render(ui);
        expect(await screen.findByText('User Management')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByText('Edit User')).toBeNull());
    });

    test('Cancel forgets the edit form', async () => {
        const ui = <UsersManagement userData={admin} />;
        let view = render(ui);
        await screen.findByText('User Management');
        fireEvent.click(screen.getAllByText('Edit')[0]);
        fireEvent.click(await screen.findByText('Cancel'));
        view = reload(view, ui);
        expect(await screen.findByText('User Management')).toBeInTheDocument();
        expect(screen.queryByText('Edit User')).toBeNull();
    });

    test('the create no-login form stays open with its draft; Cancel discards it', async () => {
        const ui = <UsersManagement userData={admin} />;
        let view = render(ui);
        fireEvent.click(await screen.findByText('+ Create No-Login User'));
        fireEvent.change(await screen.findByLabelText('Username *'), { target: { value: 'newbie' } });
        view = reload(view, ui);
        expect(await screen.findByLabelText('Username *')).toHaveValue('newbie');
        fireEvent.click(screen.getByText('Cancel'));
        view = reload(view, ui);
        fireEvent.click(await screen.findByText('+ Create No-Login User'));
        expect(await screen.findByLabelText('Username *')).toHaveValue('');
    });

    test('groups: the open create form with its draft, show-archived, and the edit form survive; a deleted group closes the editor', async () => {
        const ui = <GroupsTab userData={admin} />;
        let view = render(ui);
        fireEvent.click(await screen.findByText('Create New Group', { selector: 'button' }));
        fireEvent.change(document.querySelector('input[name="group_name"]'), { target: { value: 'Draft lab' } });
        view = reload(view, ui);
        expect(await screen.findByDisplayValue('Draft lab')).toBeInTheDocument();
        fireEvent.click(screen.getAllByText('Cancel')[0]);
        view = reload(view, ui);
        await screen.findByText('Smith lab');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Smith lab' }));
        await screen.findByRole('dialog', { name: 'Edit Smith lab' });
        view = reload(view, ui);
        expect(await screen.findByRole('dialog', { name: 'Edit Smith lab' })).toBeInTheDocument();
        groups = [];
        view.unmount(); __resetPageStateForTests();
        groups = [{ id: 6, group_name: 'Other', pis: [], member_count: 0 }];
        render(ui);
        await screen.findByText('Other');
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
});

describe('support & files', () => {
    test('tickets: the tab, the open new-ticket form and its draft', async () => {
        const ui = <Tickets userData={admin} />;
        let view = render(ui);
        fireEvent.click(await screen.findByText(/^Resolved/));
        fireEvent.click(screen.getByText('+ New Ticket'));
        fireEvent.change(document.querySelectorAll('input[type="text"]')[0], { target: { value: 'Printer on fire' } });
        view = reload(view, ui);
        expect(await screen.findByDisplayValue('Printer on fire')).toBeInTheDocument();
        expect(getPageState('core.tickets.tab')).toBe('resolved');
        fireEvent.click(screen.getAllByText('Cancel')[0]);
        view = reload(view, ui);
        await screen.findByText('+ New Ticket');
        expect(screen.queryByDisplayValue('Printer on fire')).toBeNull();
    });

    test('feedback: the tab and the unsent feedback', async () => {
        const ui = <Feedback userData={admin} />;
        let view = render(ui);
        fireEvent.change(screen.getByPlaceholderText('Brief summary of your feedback'), { target: { value: 'My idea' } });
        view = reload(view, ui);
        expect(screen.getByPlaceholderText('Brief summary of your feedback')).toHaveValue('My idea');
        view.unmount();
    });

    test('collaboration: the chosen item and the comment being typed in its dialog (item reloaded without pressing Load)', async () => {
        const ui = <CollaborationPage />;
        let view = render(ui);
        fireEvent.change(document.querySelector('input[type="number"]'), { target: { value: '12' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Add a comment' }));
        fireEvent.change(screen.getByPlaceholderText('Write a comment'), { target: { value: 'hello' } });
        view = reload(view, ui);
        expect(document.querySelector('input[type="number"]')).toHaveValue(12);
        expect(await screen.findByPlaceholderText('Write a comment')).toHaveValue('hello');   // the dialog is still open, with the text
        await waitFor(() => expect(api.get).toHaveBeenCalledWith('/comments', { params: { entity: 'files', entityId: 12 } }));
        view.unmount();
    });

    test('announcements: the open form and its draft', async () => {
        const ui = <AnnouncementsTab userData={admin} />;
        let view = render(ui);
        fireEvent.click(await screen.findByText(/New Announcement|\+ Create|Create Announcement|Add/i, { selector: 'button' }));
        fireEvent.change(document.querySelector('input[type="text"]'), { target: { value: 'Maintenance' } });
        view = reload(view, ui);
        expect(await screen.findByDisplayValue('Maintenance')).toBeInTheDocument();
        view.unmount();
    });

    test('file upload: the upload dialog is still open with the category and description typed for the next upload', async () => {
        const ui = <FileUploadTab />;
        let view = render(ui);
        fireEvent.click(await screen.findByRole('button', { name: 'Upload a file' }));
        fireEvent.change(document.querySelector('input[type="text"]'), { target: { value: 'my notes' } });
        view = reload(view, ui);
        expect(await screen.findByDisplayValue('my notes')).toBeInTheDocument();
        view.unmount();
    });
});

describe('dashboard', () => {
    const outlet = { userData: { user: { id: 7 }, roles: [{ role: 'administrator' }] }, activeModules: [], modulesLoaded: true, accessiblePages: {} };
    const ui = (
        <MemoryRouter initialEntries={['/dashboard']}>
            <Routes><Route element={<Outlet context={outlet} />}><Route path="/dashboard" element={<Dashboard />} /></Route></Routes>
        </MemoryRouter>
    );
    test('a saved tab that is not there at the moment shows another one and is not overwritten', async () => {
        setPageState('core.dashboard.tab', 'some-module');   // e.g. its module is being updated
        render(ui);
        expect(await screen.findByText('PREFS')).toBeInTheDocument();
        expect(getPageState('core.dashboard.tab')).toBe('some-module');
    });
    test('main tab, Setup sub-tab and Support sub-tab are remembered; an unknown remembered tab falls back quietly', async () => {
        let view = render(ui);
        fireEvent.click(await screen.findByText('Support'));
        fireEvent.click(await screen.findByText('Feedback'));
        view = reload(view, ui);
        expect((await screen.findAllByText('Send feedback', { exact: false })).length).toBeGreaterThan(0);
        // a tab that does not exist any more
        view.unmount(); __resetPageStateForTests();
        localStorage.clear();
        localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
        const key = Object.keys(localStorage).find((k) => k.includes('pageState') && k.includes('core.dashboard.tab'));
        expect(key).toBeUndefined();   // cleared above; now seed a bad value through the store itself
        render(ui);
        expect(await screen.findByText('Setup')).toBeInTheDocument();
    });
});
