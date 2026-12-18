/* eslint-disable testing-library/no-node-access */
// The boxes for choosing which equipment groups use one piece of equipment (coreApi.ui.EquipmentGroupBoxes).
import React, { useState } from 'react';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import EquipmentGroupBoxes from './EquipmentGroupBoxes';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));

const groups = [
    { id: 1, name: 'Robot users', equipmentId: 7, equipmentName: 'Robot', archived: false },
    { id: 2, name: 'Bench', equipmentId: null, equipmentName: null, archived: false },
    { id: 3, name: 'Old group', equipmentId: null, equipmentName: null, archived: true }
];
beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests(); api.get.mockResolvedValue({ data: { groups } }); });

const chip = (box, name) => within(box).getByText((_, el) => el.tagName === 'SPAN' && el.getAttribute('draggable') === 'true' && el.textContent.includes(name));

test('lists the groups itself; a click moves a group across and onChange gets the new ids', async () => {
    const seen = [];
    function Host() {
        const [ids, setIds] = useState([1]);
        return <EquipmentGroupBoxes value={ids} onChange={(next) => { seen.push(next); setIds(next); }} />;
    }
    render(<Host />);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Groups that use this equipment' }).textContent).toContain('Robot users (Robot)'));
    const inBox = screen.getByRole('group', { name: 'Groups that use this equipment' });
    const out = screen.getByRole('group', { name: 'Other equipment groups' });
    expect(inBox.textContent).toContain('Robot users (Robot)');
    expect(out.textContent).toContain('Bench');
    expect(out.textContent).not.toContain('Old group');                  // archived groups are not offered
    fireEvent.click(chip(out, 'Bench'));
    expect(seen).toEqual([[1, 2]]);
    fireEvent.click(chip(screen.getByRole('group', { name: 'Groups that use this equipment' }), 'Robot users'));
    expect(seen[1]).toEqual([2]);
});

test('disabled shows the boxes and nothing moves; an archived group already in stays listed', async () => {
    const onChange = jest.fn();
    render(<EquipmentGroupBoxes value={[3]} onChange={onChange} disabled />);
    await waitFor(() => expect(screen.getByRole('group', { name: 'Groups that use this equipment' }).textContent).toContain('Old group'));
    const inBox = screen.getByRole('group', { name: 'Groups that use this equipment' });
    fireEvent.click(within(inBox).getByText((_, el) => el.tagName === 'SPAN' && el.textContent.includes('Old group') && !el.querySelector('span')));
    expect(onChange).not.toHaveBeenCalled();
});
