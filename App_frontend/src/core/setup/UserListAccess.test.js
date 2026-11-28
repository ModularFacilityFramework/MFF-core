// The list of accounts (GET /users) is only asked for by someone the server lets read it: anyone else would just get
// a 403 on opening their dashboard.
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PreferencesTab from './PreferencesTab';
import UsersManagement from './UsersManagement';
import { canListUsers } from '../hooks/useRoles';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    buildFileUrl: (p) => `/files/${p}`,
    buildPublicAssetUrl: (p) => `/public/${p}`,
    errorMessage: (e) => String(e)
}));
jest.mock('../config/appConfig', () => ({ getConfigSync: () => ({ apiBasePath: '/api' }), getConfig: async () => ({}) }));
jest.mock('../config/modules', () => ({ getModules: async () => [], onModulesChanged: () => () => {}, onModulesReset: () => () => {}, getModulesSync: () => [], getModulesStatus: () => ({ unreachable: false }), onModulesStatusChanged: () => () => {} }));

const person = (role, extra = {}) => ({ user: { id: 7, ...extra }, roles: [{ role }] });
const askedForList = () => api.get.mock.calls.filter(([url]) => url === '/users').length;
const asked = (url) => api.get.mock.calls.some(([u]) => u === url);

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users: [] } };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        return { data: url === '/files' || url === '/groups' ? [] : {} };
    });
});

test('who may read the list: what the server says, else developers and administrators', () => {
    expect(canListUsers(person('developer'))).toBe(true);
    expect(canListUsers(person('administrator'))).toBe(true);
    for (const role of ['facility_user', 'facility_manager', 'facility_staff', 'facility_superuser']) {
        expect(canListUsers(person(role))).toBe(false);
    }
    expect(canListUsers(person('facility_superuser', { can_list_users: true }))).toBe(true);   // the superuser role
    expect(canListUsers(person('administrator', { can_list_users: false }))).toBe(false);
    expect(canListUsers(null)).toBe(false);
});

test.each(['facility_user', 'facility_manager', 'facility_staff'])('Preferences opened by a %s asks for no user list', async (role) => {
    render(<PreferencesTab userData={person(role, { can_list_users: false })} accessiblePages={{}} />);
    await waitFor(() => expect(asked('/user-preferences')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(askedForList()).toBe(0);
});

test('Preferences opened by an administrator still loads the list', async () => {
    render(<PreferencesTab userData={person('administrator', { can_list_users: true })} accessiblePages={{}} />);
    await waitFor(() => expect(askedForList()).toBe(1));
});

test('Users & Groups for a facility manager: a plain note, no request for the list, no error', async () => {
    render(<UsersManagement userData={person('facility_manager', { can_list_users: false })} />);
    expect(await screen.findByText('Only developers and administrators can see the list of users.')).toBeInTheDocument();
    await waitFor(() => expect(asked('/groups')).toBe(true));
    expect(askedForList()).toBe(0);
    expect(screen.queryByText(/Failed to load users/)).toBeNull();
    expect(screen.queryByText('Pending Approval')).toBeNull();
});

test('Users & Groups fetches the list once the permission arrives (a preview as someone else has ended)', async () => {
    const view = render(<UsersManagement userData={person('facility_user', { can_list_users: false })} />);
    await screen.findByText('Only developers and administrators can see the list of users.');
    view.rerender(<UsersManagement userData={person('developer', { can_list_users: true })} />);
    expect(await screen.findByText('Pending Approval')).toBeInTheDocument();
    expect(askedForList()).toBe(1);
});
