// Users & Groups -> Resources -> Windows computers: the two boxes are a draft until "Save and apply", the draft is kept,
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
const noChip = (box, text) => within(group(box)).queryByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes(text));
const drag = (from, text, to) => {
    let held = '';
    const dataTransfer = { setData: (_, value) => { held = value; }, getData: () => held };
    fireEvent.dragStart(chip(from, text), { dataTransfer });
    fireEvent.drop(group(to), { dataTransfer });
};
const loaded = () => within(group('No access')).findByText(/Blue lab/);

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

test('the boxes of the Access page: Administrators and Users start empty, and "No access" holds roles, groups and people', async () => {
    render(<ResourcesTab />);
    await open();
    await loaded();
    expect(within(group('Administrators')).getByText('None')).toBeTruthy();
    expect(within(group('Users')).getByText('None')).toBeTruthy();
    for (const name of ['member', 'Blue lab', 'Cleo Group (cleo)', 'Ben Own (ben)']) expect(chip('No access', name)).toBeTruthy();
    expect(noChip('No access', 'Closed lab')).toBeNull();
    expect(noChip('No access', 'Old Gone')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save and apply' })).toBeTruthy();
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
    // the sign-in column and the yes box are gone: one place only
    expect(screen.queryByText('Windows PCs: changes waiting for your yes')).toBeNull();
});

test('a click adds to Users, a drag makes an administrator; it is only a draft until "Save and apply"', async () => {
    const { unmount } = render(<ResourcesTab />);
    await open();
    await loaded();
    fireEvent.click(chip('No access', 'Cleo Group'));
    fireEvent.click(chip('No access', 'Blue lab'));
    fireEvent.click(chip('No access', 'member'));
    drag('No access', 'Ben Own', 'Administrators');
    drag('Users', 'Cleo Group', 'Administrators');                 // moved from one box to the other
    expect(noChip('Users', 'Cleo Group')).toBeNull();
    expect(noChip('No access', 'Cleo Group')).toBeNull();
    expect(screen.getByText(/Unsaved changes: nothing has been sent to pc1 yet\./)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    // leaving the page and coming back (or reloading) keeps the draft and the chosen tab
    unmount();
    render(<ResourcesTab />);
    await screen.findByRole('region', { name: 'pc1' });
    await within(group('Administrators')).findByText(/Ben Own/);
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    expect(chip('Users', 'Blue lab')).toBeTruthy();
    expect(chip('Users', 'member')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access',
        { admins: [{ type: 'user', id: 2 }, { type: 'user', id: 3 }], users: [{ type: 'group', id: 9 }, { type: 'role', id: 5 }] }, REAL));
    await waitFor(() => expect(screen.queryByText(/Unsaved changes/)).toBeNull());
    expect(await screen.findByText('Saved and applied.')).toBeTruthy();
});

test('a click in a box, or a drag to "No access", takes out; a disabled person already in a box is still shown', async () => {
    linux.windows = { roles: [], computers: [computer({ boxes: {
        admins: [{ type: 'user', id: 8, label: 'Old Gone (old)' }],
        users: [{ type: 'user', id: 2, label: 'Ben Own (ben)' }, { type: 'group', id: 9, label: 'Blue lab' }]
    } })] };
    render(<ResourcesTab />);
    await open();
    await within(group('No access')).findByText(/Cleo Group/);
    expect(chip('Administrators', 'Old Gone')).toBeTruthy();
    fireEvent.click(chip('Users', 'Ben Own'));
    expect(chip('No access', 'Ben Own')).toBeTruthy();
    drag('Users', 'Blue lab', 'No access');
    expect(within(group('Users')).getByText('None')).toBeTruthy();
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access', { admins: [{ type: 'user', id: 8 }], users: [] }, REAL));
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
    expect(within(rowOf('Ben Own')).getByText('Taken out of a box')).toBeTruthy();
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
    const inBox = (name, box, text) => within(pc(name).getByRole('group', { name: box })).getByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes(text));
    await pc('pc1').findByText(/Cleo Group/);
    fireEvent.click(inBox('pc2', 'No access', 'Ben Own'));               // a draft of the other computer
    fireEvent.click(inBox('pc1', 'No access', 'Cleo Group'));
    fireEvent.click(pc('pc1').getByRole('button', { name: 'Save and apply' }));

    expect(pc('pc1').getByRole('button', { name: 'Saving and applying…' }).disabled).toBe(true);
    expect(pc('pc1').getByText(/pc1 is being saved/)).toBeTruthy();
    expect(pc('pc1').queryByText(/Unsaved changes/)).toBeNull();
    expect(pc('pc2').getByRole('button', { name: 'Save and apply' }).disabled).toBe(false);

    fireEvent.click(pc('pc2').getByRole('button', { name: 'Save and apply' }));       // while pc1 is still running
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/6/access', { admins: [], users: [{ type: 'user', id: 2 }] }, REAL));
    fireEvent.click(inBox('pc1', 'No access', 'Blue lab'));              // pc1 changed again before its answer
    answer({ data: { success: true, message: 'Saved, but not everyone is done. Waiting: cleo (off).' } });
    expect(await pc('pc1').findByText('Saved, but not everyone is done. Waiting: cleo (off).')).toBeTruthy();
    expect(pc('pc1').getByText(/Unsaved changes/)).toBeTruthy();
    expect(inBox('pc1', 'Users', 'Blue lab')).toBeTruthy();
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

const setup = (more = {}) => ({
    state: 'partly', text: 'The service is not running.', checkedAt: '2026-12-16T10:00:00', running: null, last: null,
    parts: [{ name: 'Sign-in service running', ok: false, note: 'Stopped' }, { name: 'Reaches the server', ok: null, note: null }], ...more
});

test('a computer says what it has, and setting it up starts at once and holds only that computer', async () => {
    linux.windows.computers = [computer({ setup: setup() }), computer({ id: '6', name: 'pc2', setup: setup({ state: 'none', text: null }) })];
    api.post.mockImplementation(() => {
        linux = { ...linux, windows: { ...linux.windows, computers: [computer({ setup: setup({ running: { action: 'setup', text: 'Installing.', startedAt: null } }) }), linux.windows.computers[1]] } };   // a new reading
        return Promise.resolve({ data: { started: true, message: null } });
    });
    localStorage.clear();
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Windows computers' }));
    const pc1 = await screen.findByRole('group', { name: 'Setup of pc1' });
    expect(within(pc1).getByText('Partly set up')).toBeTruthy();
    expect(within(pc1).getByText(/Read from the computer on 16\/12\/2026 10:00/)).toBeTruthy();
    expect(within(pc1).getByText('Not read')).toBeTruthy();
    expect(within(pc1).getByRole('button', { name: 'Sort by In place, ascending' })).toBeTruthy();
    fireEvent.click(within(pc1).getByRole('button', { name: 'Set up pc1' }));
    await waitFor(() => expect(within(pc1).getByRole('status').textContent).toContain('Installing.'));
    expect(api.post).toHaveBeenCalledWith('/resources/linux/windows/5/setup', {}, REAL);
    expect(window.confirm).not.toHaveBeenCalled();
    const section = screen.getByRole('region', { name: 'pc1' });
    ['Set up pc1', 'Undo the setup of pc1', 'Save and apply'].forEach((name) => expect(within(section).getByRole('button', { name }).disabled).toBe(true));
    expect(screen.getByRole('button', { name: 'Set up pc2' }).disabled).toBe(false);
});

test('undoing asks first; a refusal and a failed run are shown step by step', async () => {
    linux.windows.computers = [computer({ setup: setup({ state: 'ready', text: null, last: {
        action: 'setup', ok: false, text: 'The service did not start.', finishedAt: '2026-12-16T10:05:00', steps: [{ name: 'Start the service', ok: false, note: 'Access denied' }] } }) })];
    api.post.mockImplementation(() => Promise.resolve({ data: { started: false, message: 'Not started: The computer is shut down.' } }));
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Windows computers' }));
    const pc1 = await screen.findByRole('group', { name: 'Setup of pc1' });
    expect(within(pc1).getByRole('alert').textContent).toContain('Set up failed on 16/12/2026 10:05: The service did not start.');
    expect(within(pc1).getByText('Access denied')).toBeTruthy();
    window.confirm.mockReturnValueOnce(false);
    fireEvent.click(within(pc1).getByRole('button', { name: 'Undo the setup of pc1' }));
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(within(pc1).getByRole('button', { name: 'Undo the setup of pc1' }));
    expect(window.confirm.mock.calls[1][0]).toMatch(/sign-in tile and the sign-in service off that computer, which other people may be using/);
    await waitFor(() => expect(within(pc1).getByText('Not started: The computer is shut down.')).toBeTruthy());
    expect(api.post).toHaveBeenCalledWith('/resources/linux/windows/5/undo', {}, REAL);
});
