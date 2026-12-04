import React, { useState, useEffect } from 'react';
import { formatDate } from '../dates';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { HelpIcon } from '../userHelp/HelpIcon';

// What the cells of the groups table show, as raw values for sorting.
const pisText = (group) => ((group.pis || []).length === 0
    ? (group.pi_name || '')
    : group.pis.map(p => (p.is_primary ? `${p.name} (primary)` : p.name)).join(', '));
const latestLogin = (group) => (group.users && group.users.length > 0 ? group.users[0].last_login : null);
const GROUP_COLUMNS = {
    name: { value: (g) => g.group_name, type: 'text' },
    pis: { value: pisText, type: 'text' },
    email: { value: (g) => g.pi_email, type: 'text' },
    members: { value: (g) => g.member_count || 0, type: 'number' },
    lastLogin: { value: latestLogin, type: 'date' },
    created: { value: (g) => g.created_at, type: 'date' },
    archived: { value: (g) => g.archived_at, type: 'date' }
};

// Edits a group's PIs: any number of users, exactly one primary. value = [{ user_id, is_primary }].
export function PiEditor({ value, onChange, candidates }) {
    const label = (id) => { const c = candidates.find(u => String(u.id) === String(id)); return c ? userOptionLabel(c) : `User #${id}`; };
    const setPrimary = (id) => onChange(value.map(p => ({ ...p, is_primary: String(p.user_id) === String(id) })));
    const remove = (id) => {
        const rest = value.filter(p => String(p.user_id) !== String(id));
        onChange(rest.length > 0 && !rest.some(p => p.is_primary) ? rest.map((p, i) => ({ ...p, is_primary: i === 0 })) : rest);
    };
    // Choosing someone in the list adds them at once. (It used to need a second "Add" click: picking a PI and then
    // pressing Save/Create dropped the pick, the group was saved without a PI and nothing said so.)
    const add = (id) => {
        if (!id) return;
        onChange([...value, { user_id: Number(id), is_primary: value.length === 0 }]);
    };
    // NEW PI picks are limited to users whose job position is PI. A PI already linked to this group when the editor
    // opened is never locked out: it stays shown above, is kept on save whatever its position, and if it is removed
    // it can be put back (so an edit can always be undone).
    const [initialIds] = useState(() => new Set(value.map(p => String(p.user_id))));
    const available = sortUsersByName(candidates.filter(c => (c.is_pi || initialIds.has(String(c.id))) && !value.some(p => String(p.user_id) === String(c.id))));
    return (
        <div style={{ gridColumn: '1 / -1' }}>
            <label>Principal investigators (one primary):</label>
            {value.length === 0 && <div style={{ color: 'var(--ink-muted)', margin: '6px 0' }}>No PI linked yet.</div>}
            {value.map(p => (
                <div key={p.user_id} style={{ display: 'flex', alignItems: 'center', gap: '10px', margin: '4px 0' }}>
                    <input type="radio" name="primary-pi" aria-label={`Primary: ${label(p.user_id)}`} checked={!!p.is_primary} onChange={() => setPrimary(p.user_id)} />
                    <span>{label(p.user_id)}{p.is_primary ? ' - primary' : ''}</span>
                    <button type="button" onClick={() => remove(p.user_id)} style={{ padding: '2px 8px' }}>Remove</button>
                </div>
            ))}
            <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <select aria-label="Add a PI" value="" onChange={(e) => add(e.target.value)} style={{ flex: 1, padding: '8px' }}>
                    <option value="">Add a PI...</option>
                    {available.map(c => <option key={c.id} value={c.id}>{userOptionLabel(c)}{c.account_type === 'no_login' ? ' - no login' : ''}</option>)}
                </select>
            </div>
            {available.length === 0 && !candidates.some(c => c.is_pi) && (
                <div style={{ color: '#856404', marginTop: '6px' }}>
                    No user has the job position PI yet, so nobody can be added here. Set a user's Job position to PI in Setup &rarr; Users first.
                </div>
            )}
        </div>
    );
}

// The server answers with the PIs it stored. If a PI we sent is not among them, say so loudly (the form stays open).
export function missingPis(sent, data, candidates) {
    if (!Array.isArray(sent) || sent.length === 0 || !data || !Array.isArray(data.pis)) return '';
    const stored = new Set(data.pis.map(p => String(p.user_id)));
    const lost = sent.filter(p => !stored.has(String(p.user_id)));
    if (lost.length === 0) return '';
    const names = lost.map(p => { const c = (candidates || []).find(u => String(u.id) === String(p.user_id)); return c ? userOptionLabel(c) : `User #${p.user_id}`; });
    return `The group was saved, but the PI ${names.join(', ')} was not saved. Please try again.`;
}

const piRowsOf = (group) => (group.pis || []).map(p => ({ user_id: p.user_id, is_primary: !!p.is_primary }));

function GroupsTab({ userData }) {
    const [candidates, setCandidates] = useState([]);
    const [groups, setGroups] = useState([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    // Remembered per user (pageState.js): the edit form being open (and what is typed in it), the create form and its
    // draft, and whether archived groups are shown.
    const [savedForm, setSavedForm, resetSavedForm] = usePageState('core.groups.editForm', null);
    const editingGroup = savedForm ? savedForm : null;
    const editForm = savedForm || {};
    const setEditForm = (next) => {
        const value = typeof next === 'function' ? next(editForm) : next;
        if (!value || Object.keys(value).length === 0) resetSavedForm(); else setSavedForm(value);
    };
    const [showCreateForm, setShowCreateForm] = usePageState('core.groups.showCreate', false);
    const [showArchived, setShowArchived] = usePageState('core.groups.showArchived', false);
    const [createForm, setCreateForm, resetCreateForm] = usePageState('core.groups.createDraft', { group_name: '', pis: [] });
    // The "Archived" column only exists in the archived view; a sort on it is kept for when that view is shown again.
    const { archived, ...shownColumns } = GROUP_COLUMNS;
    const table = useSortedRows(groups.filter(group => !group.archived_at === !showArchived),
        showArchived ? GROUP_COLUMNS : shownColumns, { rememberAs: 'core.groups.table' });

    useEffect(() => {
        fetchGroups();
        api.get('/groups/pi-candidates').then(r => setCandidates(r.data || [])).catch(() => setCandidates([]));
    }, []);

    // A remembered edit form for a group that no longer exists is dropped quietly.
    useEffect(() => {
        if (loading || !savedForm || savedForm.id == null || groups.length === 0) return;
        if (!groups.some((g) => g.id === savedForm.id)) resetSavedForm();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, groups]);

    const fetchGroups = async () => {
        setLoading(true);
        try {
            const response = await api.get('/groups');
            setGroups(response.data);
        } catch (err) {
            setError('Failed to load groups. Please try again.');
            console.error('Error fetching groups:', err);
        } finally {
            setLoading(false);
        }
    };

    const handleEdit = (group) => {
        setEditForm({
            id: group.id,
            group_name: group.group_name,
            pis: piRowsOf(group),
            legacyPi: (group.pis || []).length === 0 && (group.pi_name || group.pi_email) ? `${group.pi_name || ''} ${group.pi_email ? `<${group.pi_email}>` : ''}`.trim() : ''
        });
    };

    const handleCancelEdit = () => {
        setEditForm({});
    };

    const handleFormChange = (e) => {
        const { name, value } = e.target;
        setEditForm(prev => ({
            ...prev,
            [name]: value
        }));
    };

    const handleCreateFormChange = (e) => {
        const { name, value } = e.target;
        setCreateForm(prev => ({
            ...prev,
            [name]: value
        }));
    };

    const handleSaveGroup = async () => {
        try {
            const res = await api.put(`/groups/${editForm.id}`, { group_name: editForm.group_name, pis: editForm.pis });
            const missing = missingPis(editForm.pis, res && res.data, candidates);
            if (missing) { setError(missing); fetchGroups(); return; }
            fetchGroups();
            setEditForm({});
        } catch (err) {
            setError((err.response && err.response.data && err.response.data.error) || 'Failed to update group. Please try again.');
            console.error('Error updating group:', err);
        }
    };

    const handleCreateGroup = async () => {
        try {
            const res = await api.post('/groups', createForm);
            const missing = missingPis(createForm.pis, res && res.data, candidates);
            if (missing) { setError(missing); fetchGroups(); return; }
            fetchGroups();
            setShowCreateForm(false);
            resetCreateForm();
        } catch (err) {
            setError((err.response && err.response.data && err.response.data.error) || 'Failed to create group. Please try again.');
            console.error('Error creating group:', err);
        }
    };

    const handleArchiveGroup = async (groupId, groupName) => {
        if (!window.confirm(`Are you sure you want to archive group "${groupName}"?`)) {
            return;
        }

        try {
            await api.patch(`/groups/${groupId}/archive`, {});
            fetchGroups();
        } catch (err) {
            setError('Failed to archive group. Please try again.');
            console.error('Error archiving group:', err);
        }
    };

    const handleRestoreGroup = async (groupId, groupName) => {
        if (!window.confirm(`Are you sure you want to restore group "${groupName}"?`)) {
            return;
        }

        try {
            await api.patch(`/groups/${groupId}/restore`, {});
            fetchGroups();
        } catch (err) {
            setError('Failed to restore group. Please try again.');
            console.error('Error restoring group:', err);
        }
    };

    const handleDeleteGroup = async (groupId, groupName) => {
        if (!window.confirm(`Are you sure you want to permanently delete group "${groupName}"? This action cannot be undone.`)) {
            return;
        }

        try {
            await api.delete(`/groups/${groupId}`);
            fetchGroups();
        } catch (err) {
            setError('Failed to delete group. Please try again.');
            console.error('Error deleting group:', err);
        }
    };

    // Helper to check if user has required roles
    const hasRole = (requiredRoles) => {
        if (!userData || !userData.roles) return false;

        const exactMatch = userData.roles.some(r => r.role && (requiredRoles.includes(r.role) || r.role === 'developer'));
        const patternMatch = userData.roles.some(r => {
            if (!r.role) return false;
            const baseRole = r.role.split('_').slice(0, 2).join('_');
            return requiredRoles.includes(baseRole) || baseRole === 'developer';
        });

        return exactMatch || patternMatch;
    };

    const canManageGroups = hasRole(['developer', 'administrator', 'facility_manager', 'facility_staff']);

    if (loading) {
        return <div style={{ textAlign: 'center', padding: '20px' }}>Loading groups...</div>;
    }

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <h2>Group Management<HelpIcon module="core" page="groups" /></h2>
                <div style={{ display: 'flex', gap: '10px' }}>
                    <button 
                        onClick={() => setShowArchived(!showArchived)}
                        style={{ 
                            padding: '10px 20px', 
                            backgroundColor: showArchived ? 'var(--ink-muted)' : '#17a2b8', 
                            color: 'white', 
                            border: 'none',
                            borderRadius: '4px'
                        }}
                    >
                        {showArchived ? 'Show Active' : 'Show Archived'}
                    </button>
                    {canManageGroups && (
                        <button 
                            onClick={() => setShowCreateForm(true)}
                            style={{ padding: '10px 20px', backgroundColor: 'var(--brand)', color: 'white', border: 'none', borderRadius: '4px' }}
                        >
                            Create New Group
                        </button>
                    )}
                </div>
            </div>

            {error && <div style={{ color: 'red', marginBottom: '15px' }}>{error}</div>}

            {showCreateForm && (
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '5px' }}>
                    <h3>Create New Group</h3>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                        <div>
                            <label>Group Name:</label>
                            <input 
                                type="text" 
                                name="group_name" 
                                value={createForm.group_name} 
                                onChange={handleCreateFormChange} 
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }} 
                                required
                            />
                        </div>
                        <PiEditor value={createForm.pis} onChange={(pis) => setCreateForm(prev => ({ ...prev, pis }))} candidates={candidates} />
                    </div>
                    <div style={{ marginTop: '15px', display: 'flex', gap: '10px' }}>
                        <button 
                            onClick={handleCreateGroup}
                            style={{ padding: '10px 20px', backgroundColor: 'var(--brand)', color: 'white', border: 'none' }}
                        >
                            Create Group
                        </button>
                        <button 
                            onClick={() => { setShowCreateForm(false); resetCreateForm(); }}
                            style={{ padding: '10px 20px' }}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            {editingGroup && (
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '5px' }}>
                    <h3>Edit Group</h3>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                        <div>
                            <label>Group Name:</label>
                            <input 
                                type="text" 
                                name="group_name" 
                                value={editForm.group_name} 
                                onChange={handleFormChange} 
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }} 
                            />
                        </div>
                        {editForm.legacyPi && (
                            <div style={{ gridColumn: '1 / -1', color: '#856404' }}>
                                Current PI is free text only: {editForm.legacyPi}. Choose the user below to link it.
                            </div>
                        )}
                        <PiEditor value={editForm.pis || []} onChange={(pis) => setEditForm(prev => ({ ...prev, pis }))} candidates={candidates} />
                    </div>
                    <div style={{ marginTop: '15px', display: 'flex', gap: '10px' }}>
                        <button 
                            onClick={handleSaveGroup}
                            style={{ padding: '10px 20px', backgroundColor: 'var(--brand)', color: 'white', border: 'none' }}
                        >
                            Save Changes
                        </button>
                        <button 
                            onClick={handleCancelEdit}
                            style={{ padding: '10px 20px' }}
                        >
                            Cancel
                        </button>
                    </div>
                </div>
            )}

            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Group Name</SortHeader>
                        <SortHeader table={table} column="pis" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>PIs (primary first)</SortHeader>
                        <SortHeader table={table} column="email" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Primary PI email</SortHeader>
                        <SortHeader table={table} column="members" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Members</SortHeader>
                        <SortHeader table={table} column="lastLogin" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Last Login</SortHeader>
                        <SortHeader table={table} column="created" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Created</SortHeader>
                        {showArchived && (
                            <SortHeader table={table} column="archived" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Archived</SortHeader>
                        )}
                        <th style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.length === 0 ? (
                        <tr>
                            <td colSpan={showArchived ? "8" : "7"} style={{ textAlign: 'center', padding: '8px' }}>
                                {showArchived ? 'No archived groups found' : 'No active groups found'}
                            </td>
                        </tr>
                    ) : (
                        table.rows.map(group => {
                            const mostRecentLogin = formatDate(latestLogin(group), 'Never');

                            return (
                                <tr key={group.id}>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{group.group_name}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                        {pisText(group)}
                                    </td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{group.pi_email}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{group.member_count || 0}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{mostRecentLogin}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{formatDate(group.created_at)}</td>
                                    {showArchived && (
                                        <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                            {formatDate(group.archived_at, '-')}
                                        </td>
                                    )}
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                        {canManageGroups && (
                                            <>
                                                {!showArchived ? (
                                                    <>
                                                        <button
                                                            onClick={() => handleEdit(group)}
                                                            style={{ marginRight: '5px', padding: '5px 10px' }}
                                                        >
                                                            Edit
                                                        </button>
                                                        <button
                                                            onClick={() => handleArchiveGroup(group.id, group.group_name)}
                                                            style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: '#ffc107', color: 'black', border: 'none' }}
                                                        >
                                                            Archive
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button
                                                        onClick={() => handleRestoreGroup(group.id, group.group_name)}
                                                        style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: '#28a745', color: 'white', border: 'none' }}
                                                    >
                                                        Restore
                                                    </button>
                                                )}
                                                <button
                                                    onClick={() => handleDeleteGroup(group.id, group.group_name)}
                                                    style={{ padding: '5px 10px', backgroundColor: 'var(--danger)', color: 'white', border: 'none' }}
                                                >
                                                    Delete
                                                </button>
                                            </>
                                        )}
                                    </td>
                                </tr>
                            );
                        })
                    )}
                </tbody>
            </table>
        </div>
    );
}

export default GroupsTab;
