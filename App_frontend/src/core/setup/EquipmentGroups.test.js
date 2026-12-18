/* eslint-disable testing-library/no-node-access, testing-library/no-unnecessary-act */
// Users & Groups -> Equipment groups: make a group, put people in and take them out at once, say how each stands on the
// computers the group is on, and keep what was open and typed.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import EquipmentGroups from './EquipmentGroups';
import api from '../api/client';
import { __resetPageStateForTests, setPageState } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const person = (id, username, first, status = 'active') => ({ id, username, first_name: first, last_name: 'Person', status, account_type: 'standard' });
// core's /directory, as the sharing list reads it
const directory = [
    { id: 3, label: 'Ann Person (ann)', account_type: 'standard' }, { id: 2, label: 'Ben Person (ben)', account_type: 'standard' },
    { id: 5, label: 'Pat Person (pat)', account_type: 'no_login' }
];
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
        if (url === '/directory') return Promise.resolve({ data: { users: directory, groups: [{ id: 1, label: 'A research group' }] } });
        return Promise.resolve({ data: { computers } });
    });
    for (const call of ['put', 'patch', 'delete']) api[call].mockResolvedValue({ data: { success: true } });
    api.post.mockResolvedValue({ data: { success: true, id: 3 } });
});

const open = async (name = 'Robot users') => {
    fireEvent.click(await screen.findByRole('button', { name }));
    return screen.findByRole('dialog', { name });
};

test('lists each group with its equipment, the booking switch and how many count', async () => {
    render(<EquipmentGroups mayChange />);
    expect(await screen.findByRole('row', { name: /Robot users\s+Robot\s+Booking needed\s+1\b/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /Bench\s+None\s+No booking needed\s+0\b/ })).toBeTruthy();
});

test('a new group is made with a name, equipment and booking; the form closes and nothing is opened', async () => {
    render(<EquipmentGroups mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add an equipment group' }));
    const form = screen.getByRole('dialog', { name: 'New equipment group' });
    expect(within(form).getByRole('button', { name: 'Create' }).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Readers' } });
    await within(form).findByRole('option', { name: 'Reader - retired' });
    fireEvent.change(within(form).getByLabelText('Equipment'), { target: { value: '9' } });
    fireEvent.click(within(form).getByLabelText('Booking needed'));
    fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/equipment-groups', { name: 'Readers', equipmentId: 9, bookingNeeded: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New equipment group' })).toBeNull());
    expect(screen.queryByRole('dialog')).toBeNull();
});

test('two groups made one after the other are both there, each with its own name and equipment', async () => {
    api.post.mockImplementation((url, body) => {
        const id = groups.length + 1;
        const item = equipment.equipment.find((e) => e.id === body.equipmentId);
        groups = [...groups, { id, name: body.name, equipmentId: body.equipmentId, equipmentName: item?.name || null, bookingNeeded: body.bookingNeeded, archived: false, key: `lab:${body.equipmentId}`, members: [] }];
        return Promise.resolve({ data: { success: true, id } });
    });
    render(<EquipmentGroups mayChange />);
    await open();                                                   // a group that was open is closed by "Add"
    const make = async (name, equipmentId) => {
        fireEvent.click(screen.getByRole('button', { name: 'Add an equipment group' }));
        expect(screen.queryByRole('dialog', { name: 'Robot users' })).toBeNull();
        const form = screen.getByRole('dialog', { name: 'New equipment group' });
        expect(within(form).getByLabelText('Name').value).toBe('');
        expect(within(form).getByLabelText('Equipment').value).toBe('');
        fireEvent.change(within(form).getByLabelText('Name'), { target: { value: name } });
        await within(form).findByRole('option', { name: 'Robot (R-1)' });
        fireEvent.change(within(form).getByLabelText('Equipment'), { target: { value: equipmentId } });
        fireEvent.click(within(form).getByRole('button', { name: 'Create' }));
        await screen.findByRole('row', { name: new RegExp(`^${name}`) });
    };
    await make('Readers', '9');
    await make('Pipettes', '7');
    expect(screen.getByRole('row', { name: /^Readers\s+Reader/ })).toBeTruthy();
    expect(screen.getByRole('row', { name: /^Pipettes\s+Robot/ })).toBeTruthy();
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.put).not.toHaveBeenCalled();
});

test('"Edit" is on the group\'s own row and opens a dialog; Cancel drops what was typed; Save closes it', async () => {
    setPageState('core.equipmentGroups.draft:1', { name: 'Typed before', equipmentId: '9', bookingNeeded: false });
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(within(section).queryByLabelText('Name')).toBeNull();
    expect(within(section).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(section.textContent).toContain('Equipment: Robot');
    expect(section.textContent).toContain('Booking: Booking needed');
    fireEvent.click(within(section).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    // the same from the row, with no card open
    fireEvent.click(screen.getByRole('button', { name: 'Edit Robot users' }));
    let form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Robot users' }));
    form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    expect(within(form).getByLabelText('Name').value).toBe('Robot users');
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Robot team' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/equipment-groups/1', { name: 'Robot team', equipmentId: 7, bookingNeeded: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('Escape and the x close the edit dialog without saving', async () => {
    render(<EquipmentGroups mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Robot users' }));
    let form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Other' } });
    fireEvent.keyDown(form, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Robot users' }));
    form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    expect(within(form).getByLabelText('Name').value).toBe('Robot users');
    fireEvent.click(within(form).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.put).not.toHaveBeenCalled();
});

test('the search box above the list filters as you type, and its text is kept', async () => {
    const view = render(<EquipmentGroups mayChange />);
    const box = await screen.findByRole('searchbox', { name: 'Search equipment groups' });
    fireEvent.change(box, { target: { value: 'bench' } });
    expect(screen.queryByRole('button', { name: 'Robot users' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Bench' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'ann' } });                 // a person in the group
    expect(screen.getByRole('button', { name: 'Robot users' })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No equipment group matches.')).toBeTruthy();
    view.unmount();
    render(<EquipmentGroups mayChange />);
    expect((await screen.findByRole('searchbox', { name: 'Search equipment groups' })).value).toBe('zzz');
});

// the two boxes of names
const inGroup = (section) => within(section).getByRole('group', { name: 'In this group' });
const notIn = (section) => within(section).getByRole('group', { name: 'Not in this group' });
const chip = (box, name) => within(box).getByText((_, el) => el.tagName === 'SPAN' && el.getAttribute('draggable') === 'true' && el.textContent.includes(name));
const has = (box, name) => box.textContent.includes(name);

test('people are added and removed in the two boxes of names, at once and with no question asked', async () => {
    window.confirm = jest.fn();
    render(<EquipmentGroups mayChange />);
    const section = await open();
    await within(section).findByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Pat Person (pat) - no login'));
    expect(api.get).toHaveBeenCalledWith('/directory', { params: { type: 'users', includeNoLogin: 1 } });
    expect(has(section, 'A research group')).toBe(false);                               // people only
    expect(has(inGroup(section), 'Ann Person (ann)')).toBe(true);
    expect(has(inGroup(section), 'Old Person (old) - inactive, does not count')).toBe(true);
    expect(has(notIn(section), 'Ann Person')).toBe(false);
    fireEvent.click(chip(notIn(section), 'Ben Person'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/equipment-groups/1/members/2', {}));
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/equipment-groups').length).toBeGreaterThan(1));
    await act(async () => {});                                                          // the boxes are free again
    fireEvent.click(chip(inGroup(section), 'Ann Person'));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/equipment-groups/1/members/3'));
    expect(window.confirm).not.toHaveBeenCalled();
});

test('a name is dragged from one box to the other', async () => {
    render(<EquipmentGroups mayChange />);
    const section = await open();
    await within(section).findByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Ben Person'));
    fireEvent.drop(inGroup(section), { dataTransfer: { getData: () => 'user:available:2' } });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/equipment-groups/1/members/2', {}));
});

test('a person added is listed at once, and a refusal is shown', async () => {
    render(<EquipmentGroups mayChange />);
    const section = await open();
    await within(section).findByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Ben Person'));
    api.put.mockImplementationOnce(() => {
        groups = [{ ...robot(), members: [...robot().members, person(2, 'ben', 'Ben')] }, groups[1]];
        return Promise.resolve({ data: {} });
    });
    fireEvent.click(chip(notIn(section), 'Ben Person'));
    await waitFor(() => expect(has(inGroup(section), 'Ben Person (ben)')).toBe(true));
    expect(has(notIn(section), 'Ben Person')).toBe(false);
    api.delete.mockRejectedValue({ response: { data: { message: 'You may not change this group.' } } });
    await act(async () => {});
    fireEvent.click(chip(inGroup(section), 'Ben Person'));
    expect((await within(section).findByRole('alert')).textContent).toBe('You may not change this group.');
    expect(has(inGroup(section), 'Ben Person (ben)')).toBe(true);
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
    fireEvent.click(within(section).getByRole('button', { name: 'Edit' }));
    let form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Robot people' } });
    view.unmount();
    render(<EquipmentGroups mayChange />);
    section = await screen.findByRole('dialog', { name: 'Robot users' });
    form = await screen.findByRole('dialog', { name: 'Edit Robot users' });
    expect(within(form).getByLabelText('Name').value).toBe('Robot people');
    api.put.mockRejectedValueOnce({ response: { data: { message: 'An equipment group with that name already exists.' } } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'An equipment group with that name already exists.');
    expect(within(form).getByLabelText('Name').value).toBe('Robot people');
});

test('without Lab the group works by its name, and keeps what it had', async () => {
    equipment = { available: false, reason: 'Lab is not installed.', equipment: [] };
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(section.textContent).toContain('Equipment: Robot');
    fireEvent.click(within(section).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('dialog', { name: 'Edit Robot users' });
    expect(await within(form).findByText('Lab is not installed. The group works by its name.')).toBeTruthy();
    expect(within(form).getByLabelText('Equipment').value).toBe('7');
});

test('somebody who may only look gets no way to change', async () => {
    render(<EquipmentGroups mayChange={false} />);
    const section = await open();
    expect(screen.queryByRole('button', { name: 'Add an equipment group' })).toBeNull();
    expect(within(section).queryByRole('group', { name: 'Not in this group' })).toBeNull();
    expect(has(inGroup(section), 'Ann Person (ann)')).toBe(true);
    fireEvent.click(within(inGroup(section)).getByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Ann Person (ann)') && !el.querySelector('span')));
    expect(api.delete).not.toHaveBeenCalled();
    expect(within(section).queryByRole('button', { name: /Add|Remove|Edit|Save|Archive/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
    expect(api.get).not.toHaveBeenCalledWith('/directory', expect.anything());
});

test('a group that gives administrator rights on a computer says why its buttons are off', async () => {
    groups = [{ ...robot(), lockedReason: 'This group is in the "Administrators" box of pc1: only an administrator or developer can change it.' }];
    render(<EquipmentGroups mayChange />);
    const section = await open();
    expect(within(section).getByRole('note').textContent).toContain('"Administrators" box of pc1');
    for (const name of ['Edit', 'Archive']) expect(within(section).getByRole('button', { name }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Edit Robot users' }).disabled).toBe(true);
    expect(within(section).queryByRole('group', { name: 'Not in this group' })).toBeNull();   // nobody can be moved
    expect(has(inGroup(section), 'Ann Person (ann)')).toBe(true);
    expect(within(section).queryByLabelText('Name')).toBeNull();
});
