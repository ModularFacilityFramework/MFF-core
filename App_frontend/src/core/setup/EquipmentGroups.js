import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import PeopleBoxes from '../components/PeopleBoxes';
import EquipmentPicker from '../components/EquipmentPicker';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import { usePageState } from '../hooks/usePageState';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import { HelpIcon } from '../userHelp/HelpIcon';
import { WINDOWS_STATE_WORDS } from './WindowsComputers';

// Users & Groups -> Equipment groups: a second kind of group. Each has a name, one piece of equipment (from Lab, where
// Lab is installed), a "booking needed" switch and its own members; a person keeps their research group and may be in
// any number of these. Everything that is added or edited opens in a dialog over the page (the user's rule 4a): "Add an
// equipment group" above the list, "Edit" on the group's own row. A group's name opens its card (also a dialog) with its
// people and computers. The list has the search box above it (rule 4b). People are added and removed in the boxes of names (components/PeopleBoxes), and it happens at once. Where a group is on a computer's access
// list (Resources -> Windows computers), this page also says how each member stands there, and why not where they cannot
// sign in.

const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '12px' };

const EMPTY = { name: '', equipmentId: '', bookingNeeded: false };
const NOT_COUNTING = { inactive: 'inactive', pending: 'waiting for approval' };
const PEOPLE_BOXES = [{ key: 'in', title: 'In this group', empty: 'Nobody is in this group.' }];
export const BOOKING_WORDS = (needed) => (needed ? 'Booking needed' : 'No booking needed');

const active = (g) => g.members.filter((m) => m.status === 'active');

// what the search box looks in, besides the name and the equipment: the words shown for booking, and the people's names
const BOOKING_FIELD = (g) => BOOKING_WORDS(g.bookingNeeded);
const MEMBER_FIELD = (g) => g.members.map((m) => `${m.first_name || ''} ${m.last_name || ''} ${m.username || ''}`).join(' ');

const GROUP_COLUMNS = {
    name: (g) => g.name,
    equipment: (g) => g.equipmentName,
    booking: (g) => BOOKING_WORDS(g.bookingNeeded),
    members: { value: (g) => active(g).length, type: 'number' }
};
const memberLabel = (m) => `${userOptionLabel(m)}${m.status === 'active' ? '' : ` - ${NOT_COUNTING[m.status] || m.status}, does not count`}`;

const said = (err, fallback) => err.response?.data?.message || fallback;

// The name, the equipment and the booking switch: of a new group and of an existing one.
function Fields({ value, onChange, current, disabled }) {
    const set = (patch) => onChange({ ...value, ...patch });
    return (
        <>
            <label className="mff-toolbar">Name
                <input className="mff-input" type="text" value={value.name} disabled={disabled} maxLength={255} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <EquipmentPicker value={value.equipmentId} disabled={disabled} current={current} afterReason="The group works by its name."
                onChange={(item) => set({ equipmentId: item === null ? '' : String(item.id) })} />
            <label className="mff-toolbar">
                <input type="checkbox" checked={!!value.bookingNeeded} disabled={disabled} onChange={(e) => set({ bookingNeeded: e.target.checked })} />
                Booking needed
            </label>
        </>
    );
}

const bodyOf = (v) => ({ name: v.name, equipmentId: v.equipmentId === '' ? null : Number(v.equipmentId), bookingNeeded: !!v.bookingNeeded });

// How each member stands on the computers the group is on.
function Computers({ group }) {
    const [state, setState] = useState({ computers: null, error: '' });
    const memberKey = active(group).map((m) => m.id).join(',');
    useEffect(() => {
        let wanted = true;
        api.get(`/equipment-groups/${group.id}/computers`)
            .then((res) => { if (wanted) setState({ computers: res.data.computers || [], error: '' }); })
            .catch((err) => { if (wanted) setState({ computers: [], error: said(err, 'Could not load the computers.') }); });
        return () => { wanted = false; };
    }, [group.id, group.archived, memberKey]);
    if (state.computers === null) return <span style={note}>Loading computers…</span>;
    if (state.error) return <div role="alert" style={{ color: 'var(--danger)' }}>{state.error}</div>;
    if (!state.computers.length) return <span style={note}>This group is on no computer. An administrator adds it under Resources, Windows computers.</span>;
    return state.computers.map((c) => (
        <div key={c.id} style={{ marginBottom: '10px' }}>
            <strong>{c.name}</strong> <span style={{ color: 'var(--ink-muted)' }}>as {c.level === 'admin' ? 'administrators' : 'users'}</span>
            {!c.people.length && <span style={note}>Nobody in the group to show.</span>}
            {c.people.map((p) => (
                <div key={p.login} style={note}>
                    {p.name} ({p.login}): <strong>{WINDOWS_STATE_WORDS[p.state] || p.state}</strong>{p.reason ? ` - ${p.reason}` : ''}
                </div>
            ))}
        </div>
    ));
}

// The people of a group: the boxes of names. A move is saved at once.
function People({ group, mayChange, off, refresh }) {
    const members = sortUsersByName(group.members).map((m) => ({ type: 'user', id: m.id, label: memberLabel(m) }));
    // the server's refusal is shown by the boxes; the page is read again either way
    const change = async (work) => { try { await work(); } finally { await refresh(); } };
    return (
        <div style={{ marginTop: '14px' }}>
            <h4 style={{ margin: '0 0 4px' }}>People</h4>
            <PeopleBoxes boxes={PEOPLE_BOXES} outTitle="Not in this group" includeNoLogin value={{ in: members }} readOnly={!mayChange || off}
                onChange={(value, { item, to }) => change(() => (to
                    ? api.put(`/equipment-groups/${group.id}/members/${item.id}`, {})
                    : api.delete(`/equipment-groups/${group.id}/members/${item.id}`)))} />
        </div>
    );
}

const savedOf = (group) => ({ name: group.name, equipmentId: group.equipmentId === null ? '' : String(group.equipmentId), bookingNeeded: group.bookingNeeded });

// Edit one group: a dialog over the page. Save closes it; Cancel, x and Escape close it and drop what was typed. What is
// typed stays if the user leaves the page or reloads (the dialog is still open when they come back).
function EditGroup({ group, onChange, onClose }) {
    const [draft, setDraft, clearDraft] = usePageState(`core.equipmentGroups.editing:${group.id}`, null,
        (v) => v === null || (!!v && typeof v.name === 'string'));
    const value = draft || savedOf(group);
    const close = () => { clearDraft(); onClose(); };
    const save = async () => { if (await onChange(() => api.put(`/equipment-groups/${group.id}`, bodyOf(value)))) close(); };
    return (
        <Dialog title={`Edit ${group.name}`} onClose={close} width={560}
            actions={(
                <>
                    <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                    <button type="button" className="mff-btn mff-btn-primary" onClick={save} disabled={!value.name.trim()}>Save</button>
                </>
            )}>
            <Fields value={value} onChange={setDraft} current={group.equipmentName} />
        </Dialog>
    );
}

// The card of one group: what it is, its people and the computers it is on. Opened from the list, in a dialog.
function Group({ group, mayChange, onChange, refresh, onClose, onEdit }) {
    // in a computer's "Administrators" box: only an administrator changes it, and the server says so too
    const off = !!group.lockedReason;
    return (
        <Dialog title={group.name} onClose={onClose} width={900}>
            {group.archived && <p style={{ margin: '0 0 8px', fontWeight: 600 }}>Archived</p>}
            {mayChange && off && <p role="note" style={{ margin: '8px 0', fontWeight: 600 }}>{group.lockedReason}</p>}
            <div style={{ margin: '8px 0' }}>Equipment: <strong>{group.equipmentName || 'None'}</strong></div>
            <div style={{ margin: '8px 0' }}>Booking: <strong>{BOOKING_WORDS(group.bookingNeeded)}</strong></div>
            {mayChange && (
                <div className="mff-toolbar">
                    <button type="button" className="mff-btn" disabled={off} onClick={onEdit}>Edit</button>
                    <button type="button" className="mff-btn" disabled={off} onClick={() => onChange(() => api.patch(`/equipment-groups/${group.id}/${group.archived ? 'restore' : 'archive'}`, {}))}>
                        {group.archived ? 'Restore' : 'Archive'}
                    </button>
                </div>
            )}
            {group.archived && <span style={note}>An archived group gives nobody access to its equipment or computers.</span>}

            <People group={group} mayChange={mayChange} off={off} refresh={refresh} />

            <h4 style={{ margin: '14px 0 4px' }}>Computers</h4>
            <Computers group={group} />
        </Dialog>
    );
}

export default function EquipmentGroups({ mayChange }) {
    const [groups, setGroups] = useState(null);
    const [error, setError] = useState('');
    // Remembered per user (pageState.js): the open group, the group being edited, the new-group dialog and what is typed in it, archived or not.
    const [openId, setOpenId] = usePageState('core.equipmentGroups.open', null, (v) => v === null || typeof v === 'number');
    const [editId, setEditId] = usePageState('core.equipmentGroups.editId', null, (v) => v === null || typeof v === 'number');
    const [creating, setCreating] = usePageState('core.equipmentGroups.creating', false);
    const [draft, setDraft, clearDraft] = usePageState('core.equipmentGroups.newDraft', EMPTY, (v) => !!v && typeof v.name === 'string');
    const [showArchived, setShowArchived] = usePageState('core.equipmentGroups.showArchived', false);

    const load = useCallback(async () => {
        try {
            const res = await api.get('/equipment-groups');
            setGroups(res.data.groups || []);
        } catch (err) {
            setGroups((now) => now || []);
            setError(said(err, 'Could not load the equipment groups.'));
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    // one change, then what the server now says
    const change = async (work) => {
        setError('');
        try {
            await work();
        } catch (err) {
            setError(said(err, 'The change was not saved.'));
            await load();
            return false;
        }
        await load();
        return true;
    };

    const shown = (groups || []).filter((g) => g.archived === !!showArchived);
    const search = useSearchedRows(shown, { rememberAs: 'core.equipmentGroups.table', fields: ['name', 'equipmentName', BOOKING_FIELD, MEMBER_FIELD] });
    const table = useSortedRows(search.rows, GROUP_COLUMNS, { rememberAs: 'core.equipmentGroups.table' });
    const open = (groups || []).find((g) => g.id === openId) || null;
    const editing = mayChange ? (groups || []).find((g) => g.id === editId && !g.lockedReason) || null : null;

    // always an empty form
    const add = () => { setOpenId(null); clearDraft(); setCreating(true); };
    const closeNew = () => { clearDraft(); setCreating(false); };
    // the new group is then in the list, not opened: its fields must not look like the form just filled in
    const create = async () => {
        if (await change(() => api.post('/equipment-groups', bodyOf(draft)))) {
            closeNew();
            setShowArchived(false);
        }
    };

    if (groups === null) return <div style={{ padding: '20px' }}>Loading equipment groups…</div>;
    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h2>Equipment groups<HelpIcon module="core" page="equipment-groups" /></h2>
                <div style={{ display: 'flex', gap: '10px' }}>
                    <button type="button" className="mff-btn" onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Show active' : 'Show archived'}</button>
                    {mayChange && <button type="button" className="mff-btn mff-btn-primary" onClick={add}>Add an equipment group</button>}
                </div>
            </div>
            {error && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '12px' }}>{error}</div>}

            {!shown.length ? <span style={note}>{showArchived ? 'No archived equipment group.' : 'No equipment group yet.'}</span> : (
                <>
                    <SearchBox search={search} placeholder="Search equipment groups" />
                    {!search.rows.length ? <span style={note}>No equipment group matches.</span> : (
                        <table className="mff-table">
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="name">Group</SortHeader>
                                    <SortHeader table={table} column="equipment">Equipment</SortHeader>
                                    <SortHeader table={table} column="booking">Booking</SortHeader>
                                    <SortHeader table={table} column="members">People</SortHeader>
                                    {mayChange && <th aria-label="Edit"></th>}
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((g) => (
                                    <tr key={g.id}>
                                        <td>
                                            <button type="button" aria-expanded={g.id === openId} onClick={() => setOpenId(g.id)}
                                                style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand)', cursor: 'pointer', fontWeight: g.id === openId ? 'bold' : 'normal' }}>
                                                {g.name}
                                            </button>
                                        </td>
                                        <td>{g.equipmentName || 'None'}</td>
                                        <td>{BOOKING_WORDS(g.bookingNeeded)}</td>
                                        <td>{active(g).length}</td>
                                        {mayChange && (
                                            <td>
                                                <button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${g.name}`} disabled={!!g.lockedReason} title={g.lockedReason || undefined}
                                                    onClick={() => setEditId(g.id)}>Edit</button>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </>
            )}

            {open && <Group key={`open-${open.id}`} group={open} mayChange={mayChange} onChange={change} refresh={load} onClose={() => setOpenId(null)} onEdit={() => setEditId(open.id)} />}
            {editing && <EditGroup key={`edit-${editing.id}`} group={editing} onChange={change} onClose={() => setEditId(null)} />}
            {creating && mayChange && (
                <Dialog title="New equipment group" onClose={closeNew} width={560}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeNew}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={create} disabled={!draft.name.trim()}>Create</button>
                        </>
                    )}>
                    <Fields value={draft} onChange={setDraft} />
                </Dialog>
            )}
        </div>
    );
}
