/* eslint-disable testing-library/no-node-access, testing-library/prefer-screen-queries */
// Users & Groups -> Resources -> Windows computers: the two lists and the role boxes are a draft until "Save and apply", the draft is kept,
// the result is shown per person, and "No longer have access" can delete a person from the computer.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import ResourcesTab from './ResourcesTab';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));
jest.mock('./UsersManagement', () => () => <div>users page</div>);

const REAL = { __realToken: true };
const people = [
    { id: 3, username: 'cleo', first_name: 'Cleo', last_name: 'Group', status: 'active' },
    { id: 2, username: 'ben', first_name: 'Ben', last_name: 'Own', status: 'active' },
    { id: 8, username: 'old', first_name: 'Old', last_name: 'Gone', status: 'inactive' }
];
const groups = [{ id: 9, group_name: 'Blue lab', archived_at: null }, { id: 10, group_name: 'Closed lab', archived_at: '2026-01-05' }];
const equipmentGroups = [{ id: 4, name: 'Robot users', archived: false }, { id: 6, name: 'Old robot', archived: true }];
const computer = (more = {}) => ({
    id: '5', name: 'pc1', state: 'ready', reason: null, boxes: { admins: [], users: [] }, people: [], former: [], notAllowed: [], ...more
});
let linux;
const base = () => ({
    available: true, checking: false, wishedBy: {}, grants: { groups: [], roles: [] },
    settings: { homeBase: '/home', orgGroup: null, managedGroups: [], protected: [] },
    canApply: true, testPassed: false, signInTested: false, pending: { changes: [], blocked: [], hash: '' },
    signInTicks: [], signInFrom: {}, signInReport: [],
    machines: [{ id: '5', name: 'pc1', role: 'workstation', os: 'windows', state: 'ready', mode: 'off', testMachine: false, helperApplies: true, wantedVersion: 3, signIn: 'report', accounts: 0 }],
    accounts: [], windows: { computers: [computer()], roles: [{ id: 5, name: 'member' }] }
});

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    window.confirm = jest.fn(() => true);
    linux = base();
    api.get.mockImplementation((url, config) => {
        if (url === '/resources/jobs') return Promise.resolve({ data: { available: false } });
        if (url === '/resources/linux') return Promise.resolve({ data: linux });
        if (url === '/groups') return Promise.resolve({ data: groups });
        if (url === '/users') return Promise.resolve({ data: people });
        if (url === '/equipment-groups') return Promise.resolve({ data: { groups: equipmentGroups } });
        return Promise.resolve({ data: { list: config.params.list, modules: [], rows: [], self: 1 } });
    });
    api.put.mockResolvedValue({ data: { success: true, message: 'Saved and applied.' } });
    api.delete.mockResolvedValue({ data: { success: true, message: 'Saved and applied.' } });
});

const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Windows computers' }));
    await screen.findByRole('region', { name: 'pc1' });
};
const group = (name) => screen.getByRole('group', { name });
const chip = (box, text) => within(group(box)).getByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes(text));
const drag = (from, text, to) => {
    let held = '';
    const dataTransfer = { setData: (_, value) => { held = value; }, getData: () => held };
    fireEvent.dragStart(chip(from, text), { dataTransfer });
    fireEvent.drop(group(to), { dataTransfer });
};
// people and groups are in the sharing lists: what is in one, and what "Add" offers under it
const inList = (name, text, where = screen) => within(where.getByRole('list', { name })).queryByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes(text));
const press = (name, text, button, where = screen) => fireEvent.click(within(inList(name, text, where).closest('li')).getByRole('button', { name: button }));
const HAS = { Administrators: 'Administrators of this computer', Users: 'Users of this computer' };
const loaded = async () => { await within(screen.getByRole('list', { name: 'Add users' })).findByText(/Blue lab/); };

test('the tab is always there: before the first read, with no computer listed, and with no machine module', async () => {
    linux.windows = { roles: [], computers: [] };
    const view = render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Windows computers' }));
    expect(await screen.findByText('No Windows computer is listed yet. The computers come from Fleet: add one there.')).toBeTruthy();
    view.unmount();
    linux = { available: false };
    render(<ResourcesTab />);
    expect(await screen.findByText(/The computers come from Fleet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Windows computers' }).getAttribute('aria-pressed')).toBe('true');
});

test('a computer that is off or not read yet is listed with its state on it, and no button asks for a check', async () => {
    linux.windows = { roles: [], computers: [computer({ state: 'unmanaged', reason: 'Fleet does not manage it yet.' }),
        computer({ id: '6', name: 'pc2', state: 'ready', reason: 'The computer has not been read yet.' })] };
    render(<ResourcesTab />);
    await open();
    expect(screen.getByText('State: unmanaged. Fleet does not manage it yet.')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'pc2' })).getByText('The computer has not been read yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Check/ })).toBeNull();
});

test('Administrators and Users start empty and add as sharing does; roles stay chips', async () => {
    render(<ResourcesTab />);
    await open();
    await loaded();
    expect(screen.getByRole('group', { name: 'Administrators' }).textContent).toContain('None');
    expect(screen.getByRole('group', { name: 'Users' }).textContent).toContain('None');
    for (const list of ['Add administrators', 'Add users']) {
        for (const name of ['Blue lab', 'Robot users', 'Cleo Group (cleo)', 'Ben Own (ben)']) expect(inList(list, name)).toBeTruthy();
        expect(inList(list, 'Closed lab')).toBeNull();
        expect(inList(list, 'Old robot')).toBeNull();
        expect(inList(list, 'Old Gone')).toBeNull();
    }
    expect(chip('Roles with no access', 'member')).toBeTruthy();
    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Search people and groups' })[1], { target: { value: 'cleo' } });
    expect(inList('Add users', 'Cleo Group')).toBeTruthy();
    expect(inList('Add users', 'Ben Own')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save and apply' })).toBeTruthy();
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
    // the sign-in column and the yes box are gone: one place only
    expect(screen.queryByText('Windows PCs: changes waiting for your yes')).toBeNull();
});

test('adding and removing is only a draft until "Save and apply"; adding to one list takes out of the other', async () => {
    const { unmount } = render(<ResourcesTab />);
    await open();
    await loaded();
    press('Add users', 'Cleo Group', 'Add');
    press('Add users', 'Blue lab', 'Add');
    fireEvent.click(chip('Roles with no access', 'member'));
    press('Add administrators', 'Ben Own', 'Add');
    expect(inList('Add administrators', 'Cleo Group').textContent).toContain('- in Users');
    press('Add administrators', 'Cleo Group', 'Add');                  // moved from one list to the other
    expect(inList(HAS.Users, 'Cleo Group')).toBeNull();
    expect(screen.getByText(/Unsaved changes: nothing has been sent to pc1 yet\./)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    // leaving the page and coming back (or reloading) keeps the draft and the chosen tab
    unmount();
    render(<ResourcesTab />);
    await screen.findByRole('region', { name: 'pc1' });
    await within(screen.getByRole('list', { name: HAS.Administrators })).findByText(/Ben Own/);
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    expect(inList(HAS.Users, 'Blue lab')).toBeTruthy();
    expect(chip('User roles', 'member')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access',
        { admins: [{ type: 'user', id: 2 }, { type: 'user', id: 3 }], users: [{ type: 'group', id: 9 }, { type: 'role', id: 5 }] }, REAL));
    await waitFor(() => expect(screen.queryByText(/Unsaved changes/)).toBeNull());
    expect(await screen.findByText('Saved and applied.')).toBeTruthy();
});

test('Remove takes out, a role is dragged between boxes; a disabled person already listed is still shown', async () => {
    linux.windows = { roles: [{ id: 5, name: 'member' }], computers: [computer({ boxes: {
        admins: [{ type: 'user', id: 8, label: 'Old Gone (old)' }],
        users: [{ type: 'user', id: 2, label: 'Ben Own (ben)' }, { type: 'group', id: 9, label: 'Blue lab' }, { type: 'role', id: 5, label: 'member' }]
    } })] };
    render(<ResourcesTab />);
    await open();
    await within(screen.getByRole('list', { name: 'Add users' })).findByText(/Cleo Group/);
    expect(inList(HAS.Administrators, 'Old Gone')).toBeTruthy();
    press(HAS.Users, 'Ben Own', 'Remove');
    press(HAS.Users, 'Blue lab', 'Remove');
    drag('User roles', 'member', 'Administrator roles');
    expect(screen.getByRole('group', { name: 'Users' }).textContent).toContain('None');
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access',
        { admins: [{ type: 'user', id: 8 }, { type: 'role', id: 5 }], users: [] }, REAL));
});

test('says for each person how it went: done, failed with the reason, waiting because the computer is off, blocked', async () => {
    linux.windows = { roles: [], computers: [computer({
        people: [
            { login: 'ben', name: 'Ben Own', userId: 2, level: 'user', via: 'user', state: 'done', reason: null },
            { login: 'cleo', name: 'Cleo Group', userId: 3, level: 'admin', via: 'group', state: 'failed', reason: 'pc1: directory down' },
            { login: 'dan', name: 'Dan Record', userId: 4, level: 'user', via: 'user', state: 'waiting', reason: 'The computer is off.' },
            { login: 'eve', name: 'Eve Other', userId: 5, level: 'user', via: 'user', state: 'blocked', reason: 'Account not yet made: this user name cannot be a Linux name.' }
        ]
    })] };
    render(<ResourcesTab />);
    await open();
    const rowOf = (name) => screen.getByRole('row', { name: new RegExp(name) });
    expect(within(rowOf('Ben Own')).getByText('Done')).toBeTruthy();
    expect(within(rowOf('Cleo Group')).getByText('Failed')).toBeTruthy();
    expect(within(rowOf('Cleo Group')).getByText('pc1: directory down')).toBeTruthy();
    expect(within(rowOf('Cleo Group')).getByText('through a group')).toBeTruthy();
    expect(within(rowOf('Dan Record')).getByText('Waiting')).toBeTruthy();
    expect(within(rowOf('Dan Record')).getByText('The computer is off.')).toBeTruthy();
    expect(within(rowOf('Eve Other')).getByText('Blocked')).toBeTruthy();
    // nobody is asked for a number: the account on the server is made by itself
    expect(screen.queryByPlaceholderText('University number')).toBeNull();
});

test('lists who no longer has access with the date, why and the state, and deletes one only after the question', async () => {
    linux.windows = { roles: [], computers: [computer({
        former: [
            { login: 'ben', name: 'Ben Own', userId: 2, since: '2026-12-16T09:05:00', why: 'removed', state: 'blocked', reason: null, deleting: false },
            { login: 'gone1', name: 'Gina One', userId: 7, since: '2026-12-01T09:05:00', why: 'deleted', state: 'waiting', reason: 'The computer is off.', deleting: false },
            { login: 'dan', name: 'Dan Record', userId: 4, since: '2026-11-30T09:05:00', why: 'left', state: 'blocked', reason: null, deleting: false },
            { login: 'eve', name: 'Eve Other', userId: 5, since: '2026-11-29T09:05:00', why: 'disabled', state: 'blocked', reason: null, deleting: false }
        ]
    })] };
    render(<ResourcesTab />);
    await open();
    expect(screen.getByText('No longer have access')).toBeTruthy();
    const rowOf = (name) => screen.getByRole('row', { name: new RegExp(name) });
    expect(within(rowOf('Ben Own')).getByText('16/12/2026')).toBeTruthy();
    expect(within(rowOf('Ben Own')).getByText('Removed from the list')).toBeTruthy();
    expect(within(rowOf('Ben Own')).getByText('Blocked')).toBeTruthy();
    expect(within(rowOf('Gina One')).getByText('01/12/2026')).toBeTruthy();
    expect(within(rowOf('Gina One')).getByText('MFF user deleted')).toBeTruthy();
    expect(within(rowOf('Gina One')).getByText('Waiting')).toBeTruthy();
    expect(within(rowOf('Gina One')).getByText('The computer is off.')).toBeTruthy();
    expect(within(rowOf('Dan Record')).getByText('Left the group or role')).toBeTruthy();
    expect(within(rowOf('Eve Other')).getByText('MFF user disabled')).toBeTruthy();

    window.confirm.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Ben Own from pc1' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/for good/));
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Gina One from pc1' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/resources/linux/windows/5/people/gone1', REAL));
});

test('a save holds only its own computer, says so there, and keeps what is not sent yet', async () => {
    linux.windows = { roles: [], computers: [computer(), computer({ id: '6', name: 'pc2' })] };
    let answer;
    api.put.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    render(<ResourcesTab />);
    await open();
    const pc = (name) => within(screen.getByRole('region', { name }));
    const addUser = (name, text) => press('Add users', text, 'Add', pc(name));
    await within(pc('pc1').getByRole('list', { name: 'Add users' })).findByText(/Cleo Group/);
    addUser('pc2', 'Ben Own');               // a draft of the other computer
    addUser('pc1', 'Cleo Group');
    fireEvent.click(pc('pc1').getByRole('button', { name: 'Save and apply' }));

    expect(pc('pc1').getByRole('button', { name: 'Saving and applying…' }).disabled).toBe(true);
    expect(pc('pc1').getByText(/pc1 is being saved/)).toBeTruthy();
    expect(pc('pc1').queryByText(/Unsaved changes/)).toBeNull();
    expect(pc('pc2').getByRole('button', { name: 'Save and apply' }).disabled).toBe(false);

    fireEvent.click(pc('pc2').getByRole('button', { name: 'Save and apply' }));       // while pc1 is still running
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/6/access', { admins: [], users: [{ type: 'user', id: 2 }] }, REAL));
    addUser('pc1', 'Blue lab');              // pc1 changed again before its answer
    answer({ data: { success: true, message: 'Saved, but not everyone is done. Waiting: cleo (off).' } });
    expect(await pc('pc1').findByText('Saved, but not everyone is done. Waiting: cleo (off).')).toBeTruthy();
    expect(pc('pc1').getByText(/Unsaved changes/)).toBeTruthy();
    expect(inList(HAS.Users, 'Blue lab', pc('pc1'))).toBeTruthy();
    expect(await pc('pc2').findByText('Saved and applied.')).toBeTruthy();
});

test('a computer the server is still saving, after a reload, says so', async () => {
    linux.windows = { roles: [], computers: [computer({ saving: true }), computer({ id: '6', name: 'pc2' })] };
    render(<ResourcesTab />);
    await open();
    expect(within(screen.getByRole('region', { name: 'pc1' })).getByRole('button', { name: 'Saving and applying…' }).disabled).toBe(true);
    expect(within(screen.getByRole('region', { name: 'pc2' })).getByRole('button', { name: 'Save and apply' }).disabled).toBe(false);
});

test('the chosen tab is remembered', async () => {
    const { unmount } = render(<ResourcesTab />);
    await open();
    unmount();
    render(<ResourcesTab />);
    expect(await screen.findByRole('region', { name: 'pc1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Windows computers' }).getAttribute('aria-pressed')).toBe('true');
    unmount();
});

test('an equipment group can be added like a group; an archived one is not offered', async () => {
    render(<ResourcesTab />);
    await open();
    await loaded();
    expect(inList('Add users', 'Old robot')).toBeNull();
    press('Add users', 'Robot users', 'Add');
    expect(inList(HAS.Users, 'Robot users')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access', { admins: [], users: [{ type: 'equipment', id: 4 }] }, REAL));
});
