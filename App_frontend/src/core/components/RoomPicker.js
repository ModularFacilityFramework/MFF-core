import React, { useEffect, useState } from 'react';
import api from '../api/client';

// Choose ONE room of the facility, or none (coreApi.ui.RoomPicker). The list is core's one list of rooms (Users & Groups -> Rooms),
// so every module offers the same rooms. Keep the room's id (a number); ask core for its name (server: coreApi.rooms.item(id)).
//   value:    the chosen room's id (a number or a numeric text), or '' / null for none
//   onChange: called with { id, name } of the room chosen, or null for "None"
//   disabled: shows the box greyed
//   current:  the name of the room that is chosen now, shown when the list cannot be read
//   label:    the text before the box (default "Room")
export default function RoomPicker({ value, onChange, disabled, current, label = 'Room' }) {
    const [state, setState] = useState({ rooms: [], failed: false });
    useEffect(() => {
        let alive = true;
        api.get('/rooms')
            .then((res) => { if (alive) setState({ rooms: res.data.rooms || [], failed: false }); })
            .catch(() => { if (alive) setState({ rooms: [], failed: true }); });
        return () => { alive = false; };
    }, []);
    const chosen = value === null || value === undefined ? '' : String(value);
    const missing = chosen !== '' && !state.rooms.some((r) => String(r.id) === chosen);
    return (
        <>
            <label className="mff-toolbar">{label}
                <select className="mff-input" value={chosen} disabled={disabled} onChange={(e) => {
                    const found = state.rooms.find((r) => String(r.id) === e.target.value);
                    onChange(e.target.value === '' ? null : { id: Number(e.target.value), name: found ? found.name : '' });
                }}>
                    <option value="">None</option>
                    {missing && <option value={chosen}>{current || `Room ${chosen}`}</option>}
                    {state.rooms.map((r) => <option key={r.id} value={String(r.id)}>{r.name}</option>)}
                </select>
            </label>
            {state.failed && <span className="mff-meta">The list of rooms could not be loaded.</span>}
        </>
    );
}
