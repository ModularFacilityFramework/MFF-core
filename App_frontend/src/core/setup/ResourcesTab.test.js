// Users & Groups -> Resources: what a row shows, what one tick sends, and that the choices are remembered.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import ResourcesTab from './ResourcesTab';
import UserTab from './UserTab';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));
jest.mock('./UsersManagement', () => () => <div>users page</div>);

const modules = [
    { id: 'bench', label: 'Bench', private: false, accessLevels: true, pages: [{ key: 'setup', label: 'Bench setup', admin: true }] },
    { id: 'diary', label: 'Diary', private: true, accessLevels: false, pages: [] }
];
const user = (id, name, extra = {}) => ({
    kind: 'user', id, name, username: name.toLowerCase().split(' ')[0], group: 'Blue lab', roles: ['member'], active: true, fixedBy: [],
    modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] }, login: { enabled: true, pending: false }, ...extra
});
const users = [
    user(1, 'Ada Boss', { roles: ['administrator'], fixedBy: ['administrator'] }),
    user(2, 'Ben Own', { modules: { bench: { own: true, from: [] } } }),
    user(3, 'Cleo Group', { modules: { bench: { own: false, from: ['group Blue lab'] } }, storage: { own: false, from: ['role member'] } }),
    user(4, 'Dan Record', { login: { enabled: false, pending: false } })
];
const lists = {
    users,
    groups: [{ kind: 'group', id: 9, name: 'Blue lab', members: 3, fixedBy: [], modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] } }],
    roles: [{ kind: 'role', id: 5, name: 'member', members: 3, fixedBy: [], modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] },
        appPages: [{ name: 'Tags', open: true }, { name: 'Users Management', open: false }] }]
};
const pagesAnswer = { moduleId: 'bench', accessLevels: true, hasModule: true, fixed: false,
    pages: [{ key: 'setup', label: 'Bench setup', admin: true, own: null, level: 'none', from: 'everyone with the module' }] };

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    window.confirm = jest.fn(() => true);
    api.get.mockImplementation((url, config) => Promise.resolve({
        data: url === '/resources/pages' ? pagesAnswer : { list: config.params.list, modules, rows: lists[config.params.list], self: 1 }
    }));
    api.put.mockResolvedValue({ data: { success: true, message: 'Done.' } });
    api.patch.mockResolvedValue({ data: { success: true } });
});

const box = (name) => screen.getByRole('checkbox', { name });

test('shows what each person has and where it comes from', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ada Boss');
    expect(box('Bench for Ada Boss').checked).toBe(true);
    expect(box('Bench for Ada Boss').disabled).toBe(true);
    expect(box('Bench for Ben Own').checked).toBe(true);
    expect(box('Bench for Ben Own').disabled).toBe(false);
    expect(box('Bench for Cleo Group').disabled).toBe(true);
    expect(screen.getByText('from group Blue lab')).toBeTruthy();
    expect(box('Server storage for Cleo Group').checked).toBe(true);
    expect(screen.getByText('from role member')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Diary for Ben Own' })).toBeNull();   // private: not set here
    expect(box('Sign-in for Ada Boss').disabled).toBe(true);                            // one's own
    expect(box('Sign-in for Dan Record').checked).toBe(false);
});

test('one tick changes one grant and reads the list again', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(box('Bench for Ben Own'));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/modules-management/grants',
        { keepOthers: true, changes: [{ moduleId: 'bench', subjectType: 'user', subjectId: 2, level: null }] }, { __realToken: true }));
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/resources')).toHaveLength(2));
});

test('storage of a group asks first; sign-in of a person asks first', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Dan Record');
    fireEvent.click(box('Sign-in for Dan Record'));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('set a password'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/users/4/login', { enabled: true }, { __realToken: true }));
    await screen.findByText('Done.');

    fireEvent.click(screen.getByRole('button', { name: 'Groups' }));
    await screen.findByRole('checkbox', { name: 'Server storage for Blue lab' });
    window.confirm.mockReturnValueOnce(false);
    fireEvent.click(box('Server storage for Blue lab'));
    expect(api.put).toHaveBeenCalledTimes(1);
    fireEvent.click(box('Server storage for Blue lab'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/storage', { kind: 'group', id: 9, enabled: true }, { __realToken: true }));
});

test('the pages of a module can be set none, look only or change', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    const select = await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not set here', 'None', 'Look only', 'Change']);
    fireEvent.change(select, { target: { value: 'read' } });
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/modules-management/grants',
        { keepOthers: true, changes: [{ moduleId: 'bench', pageKey: 'setup', subjectType: 'user', subjectId: 2, level: 'read' }] }, { __realToken: true }));
});

test('the app\'s own pages show on the role rows', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(screen.getByRole('button', { name: 'Roles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'App pages of member' }));
    expect(screen.getByText('Tags: open')).toBeTruthy();
    expect(screen.getByText('Users Management: not open')).toBeTruthy();
});

test('list, search, sorting and the open pages are still there after leaving and coming back', async () => {
    const view = render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: 'own' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Name, descending' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    view.unmount();

    render(<ResourcesTab />);
    await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    expect(screen.getByRole('searchbox', { name: 'Search' }).value).toBe('own');
    expect(screen.queryByText('Cleo Group')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sort by Name, descending' }).getAttribute('aria-pressed')).toBe('true');
});

test('only developer and administrator get the Resources tab', async () => {
    const { unmount } = render(<UserTab userData={{ roles: [{ role: 'facility_manager' }] }} />);
    expect(screen.queryByText('Resources')).toBeNull();
    unmount();
    render(<UserTab userData={{ roles: [{ role: 'administrator' }] }} />);
    fireEvent.click(screen.getByText('Resources'));
    expect(await screen.findByText('Ben Own')).toBeTruthy();
});
