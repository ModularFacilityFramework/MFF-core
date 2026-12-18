/* eslint-disable testing-library/no-node-access */
// The boxes for choosing who administers one piece of equipment (coreApi.ui.EquipmentAdminBoxes): people and groups.
import React, { useState } from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import EquipmentAdminBoxes from './EquipmentAdminBoxes';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));

beforeEach(() => {
    jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests();
    api.get.mockResolvedValue({ data: {
        users: [{ id: 1, label: 'Ann Lee (ann)', username: 'ann' }, { id: 2, label: 'Bob Kim (bob)', username: 'bob' }],
        groups: [{ id: 5, label: 'Crystallography' }]
    } });
});

const chip = (box, name) => within(box).getByText((_, el) => el.tagName === 'SPAN' && el.getAttribute('draggable') === 'true' && el.textContent.includes(name));

test('people and groups in two boxes; a click moves one across and onChange gets the ids of each kind', async () => {
    const seen = [];
    function Host() {
        const [v, setV] = useState({ userIds: [1], groupIds: [] });
        return <EquipmentAdminBoxes value={v} onChange={(n) => { seen.push(n); setV(n); }} />;
    }
    render(<Host />);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Administrators of this equipment' }).textContent).toContain('Ann Lee'));
    const out = screen.getByRole('group', { name: 'Not administrators' });
    expect(out.textContent).toContain('Crystallography');
    fireEvent.click(chip(out, 'Crystallography'));
    expect(seen[0]).toEqual({ userIds: [1], groupIds: [5] });
    fireEvent.click(chip(screen.getByRole('group', { name: 'Administrators of this equipment' }), 'Ann Lee'));
    expect(seen[1]).toEqual({ userIds: [], groupIds: [5] });
});

test('disabled: nothing moves', async () => {
    const onChange = jest.fn();
    render(<EquipmentAdminBoxes value={{ userIds: [2], groupIds: [] }} onChange={onChange} disabled />);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Administrators of this equipment' }).textContent).toContain('Bob Kim'));
    fireEvent.click(within(screen.getByRole('group', { name: 'Administrators of this equipment' })).getByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Bob Kim') && !el.querySelector('span')));
    expect(onChange).not.toHaveBeenCalled();
});
