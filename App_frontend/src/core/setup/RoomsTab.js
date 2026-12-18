import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import { usePageState } from '../hooks/usePageState';
import { HelpIcon } from '../userHelp/HelpIcon';

// Users & Groups -> Rooms: the one list of rooms of the facility. A module (Lab's equipment, ...) keeps a room's number and
// asks core for the name, so a room is renamed here and never deleted. "Add a room" above the list and "Edit" on the room's
// own row open a dialog (Save closes it; Cancel, the x and Escape close it without saving).
const COLUMNS = { name: (r) => r.name };
const said = (err, fallback) => err.response?.data?.message || fallback;

// Add or rename: a dialog with the name. `room` is null for a new room.
function RoomDialog({ room, onClose, onSaved }) {
    const key = room ? `core.rooms.editing:${room.id}` : 'core.rooms.newDraft';
    const [draft, setDraft, clearDraft] = usePageState(key, null, (v) => v === null || typeof v === 'string');
    const [error, setError] = useState('');
    const name = draft === null ? (room ? room.name : '') : draft;
    const close = () => { clearDraft(); onClose(); };
    const save = async () => {
        setError('');
        try {
            if (room) await api.put(`/rooms/${room.id}`, { name }); else await api.post('/rooms', { name });
        } catch (err) {
            setError(said(err, 'The room was not saved.'));
            return;
        }
        clearDraft();
        await onSaved();
        onClose();
    };
    return (
        <Dialog title={room ? `Edit ${room.name}` : 'New room'} onClose={close} width={480}
            actions={(
                <>
                    <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                    <button type="button" className="mff-btn mff-btn-primary" onClick={save} disabled={!name.trim()}>{room ? 'Save' : 'Create'}</button>
                </>
            )}>
            <label className="mff-toolbar">Name
                <input className="mff-input" type="text" autoFocus value={name} maxLength={255} onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { e.preventDefault(); save(); } }} />
            </label>
            {error && <div className="mff-error" role="alert">{error}</div>}
        </Dialog>
    );
}

export default function RoomsTab({ mayChange }) {
    const [rooms, setRooms] = useState(null);
    const [error, setError] = useState('');
    const [adding, setAdding] = usePageState('core.rooms.adding', false);
    const [editId, setEditId] = usePageState('core.rooms.editId', null, (v) => v === null || typeof v === 'number');

    const load = useCallback(async () => {
        try {
            const res = await api.get('/rooms');
            setRooms(res.data.rooms || []);
            setError('');
        } catch (err) {
            setRooms((now) => now || []);
            setError(said(err, 'Could not load the rooms.'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const search = useSearchedRows(rooms || [], { rememberAs: 'core.rooms.table', fields: ['name'] });
    const table = useSortedRows(search.rows, COLUMNS, { rememberAs: 'core.rooms.table' });
    const editing = mayChange ? (rooms || []).find((r) => r.id === editId) || null : null;

    if (rooms === null) return <div style={{ padding: '20px' }}>Loading rooms…</div>;
    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h2>Rooms<HelpIcon module="core" page="rooms" /></h2>
                {mayChange && <button type="button" className="mff-btn mff-btn-primary" onClick={() => setAdding(true)}>Add a room</button>}
            </div>
            {error && <div className="mff-error" role="alert">{error}</div>}
            {!rooms.length ? <span className="mff-meta">No room yet.</span> : (
                <>
                    <SearchBox search={search} placeholder="Search rooms" />
                    {!search.rows.length ? <span className="mff-meta">No room matches.</span> : (
                        <table className="mff-table">
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="name">Room</SortHeader>
                                    {mayChange && <th aria-label="Edit"></th>}
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((r) => (
                                    <tr key={r.id}>
                                        <td>{r.name}</td>
                                        {mayChange && <td><button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${r.name}`} onClick={() => setEditId(r.id)}>Edit</button></td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </>
            )}
            {mayChange && adding && <RoomDialog key="new" room={null} onClose={() => setAdding(false)} onSaved={load} />}
            {editing && <RoomDialog key={`edit-${editing.id}`} room={editing} onClose={() => setEditId(null)} onSaved={load} />}
        </div>
    );
}
