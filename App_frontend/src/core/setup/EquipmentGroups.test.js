// Users & Groups -> Equipment groups: make a group, put people in and take them out at once, say how each stands on the
// computers the group is on, and keep what was open and typed.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import EquipmentGroups from './EquipmentGroups';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const person = (id, username, first, status = 'active') => ({ id, username, first_name: first, last_name: 'Person', status, account_type: 'standard' });
const users = [person(2, 'ben', 'Ben'), person(3, 'ann', 'Ann'), person(4, 'old', 'Old', 'inactive')];
const robot = () => ({
    id: 1, name: 'Robot users', equipmentId: 7, equipmentName: 'Robot', bookingNeeded: true, archived: false, key: 'lab:7',
    members: [person(3, 'ann', 'Ann'), person(4, 'old', 'Old', 'inactive')]
});
let groups, equipment, computers;

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    groups = [robot(), { id: 2, name: 'Bench', equipmentId: null, equipmentName: null, bookingNeeded: false, archived: false, key: 'group:2', members: [] }];
    equipment = { available: true, equipment: [{ id: 7, name: 'Robot', serialNumber: 'R-1', status: 'available' }, { id: 9, name: 'Reader', serialNumber: null, status: 'retired' }] };
    computers = [];
    api.get.mockImplementation((url) => {
        if (url === '/equipment-groups') return Promise.resolve({ data: { groups } });
        if (url === '/equipment-groups/equipment') return Promise.resolve({ data: equipment });
        if (url === '/users') return Promise.resolve({ data: users });
        return Promise.resolve({ data: { computers } });
    });
    for (const call of ['put', 'patch', 'delete']) api[call].mockResolvedValue({ data: { success: true } });
    api.post.mockResolvedValue({ data: { success: true, id: 3 } });
});

const open = async (name = 'Robot users') => {
    fireEvent.click(await screen.findByRole('button', { name }));
    return screen.findByRole('region', { name });
};

test('lists each group with its equipment, the booking switch and how many count', async () => {
    render(<EquipmentGroups mayChange />);
    expect(await screen.findByRole('row', { name: /Robot users\s+Robot\s+Booking needed\s+1$/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /Bench\s+None\s+No booking needed\s+0$/ })).toBeTruthy();
});

test('a new group is made with a name, equipment and booking, and then opened', async () => {
    render(<EquipmentGroups mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an equipment group' }));
    const form = screen.getByRole('region', { name: 'New equipment group' });
    expect(within(form).getByRole('button', { name: 'Create' }).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Readers' } });
    await within(form).findByRole('option', { name: 'Reader - retired' });
    fireEvent.change(within(form).getByLabelText('Equipment'), { target: { value: '9' } });
    fireEvent.click(within(form).getByLabelText('Booking needed'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/equipment-groups', { name: 'Readers', equipmentId: 9, bookingNeeded: true }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New equipment group' })).toBeNull());
});

test('people are put in and taken out at once, with no question asked', async () => {
    window.confirm = jest.fn();
    render(<EquipmentGroups mayChange />);
    const section = await open();
    const add = await within(section).findByLabelText('Add a person');
    await within(add).findByRole('option', { name: /Ben/ });
    expect(within(add).queryByRole('option', { name: /Ann/ })).toBeNull();      // already in
    expect(within(add).queryByRole('option', { name: /Old/ })).toBeNull();      // not active
    fireEvent.change(add, { target: { value: '2' } });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/equipment-groups/1/members/2', {}));
    fireEvent.click(within(section).getByRole('button', { name: 'Take Ann Person out' }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/equipment-groups/1/members/3'));
    expect(within(section).getByText('does not count')).toBeTruthy();
    expect(window.confirm).not.toHaveBeenCalled();
});

test('says how each member stands on the computers of the group, with the reason', async () => {
    computers = [{ id: '5', name: 'pc1', level: 'user', people: [{ login: 'ann', name: 'Ann Person', state: 'blocked', reason: 'Has no campus login.' }] }];
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(await within(section).findByText('pc1')).toBeTruthy();
    expect(section.textContent).toContain('Ann Person (ann): Blocked - Has no campus login.');
});

test('the open group and unsaved changes are still there after leaving; a refusal is shown', async () => {
    const view = render(<EquipmentGroups mayChange />);
    let section = await open();
    fireEvent.change(within(section).getByLabelText('Name'), { target: { value: 'Robot people' } });
    view.unmount();
    render(<EquipmentGroups mayChange />);
    section = await screen.findByRole('region', { name: 'Robot users' });
    expect(within(section).getByLabelText('Name').value).toBe('Robot people');
    api.put.mockRejectedValueOnce({ response: { data: { message: 'An equipment group with that name already exists.' } } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'An equipment group with that name already exists.');
    expect(within(section).getByLabelText('Name').value).toBe('Robot people');
});

test('without Lab the group works by its name, and keeps what it had', async () => {
    equipment = { available: false, reason: 'Lab is not installed.', equipment: [] };
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(await within(section).findByText('Lab is not installed. The group works by its name.')).toBeTruthy();
    expect(within(section).getByLabelText('Equipment').value).toBe('7');
});

test('somebody who may only look gets no way to change', async () => {
    render(<EquipmentGroups mayChange={false} />);
    const section = await open();
    expect(screen.queryByRole('button', { name: 'Add an equipment group' })).toBeNull();
    expect(within(section).queryByLabelText('Add a person')).toBeNull();
    expect(within(section).queryByRole('button', { name: /Take|Save|Archive/ })).toBeNull();
});

test('a group that gives administrator rights on a computer says why its buttons are off', async () => {
    groups = [{ ...robot(), lockedReason: 'This group is in the "Administrators" box of pc1: only an administrator or developer can change it.' }];
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(within(section).getByRole('note').textContent).toContain('"Administrators" box of pc1');
    for (const name of ['Save', 'Archive', 'Take Ann Person out']) expect(within(section).getByRole('button', { name }).disabled).toBe(true);
    expect(within(section).getByLabelText('Add a person').disabled).toBe(true);
    expect(within(section).getByLabelText('Name').disabled).toBe(true);
});
