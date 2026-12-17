/* eslint-disable testing-library/no-node-access */
// The boxes of names (coreApi.ui.PeopleBoxes): one box or two, saved at once or with Save, core's list of people.
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PeopleBoxes from './PeopleBoxes';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn() } }));

const ann = { type: 'user', id: 1, label: 'Ann Person (ann)' };
const box = (name) => screen.getByRole('group', { name });
const chip = (name, text) => within(box(name)).getByText((_, el) => el.getAttribute('draggable') === 'true' && el.textContent.includes(text));
const has = (name, text) => box(name).textContent.includes(text);
const drop = (name, type, from, id) => fireEvent.drop(box(name), { dataTransfer: { getData: () => `${type}:${from}:${id}` } });
const IN = [{ key: 'in', title: 'In' }];
const TWO = [{ key: 'small', title: 'First', max: 1 }, { key: 'big', title: 'Others', main: true }];
const choices = [{ type: 'user', id: 1, name: 'Ann Person (ann)' }, { type: 'user', id: 2, name: 'Ben Person (ben)' }];

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    api.get.mockImplementation((url) => Promise.resolve({ data: url === '/directory'
        ? { users: [{ id: 1, label: 'Ann Person (ann)', account_type: 'standard' }, { id: 5, label: 'Pat Person (pat)', account_type: 'no_login' }], groups: [{ id: 3, label: 'A group' }] }
        : { state: {} } }));
});

function Host({ spy = () => {}, start = { in: [] }, ...props }) {
    const [value, setValue] = useState(start);
    return <PeopleBoxes boxes={IN} outTitle="Out" {...props} value={value} onChange={(next, what) => { spy(next, what); setValue(next); }} />;
}

test('core\'s list of people is offered, complete: no limit is asked for, no-login contacts are marked', async () => {
    render(<Host includeNoLogin mayOffer={(c) => c.id !== 1} />);
    await waitFor(() => expect(has('Out', 'Pat Person (pat) - no login')).toBe(true));
    expect(has('Out', 'Ann Person')).toBe(false);
    expect(has('Out', 'A group')).toBe(false);
    expect(api.get).toHaveBeenCalledWith('/directory', { params: { type: 'users', includeNoLogin: 1 } });
});

test('a name that is no longer offered stays in its box and can be taken out', () => {
    const spy = jest.fn();
    render(<Host spy={spy} choices={[]} start={{ in: [{ ...ann, label: 'Ann Person (ann) - disabled' }] }} />);
    fireEvent.click(chip('In', 'Ann Person (ann) - disabled'));
    expect(spy).toHaveBeenCalledWith({ in: [] }, { item: { type: 'user', id: 1 }, from: 'in', to: null });
});

test('a fixed name cannot be moved', () => {
    const spy = jest.fn();
    render(<Host spy={spy} choices={choices} start={{ in: [{ ...ann, fixed: true }] }} />);
    expect(has('In', 'Ann Person (ann)')).toBe(true);
    drop('Out', 'user', 'in', 1);
    expect(spy).not.toHaveBeenCalled();
});

test('two boxes: a click adds to the main box, a full small box gives its name back, both boxes may hold a name', () => {
    render(<Host boxes={TWO} choices={choices} start={{ small: [], big: [] }} />);
    fireEvent.click(chip('Out', 'Ann Person'));
    expect(has('Others', 'Ann Person')).toBe(true);
    drop('First', 'user', 'big', 1);
    expect(has('First', 'Ann Person')).toBe(true);
    expect(has('Others', 'Ann Person')).toBe(false);
    fireEvent.click(chip('Out', 'Ben Person'));
    drop('First', 'user', 'big', 2);
    expect(has('First', 'Ben Person')).toBe(true);
    expect(has('Others', 'Ann Person')).toBe(true);
});

test('taking a name out of one box leaves it in the other', () => {
    render(<Host boxes={[{ key: 'a', title: 'First' }, { key: 'b', title: 'Others', main: true }]} choices={choices} start={{ a: [ann], b: [ann] }} />);
    fireEvent.click(chip('Others', 'Ann Person'));
    expect(has('First', 'Ann Person')).toBe(true);
    expect(has('Others', 'Ann Person')).toBe(false);
});

test('with Save, a change is a draft kept per user and said to be unsaved until saved', async () => {
    const onSave = jest.fn().mockRejectedValueOnce({ response: { data: { error: 'No.' } } }).mockResolvedValue({});
    const shown = () => <PeopleBoxes boxes={IN} outTitle="Out" choices={choices} saved={{ in: [] }} onSave={onSave} rememberAs="core.test.boxes" />;
    const view = render(shown());
    fireEvent.click(chip('Out', 'Ann Person'));
    view.unmount();
    render(shown());
    expect(has('In', 'Ann Person')).toBe(true);
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No.');
    expect(has('In', 'Ann Person')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(onSave).toHaveBeenLastCalledWith({ in: [ann] });
});

test('only to look: no "out" box and nobody is asked for', () => {
    render(<Host readOnly start={{ in: [ann] }} />);
    expect(screen.queryByRole('group', { name: 'Out' })).toBeNull();
    expect(has('In', 'Ann Person (ann)')).toBe(true);
    expect(api.get).not.toHaveBeenCalledWith('/directory', expect.anything());
});

test('a box can take only some names: the others go to the main box and cannot be dragged in', () => {
    const boxes = [{ key: 'pi', title: 'PIs', accepts: (c) => c.id === 1 }, { key: 'users', title: 'Users', main: true }];
    render(<Host boxes={boxes} choices={choices} start={{ pi: [], users: [] }} />);
    fireEvent.click(chip('Out', 'Ben Person'));
    drop('PIs', 'user', 'users', 2);
    expect(has('PIs', 'Ben Person')).toBe(false);
    expect(has('Users', 'Ben Person')).toBe(true);
    drop('PIs', 'user', 'available', 1);
    expect(has('PIs', 'Ann Person')).toBe(true);
});

test('an entry of the page\'s own type, such as "Everyone", is offered and moved like the others', () => {
    const spy = jest.fn();
    render(<Host spy={spy} choices={[{ type: 'everyone', id: 0, name: 'Everyone' }]} />);
    fireEvent.click(chip('Out', 'Everyone'));
    expect(spy).toHaveBeenCalledWith({ in: [{ type: 'everyone', id: 0, label: 'Everyone' }] }, { item: { type: 'everyone', id: 0 }, from: null, to: 'in' });
    expect(has('In', 'Everyone')).toBe(true);
});
