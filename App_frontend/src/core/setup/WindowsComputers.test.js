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
const directory = { users: [{ id: 3, label: 'Cleo Group (cleo)' }, { id: 2, label: 'Ben Own (ben)' }], groups: [{ id: 9, label: 'Blue lab' }] };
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
    accounts: [], windows: { computers: [computer()] }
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
        if (url === '/directory') return Promise.resolve({ data: { success: true, ...directory } });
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
const add = async (box, label) => {
    await within(group(box)).findByText(label);
    const row = within(group(box)).getAllByRole('listitem').find((li) => within(li).queryByText(label) && within(li).queryByRole('button', { name: 'Add' }));
    fireEvent.click(within(row).getByRole('button', { name: 'Add' }));
};

test('the tab is always there: before the first read, with no computer listed, and with no machine module', async () => {
    linux.windows = { computers: [] };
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
    linux.windows = { computers: [computer({ state: 'unmanaged', reason: 'Fleet does not manage it yet.' }),
        computer({ id: '6', name: 'pc2', state: 'ready', reason: 'The computer has not been read yet.' })] };
    render(<ResourcesTab />);
    await open();
    expect(screen.getByText('State: unmanaged. Fleet does not manage it yet.')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'pc2' })).getByText('The computer has not been read yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Check/ })).toBeNull();
});

test('starts with two empty boxes', async () => {
    render(<ResourcesTab />);
    await open();
    expect(within(group('Administrators')).getByText('Nobody yet.')).toBeTruthy();
    expect(within(group('Users')).getByText('Nobody yet.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save and apply' })).toBeTruthy();
    expect(screen.queryByText(/Unsaved changes/)).toBeNull();
    // the sign-in column and the yes box are gone: one place only
    expect(screen.queryByText('Windows PCs: changes waiting for your yes')).toBeNull();
});

test('what is picked is only a draft, marked as unsaved and kept; "Save and apply" saves and applies it', async () => {
    const { unmount } = render(<ResourcesTab />);
    await open();
    await add('Users', 'Cleo Group (cleo)');
    await add('Users', 'Blue lab');
    await add('Administrators', 'Cleo Group (cleo)');      // in both boxes: an administrator
    expect(await screen.findByText(/Unsaved changes: nothing has been sent to pc1 yet\./)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
    expect(within(group('Users')).getAllByText('Cleo Group (cleo)').length).toBeGreaterThan(0);

    // leaving the page and coming back (or reloading) keeps the draft and the chosen tab
    unmount();
    render(<ResourcesTab />);
    await screen.findByRole('region', { name: 'pc1' });
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    expect((await within(group('Users')).findAllByText('Blue lab')).length).toBeGreaterThan(0);
    expect((await within(group('Administrators')).findAllByText('Cleo Group (cleo)')).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access',
        { admins: [{ type: 'user', id: 3 }], users: [{ type: 'user', id: 3 }, { type: 'group', id: 9 }] }, REAL));
    await waitFor(() => expect(screen.queryByText(/Unsaved changes/)).toBeNull());
    expect(await screen.findByText('Saved and applied.')).toBeTruthy();
});

test('taking someone out of a box is a draft too, and nothing is lost when the saved boxes are read again', async () => {
    linux.windows = { computers: [computer({ boxes: { admins: [], users: [{ type: 'user', id: 2, label: 'Ben Own (ben)' }] } })] };
    render(<ResourcesTab />);
    await open();
    fireEvent.click(within(group('Users')).getByRole('button', { name: 'Remove' }));
    expect(screen.getByText(/Unsaved changes/)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save and apply' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/5/access', { admins: [], users: [] }, REAL));
});

test('says for each person how it went: done, failed with the reason, waiting because the computer is off, blocked', async () => {
    linux.windows = { computers: [computer({
        people: [
            { login: 'ben', name: 'Ben Own', userId: 2, level: 'user', via: 'user', state: 'done', reason: null },
            { login: 'cleo', name: 'Cleo Group', userId: 3, level: 'admin', via: 'group', state: 'failed', reason: 'pc1: directory down' },
            { login: 'dan', name: 'Dan Record', userId: 4, level: 'user', via: 'user', state: 'waiting', reason: 'The computer is off.' },
            { login: 'eve', name: 'Eve Other', userId: 5, level: 'user', via: 'user', state: 'blocked', reason: 'Their University number is needed first.', needsNumber: true }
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
    // the University number is typed once, here
    expect(screen.getByRole('button', { name: 'Save the number' }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('University number of Eve Other'), { target: { value: '41555' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the number' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/windows/number', { userId: 5, uid: 41555 }, REAL));
});

test('lists who no longer has access with the date, why and the state, and deletes one only after the question', async () => {
    linux.windows = { computers: [computer({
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

test('the chosen tab is remembered', async () => {
    const { unmount } = render(<ResourcesTab />);
    await open();
    unmount();
    render(<ResourcesTab />);
    expect(await screen.findByRole('region', { name: 'pc1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Windows computers' }).getAttribute('aria-pressed')).toBe('true');
    unmount();
});
