/* eslint-disable testing-library/no-node-access */
// Users & Groups -> Rooms and the room picker: add and rename in a dialog, search, and what is typed is kept.
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import RoomsTab from './RoomsTab';
import RoomPicker from '../components/RoomPicker';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

let rooms;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 } }));
    __resetPageStateForTests();
    rooms = [{ id: 1, name: 'Cold room' }, { id: 2, name: 'Lab 10' }, { id: 3, name: 'Lab 2' }];
    api.get.mockImplementation(() => Promise.resolve({ data: { rooms } }));
    api.post.mockResolvedValue({ data: { success: true } });
    api.put.mockResolvedValue({ data: { success: true } });
});

const names = () => Array.from(document.querySelectorAll('tbody tr td:first-child')).map((td) => td.textContent);

test('lists the rooms in natural order and searches them', async () => {
    render(<RoomsTab mayChange />);
    await screen.findByText('Cold room');
    expect(names()).toEqual(['Cold room', 'Lab 10', 'Lab 2']);        // the order the server gave; sort buttons change it
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search rooms' }), { target: { value: 'lab' } });
    expect(names()).toEqual(['Lab 10', 'Lab 2']);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search rooms' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No room matches.')).toBeTruthy();
});

test('"Add a room" opens a dialog; Cancel drops the name; Create saves and closes', async () => {
    render(<RoomsTab mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a room' }));
    let dialog = screen.getByRole('dialog', { name: 'New room' });
    expect(within(dialog).getByRole('button', { name: 'Create' }).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Dark room' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a room' }));
    dialog = screen.getByRole('dialog', { name: 'New room' });
    expect(within(dialog).getByLabelText('Name').value).toBe('');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Dark room' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/rooms', { name: 'Dark room' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('"Edit" on the room\'s own row renames it; a refusal stays in the dialog; Escape closes without saving', async () => {
    render(<RoomsTab mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Lab 2' }));
    let dialog = screen.getByRole('dialog', { name: 'Edit Lab 2' });
    expect(within(dialog).getByLabelText('Name').value).toBe('Lab 2');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Lab 1' } });
    api.put.mockRejectedValueOnce({ response: { data: { message: 'A room with that name already exists.' } } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('A room with that name already exists.');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Lab 2' }));
    dialog = screen.getByRole('dialog', { name: 'Edit Lab 2' });
    expect(within(dialog).getByLabelText('Name').value).toBe('Lab 2');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Lab 3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith('/rooms/3', { name: 'Lab 3' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('somebody who may only look gets no way to change; a half-typed name is still there after a reload', async () => {
    const view = render(<RoomsTab mayChange={false} />);
    await screen.findByText('Cold room');
    expect(screen.queryByRole('button', { name: 'Add a room' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit/ })).toBeNull();
    view.unmount();
    const again = render(<RoomsTab mayChange />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a room' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Half' } });
    again.unmount();
    __resetPageStateForTests();
    render(<RoomsTab mayChange />);
    expect((await screen.findByLabelText('Name')).value).toBe('Half');
});

test('the room picker gives { id, name } or null, and shows a room it no longer lists', async () => {
    const seen = [];
    function Host({ value = 2 }) {
        const [v, setV] = useState(value);
        return <RoomPicker value={v} current="Old store" onChange={(room) => { seen.push(room); setV(room ? room.id : null); }} />;
    }
    const view = render(<Host />);
    await screen.findByRole('option', { name: 'Lab 2' });
    expect(screen.getByLabelText('Room').value).toBe('2');
    fireEvent.change(screen.getByLabelText('Room'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Room'), { target: { value: '' } });
    expect(seen).toEqual([{ id: 1, name: 'Cold room' }, null]);
    view.unmount();
    render(<Host value={99} />);
    expect(await screen.findByRole('option', { name: 'Old store' })).toBeTruthy();
});
