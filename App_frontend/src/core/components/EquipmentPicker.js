import React, { useEffect, useState } from 'react';
import api from '../api/client';

const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '12px' };

// Choose ONE piece of Lab equipment, or none. The list is Lab's, read through core (GET /equipment-groups/equipment), so
// every page offers the same list in the same way (the Equipment groups page and Windows computers use this).
//   value:    the chosen item's number (a number or a numeric text), or '' / null for none
//   onChange: called with { id, name } of the item chosen, or null for "None"
//   disabled: shows the box greyed
//   current:  the name of the item that is chosen now, shown when Lab's list cannot be read or no longer holds it
//   label:    the text before the box (default "Equipment")
//   afterReason: text added after the reason when Lab's list cannot be read (what happens then, in the page's words)
export default function EquipmentPicker({ value, onChange, disabled, current, label = 'Equipment', afterReason = '' }) {
    const [equipment, setEquipment] = useState({ items: [], reason: '' });
    useEffect(() => {
        let alive = true;
        api.get('/equipment-groups/equipment')
            .then((res) => { if (alive) setEquipment({ items: res.data.equipment || [], reason: res.data.available ? '' : res.data.reason || '' }); })
            .catch(() => { if (alive) setEquipment({ items: [], reason: 'Lab\'s list of equipment could not be loaded.' }); });
        return () => { alive = false; };
    }, []);
    const chosen = value === null || value === undefined ? '' : String(value);
    // what is chosen is shown also when Lab's list cannot be read, or no longer holds it
    const missing = chosen !== '' && !equipment.items.some((e) => String(e.id) === chosen);
    return (
        <>
            <label className="mff-toolbar">{label}
                <select className="mff-input" value={chosen} disabled={disabled} onChange={(e) => { const found = equipment.items.find((x) => String(x.id) === e.target.value); onChange(e.target.value === '' ? null : { id: Number(e.target.value), name: found ? found.name : '' }); }}>
                    <option value="">None</option>
                    {missing && <option value={chosen}>{current || `Lab item ${chosen}`}</option>}
                    {equipment.items.map((e) => (
                        <option key={e.id} value={String(e.id)}>
                            {e.name}{e.serialNumber ? ` (${e.serialNumber})` : ''}{e.status === 'retired' || e.status === 'broken' ? ` - ${e.status}` : ''}
                        </option>
                    ))}
                </select>
            </label>
            {equipment.reason && <span style={note}>{equipment.reason}{afterReason ? ` ${afterReason}` : ''}</span>}
        </>
    );
}
