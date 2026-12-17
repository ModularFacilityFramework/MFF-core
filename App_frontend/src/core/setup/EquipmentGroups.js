import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import { HelpIcon } from '../userHelp/HelpIcon';
import { WINDOWS_STATE_WORDS } from './WindowsComputers';

// Users & Groups -> Equipment groups: a second kind of group. Each has a name, one piece of equipment (from Lab, where
// Lab is installed), a "booking needed" switch and its own members; a person keeps their research group and may be in
// any number of these. Putting a person in or taking them out happens at once. Where a group is on a computer's access
// list (Resources -> Windows computers), this page also says how each member stands there, and why not where they cannot
// sign in.

const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '12px' };
const box = { marginBottom: '20px', padding: '14px 16px', border: '1px solid var(--line)', borderRadius: '6px' };
const field = { display: 'flex', gap: '8px', alignItems: 'center', margin: '8px 0', flexWrap: 'wrap' };

const EMPTY = { name: '', equipmentId: '', bookingNeeded: false };
const STATUS_WORDS = { active: 'Active', inactive: 'Inactive', pending: 'Waiting for approval' };
export const BOOKING_WORDS = (needed) => (needed ? 'Booking needed' : 'No booking needed');

const active = (g) => g.members.filter((m) => m.status === 'active');
const personName = (m) => `${m.first_name || ''} ${m.last_name || ''}`.trim() || m.username;

const GROUP_COLUMNS = {
    name: (g) => g.name,
    equipment: (g) => g.equipmentName,
    booking: (g) => BOOKING_WORDS(g.bookingNeeded),
    members: { value: (g) => active(g).length, type: 'number' }
};
const MEMBER_COLUMNS = {
    name: personName,
    login: (m) => m.username,
    status: (m) => STATUS_WORDS[m.status] || m.status
};

const said = (err, fallback) => err.response?.data?.message || fallback;

// The name, the equipment and the booking switch: of a new group and of an existing one.
function Fields({ value, onChange, equipment, current, disabled }) {
    const set = (patch) => onChange({ ...value, ...patch });
    const list = equipment.items;
    // what the group has is shown also when Lab's list cannot be read, or no longer holds it
    const missing = value.equipmentId !== '' && !list.some((e) => String(e.id) === String(value.equipmentId));
    return (
        <>
            <label style={field}>Name
                <input type="text" value={value.name} disabled={disabled} maxLength={255} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label style={field}>Equipment
                <select value={String(value.equipmentId)} disabled={disabled} onChange={(e) => set({ equipmentId: e.target.value })}>
                    <option value="">None</option>
                    {missing && <option value={String(value.equipmentId)}>{current || `Lab item ${value.equipmentId}`}</option>}
                    {list.map((e) => (
                        <option key={e.id} value={String(e.id)}>
                            {e.name}{e.serialNumber ? ` (${e.serialNumber})` : ''}{e.status === 'retired' || e.status === 'broken' ? ` - ${e.status}` : ''}
                        </option>
                    ))}
                </select>
            </label>
            {equipment.reason && <span style={note}>{equipment.reason} The group works by its name.</span>}
            <label style={field}>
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

function Group({ group, users, equipment, mayChange, onChange, onClose }) {
    const saved = { name: group.name, equipmentId: group.equipmentId === null ? '' : String(group.equipmentId), bookingNeeded: group.bookingNeeded };
    const [draft, setDraft, clearDraft] = usePageState(`core.equipmentGroups.draft:${group.id}`, null,
        (v) => v === null || (!!v && typeof v.name === 'string'));
    const value = draft || saved;
    const members = useSortedRows(group.members, MEMBER_COLUMNS, { rememberAs: 'core.equipmentGroups.members' });
    const inGroup = new Set(group.members.map((m) => m.id));
    const offered = sortUsersByName(users.filter((u) => u.status === 'active' && !inGroup.has(Number(u.id))));
    // in a computer's "Administrators" box: only an administrator changes it, and the server says so too
    const off = !!group.lockedReason;
    const save = async () => { if (await onChange(() => api.put(`/equipment-groups/${group.id}`, bodyOf(value)))) clearDraft(); };
    return (
        <section aria-label={group.name} style={box}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>{group.name}{group.archived ? ' (archived)' : ''}</h3>
                <button type="button" onClick={onClose}>Close</button>
            </div>
            {mayChange && off && <p role="note" style={{ margin: '8px 0', fontWeight: 600 }}>{group.lockedReason}</p>}
            <Fields value={value} onChange={setDraft} equipment={equipment} current={group.equipmentName} disabled={!mayChange || off} />
            {mayChange && (
                <div style={field}>
                    <button type="button" onClick={save} disabled={off || !value.name.trim()}>Save</button>
                    {draft && !off && <button type="button" onClick={clearDraft}>Undo changes</button>}
                    <button type="button" disabled={off} onClick={() => onChange(() => api.patch(`/equipment-groups/${group.id}/${group.archived ? 'restore' : 'archive'}`, {}))}>
                        {group.archived ? 'Restore' : 'Archive'}
                    </button>
                </div>
            )}
            {group.archived && <span style={note}>An archived group gives nobody access to its equipment or computers.</span>}

            <h4 style={{ margin: '14px 0 4px' }}>People</h4>
            {mayChange && (
                <label style={field}>Add a person
                    <select value="" disabled={off} onChange={(e) => { const id = e.target.value; if (id) onChange(() => api.put(`/equipment-groups/${group.id}/members/${id}`, {})); }}>
                        <option value="">Choose…</option>
                        {offered.map((u) => <option key={u.id} value={u.id}>{userOptionLabel(u)}{u.account_type === 'no_login' ? ' - no login' : ''}</option>)}
                    </select>
                </label>
            )}
            {!group.members.length ? <span style={note}>Nobody is in this group.</span> : (
                <table style={{ borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={members} column="name" style={cell}>Person</SortHeader>
                            <SortHeader table={members} column="login" style={cell}>Login</SortHeader>
                            <SortHeader table={members} column="status" style={cell}>Account</SortHeader>
                            {mayChange && <th style={cell} />}
                        </tr>
                    </thead>
                    <tbody>
                        {members.rows.map((m) => (
                            <tr key={m.id}>
                                <td style={cell}>{personName(m)}</td>
                                <td style={cell}>{m.username}</td>
                                <td style={cell}>{STATUS_WORDS[m.status] || m.status}{m.status !== 'active' && <span style={note}>does not count</span>}</td>
                                {mayChange && (
                                    <td style={cell}>
                                        <button type="button" aria-label={`Take ${personName(m)} out`} disabled={off}
                                            onClick={() => onChange(() => api.delete(`/equipment-groups/${group.id}/members/${m.id}`))}>
                                            Take out
                                        </button>
                                    </td>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            <h4 style={{ margin: '14px 0 4px' }}>Computers</h4>
            <Computers group={group} />
        </section>
    );
}

export default function EquipmentGroups({ mayChange }) {
    const [groups, setGroups] = useState(null);
    const [users, setUsers] = useState([]);
    const [equipment, setEquipment] = useState({ items: [], reason: '' });
    const [error, setError] = useState('');
    // Remembered per user (pageState.js): the open group, the new-group form and what is typed in it, archived or not.
    const [openId, setOpenId] = usePageState('core.equipmentGroups.open', null, (v) => v === null || typeof v === 'number');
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
        api.get('/users').then((res) => setUsers(Array.isArray(res.data) ? res.data : (res.data?.users || []))).catch(() => setUsers([]));
        api.get('/equipment-groups/equipment')
            .then((res) => setEquipment({ items: res.data.equipment || [], reason: res.data.available ? '' : res.data.reason || '' }))
            .catch(() => setEquipment({ items: [], reason: 'Lab\'s list of equipment could not be loaded.' }));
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
    const table = useSortedRows(shown, GROUP_COLUMNS, { rememberAs: 'core.equipmentGroups.table' });
    const open = (groups || []).find((g) => g.id === openId) || null;

    const create = async () => {
        let id = null;
        if (await change(async () => { id = (await api.post('/equipment-groups', bodyOf(draft))).data.id; })) {
            clearDraft();
            setCreating(false);
            setOpenId(Number(id));
        }
    };

    if (groups === null) return <div style={{ padding: '20px' }}>Loading equipment groups…</div>;
    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h2>Equipment groups<HelpIcon module="core" page="equipment-groups" /></h2>
                <div style={{ display: 'flex', gap: '10px' }}>
                    <button type="button" onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Show active' : 'Show archived'}</button>
                    {mayChange && <button type="button" onClick={() => setCreating(true)}>Add an equipment group</button>}
                </div>
            </div>
            {error && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '12px' }}>{error}</div>}

            {creating && mayChange && (
                <section aria-label="New equipment group" style={box}>
                    <h3 style={{ margin: 0 }}>New equipment group</h3>
                    <Fields value={draft} onChange={setDraft} equipment={equipment} />
                    <div style={field}>
                        <button type="button" onClick={create} disabled={!draft.name.trim()}>Create</button>
                        <button type="button" onClick={() => { clearDraft(); setCreating(false); }}>Cancel</button>
                    </div>
                </section>
            )}

            {open && <Group key={open.id} group={open} users={users} equipment={equipment} mayChange={mayChange} onChange={change} onClose={() => setOpenId(null)} />}

            {!shown.length ? <span style={note}>{showArchived ? 'No archived equipment group.' : 'No equipment group yet.'}</span> : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={table} column="name" style={cell}>Group</SortHeader>
                            <SortHeader table={table} column="equipment" style={cell}>Equipment</SortHeader>
                            <SortHeader table={table} column="booking" style={cell}>Booking</SortHeader>
                            <SortHeader table={table} column="members" style={cell}>People</SortHeader>
                        </tr>
                    </thead>
                    <tbody>
                        {table.rows.map((g) => (
                            <tr key={g.id}>
                                <td style={cell}>
                                    <button type="button" aria-expanded={g.id === openId} onClick={() => setOpenId(g.id)}
                                        style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand)', cursor: 'pointer', fontWeight: g.id === openId ? 'bold' : 'normal' }}>
                                        {g.name}
                                    </button>
                                </td>
                                <td style={cell}>{g.equipmentName || 'None'}</td>
                                <td style={cell}>{BOOKING_WORDS(g.bookingNeeded)}</td>
                                <td style={cell}>{active(g).length}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}
