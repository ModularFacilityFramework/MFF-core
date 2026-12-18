import React, { useState, useEffect } from 'react';
import { formatDate } from '../dates';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import PeopleBoxes from '../components/PeopleBoxes';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import { HelpIcon } from '../userHelp/HelpIcon';

// What the cells of the groups table show, as raw values for sorting.
const pisText = (group) => ((group.pis || []).length === 0
    ? (group.pi_name || '')
    : group.pis.map(p => (p.is_primary ? `${p.name} (primary)` : p.name)).join(', '));
// The server gives the latest sign-in of any member as last_login (MAX over the group's users).
const latestLogin = (group) => group.last_login || null;
export const GROUP_COLUMNS = {
    name: { value: (g) => g.group_name, type: 'text' },
    pis: { value: pisText, type: 'text' },
    email: { value: (g) => g.pi_email, type: 'text' },
    members: { value: (g) => g.member_count || 0, type: 'number' },
    lastLogin: { value: latestLogin, type: 'date' },
    created: { value: (g) => g.created_at, type: 'date' },
    archived: { value: (g) => g.archived_at, type: 'date' }
};

// Edits a group's PIs: any number of users, exactly one primary. value = [{ user_id, is_primary }]. The boxes of names:
// the small one is the primary PI, the big one the other PIs; the group form's own Save stores them.
const PI_BOXES = [
    { key: 'primary', title: 'Primary PI', max: 1, empty: 'No PI linked yet.' },
    { key: 'others', title: 'Other PIs', main: true, empty: 'None' }
];

export function PiEditor({ value, onChange, candidates }) {
    const label = (id) => { const c = candidates.find(u => String(u.id) === String(id)); return c ? userOptionLabel(c) : `User #${id}`; };
    // NEW PI picks are limited to users whose job position is PI. A PI already linked to this group when the editor
    // opened is never locked out: it stays shown above, is kept on save whatever its position, and if it is removed
    // it can be put back (so an edit can always be undone).
    const [initialIds] = useState(() => new Set(value.map(p => String(p.user_id))));
    const choices = sortUsersByName(candidates).map(c => ({ type: 'user', id: Number(c.id), name: `${userOptionLabel(c)}${c.account_type === 'no_login' ? ' - no login' : ''}`, isPi: c.is_pi }));
    const chips = (primary) => value.filter(p => !!p.is_primary === primary).map(p => ({ type: 'user', id: Number(p.user_id), label: label(p.user_id) }));
    // someone is always the primary: the first of the others where the small box is emptied
    const change = (boxes) => {
        const linked = [...boxes.primary, ...boxes.others].map(p => String(p.id));
        const primary = linked[0];
        const rows = value.map(p => String(p.user_id)).filter(id => linked.includes(id));
        onChange([...rows, ...linked.filter(id => !rows.includes(id))].map(id => ({ user_id: Number(id), is_primary: id === primary })));
    };
    return (
        <div style={{ gridColumn: '1 / -1' }}>
            <label>Principal investigators (one primary):</label>
            <PeopleBoxes style={{ marginTop: '6px' }} boxes={PI_BOXES} outTitle="Not a PI of this group" choices={choices}
                mayOffer={c => c.isPi || initialIds.has(String(c.id))} value={{ primary: chips(true), others: chips(false) }} onChange={change} />
            {!candidates.some(c => c.is_pi) && value.length === 0 && (
                <div style={{ color: 'var(--status-warn)', marginTop: '6px' }}>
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

// what the search box looks in
const SEARCH_FIELDS = ['group_name', pisText, 'pi_email', 'member_count', latestLogin, 'created_at', 'archived_at'];

const piRowsOf = (group) => (group.pis || []).map(p => ({ user_id: p.user_id, is_primary: !!p.is_primary }));

function GroupsTab({ userData }) {
    const [candidates, setCandidates] = useState([]);
    const [groups, setGroups] = useState([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    // what the server said to the last Save or Create; shown inside the dialog that is open
    const [dialogError, setDialogError] = useState('');
    // Remembered per user (pageState.js): the edit dialog being open (and what is typed in it), the new-group dialog and its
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
    const shown = groups.filter(group => !group.archived_at === !showArchived);
    const search = useSearchedRows(shown, { rememberAs: 'core.groups.table', fields: SEARCH_FIELDS });
    const table = useSortedRows(search.rows, showArchived ? GROUP_COLUMNS : shownColumns, { rememberAs: 'core.groups.table' });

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

    // only the first read hides the page; a later read leaves the page (and an open dialog) as it is
    const fetchGroups = async () => {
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
        setDialogError('');
        setEditForm({
            id: group.id,
            group_name: group.group_name,
            pis: piRowsOf(group),
            legacyPi: (group.pis || []).length === 0 && (group.pi_name || group.pi_email) ? `${group.pi_name || ''} ${group.pi_email ? `<${group.pi_email}>` : ''}`.trim() : ''
        });
    };

    // Cancel, the x and Escape: nothing is saved and the draft is dropped
    const handleCancelEdit = () => {
        setDialogError('');
        setEditForm({});
    };

    const handleOpenCreate = () => {
        setDialogError('');
        setShowCreateForm(true);
    };

    const handleCancelCreate = () => {
        setDialogError('');
        setShowCreateForm(false);
        resetCreateForm();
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
            if (missing) { setDialogError(missing); fetchGroups(); return; }
            fetchGroups();
            setDialogError('');
            setEditForm({});
        } catch (err) {
            setDialogError((err.response && err.response.data && err.response.data.error) || 'Failed to update group. Please try again.');
            console.error('Error updating group:', err);
        }
    };

    const handleCreateGroup = async () => {
        try {
            const res = await api.post('/groups', createForm);
            const missing = missingPis(createForm.pis, res && res.data, candidates);
            if (missing) { setDialogError(missing); fetchGroups(); return; }
            fetchGroups();
            setDialogError('');
            setShowCreateForm(false);
            resetCreateForm();
        } catch (err) {
            setDialogError((err.response && err.response.data && err.response.data.error) || 'Failed to create group. Please try again.');
            console.error('Error creating group:', err);
        }
    };

    const handleArchiveGroup = async (groupId, groupName) => {
        try {
            await api.patch(`/groups/${groupId}/archive`, {});
            fetchGroups();
        } catch (err) {
            setError('Failed to archive group. Please try again.');
            console.error('Error archiving group:', err);
        }
    };

    const handleRestoreGroup = async (groupId, groupName) => {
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
                    <button type="button" className="mff-btn mff-btn-primary" onClick={() => setShowArchived(!showArchived)}>
                        {showArchived ? 'Show Active' : 'Show Archived'}
                    </button>
                    {canManageGroups && (
                        <button type="button" className="mff-btn mff-btn-primary" onClick={handleOpenCreate}>
                            Create New Group
                        </button>
                    )}
                </div>
            </div>

            {error && <div style={{ color: 'var(--danger)', marginBottom: '15px' }}>{error}</div>}

            {showCreateForm && canManageGroups && (
                <Dialog title="New group" onClose={handleCancelCreate} width={760}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={handleCancelCreate}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleCreateGroup}>Create Group</button>
                        </>
                    )}>
                    {dialogError && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '12px' }}>{dialogError}</div>}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                        <div>
                            <label htmlFor="group-create-name">Group Name:</label>
                            <input id="group-create-name" className="mff-input mff-input-block" type="text" name="group_name"
                                value={createForm.group_name} onChange={handleCreateFormChange} style={{ marginBottom: '10px' }} required />
                        </div>
                        <PiEditor value={createForm.pis} onChange={(pis) => setCreateForm(prev => ({ ...prev, pis }))} candidates={candidates} />
                    </div>
                </Dialog>
            )}

            {editingGroup && canManageGroups && (
                <Dialog title={`Edit ${(groups.find(g => g.id === editForm.id) || {}).group_name || 'group'}`} onClose={handleCancelEdit} width={760}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={handleCancelEdit}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleSaveGroup}>Save Changes</button>
                        </>
                    )}>
                    {dialogError && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '12px' }}>{dialogError}</div>}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                        <div>
                            <label htmlFor="group-edit-name">Group Name:</label>
                            <input id="group-edit-name" className="mff-input mff-input-block" type="text" name="group_name"
                                value={editForm.group_name || ''} onChange={handleFormChange} style={{ marginBottom: '10px' }} />
                        </div>
                        {editForm.legacyPi && (
                            <div style={{ gridColumn: '1 / -1', color: 'var(--status-warn)' }}>
                                Current PI is free text only: {editForm.legacyPi}. Choose the user below to link it.
                            </div>
                        )}
                        <PiEditor value={editForm.pis || []} onChange={(pis) => setEditForm(prev => ({ ...prev, pis }))} candidates={candidates} />
                    </div>
                </Dialog>
            )}

            {shown.length > 0 && <SearchBox search={search} placeholder="Search groups" />}

            <table className="mff-table">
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
                                {shown.length > 0 ? 'No groups match.' : (showArchived ? 'No archived groups found' : 'No active groups found')}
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
                                                        <button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${group.group_name}`}
                                                            onClick={() => handleEdit(group)}
                                                            style={{ marginRight: '5px' }}
                                                        >
                                                            Edit
                                                        </button>
                                                        <button className="mff-btn mff-btn-accent mff-btn-small"
                                                            onClick={() => handleArchiveGroup(group.id, group.group_name)}
                                                            style={{ marginRight: '5px' }}
                                                        >
                                                            Archive
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button className="mff-btn mff-btn-primary mff-btn-small"
                                                        onClick={() => handleRestoreGroup(group.id, group.group_name)}
                                                        style={{ marginRight: '5px' }}
                                                    >
                                                        Restore
                                                    </button>
                                                )}
                                                <button className="mff-btn mff-btn-danger mff-btn-small"
                                                    onClick={() => handleDeleteGroup(group.id, group.group_name)}
                                                   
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
