import React, { useState, useEffect, useMemo, useRef } from 'react';
import { formatDate } from '../dates';
import api from '../api/client';
import CreateNoLoginUser from './CreateNoLoginUser';
import MergeAccounts, { MergeLog } from './MergeAccounts';
import BlockedUserNames from './BlockedUserNames';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import { sortUsersByName } from '../userOptions';
import { usePageState } from '../hooks/usePageState';
import { canListUsers } from '../hooks/useRoles';
import { ApprovalPanel, ProjectCreationSetting } from './ApprovalProject';
import LinuxAccountText, { linuxAccountText, useLinuxAccounts } from './LinuxAccount';
import { HelpIcon, HelpTip } from '../userHelp/HelpIcon';

// Three lists, from two independent facts: a registration awaiting a decision (registration_pending) is its own
// state; every other account is Active or Inactive by status - whether or not it can log in (account_type).
export function classifyUsers(users) {
    const pending = [];
    const active = [];
    const inactive = [];
    (users || []).forEach(user => {
        if (user.registration_pending) pending.push(user);
        else if (user.status === 'active') active.push(user);
        else inactive.push(user);
    });
    // Every list of people is sorted by first name, then last name.
    return { pending: sortUsersByName(pending), active: sortUsersByName(active), inactive: sortUsersByName(inactive) };
}

const isNoLogin = (user) => user.account_type === 'no_login';
const TypeBadge = ({ user }) => (
    <span
        className={`mff-chip ${isNoLogin(user) ? 'mff-chip-muted' : 'mff-chip-outline'}`}
        style={{ marginLeft: '6px' }}
        title={isNoLogin(user) ? 'No-login account: a contact/record that cannot log in' : 'Standard account: can log in when active'}
    >
        {isNoLogin(user) ? 'No login' : 'Standard'}
    </span>
);

// A registration made with the username or email of a no-login record: the stored row holds a placeholder for what
// collided, and it can only be merged into a record (or rejected).
const isMatched = (user) => !!user.requested_username;
const shownUsername = (user) => user.requested_username || user.username;
const shownEmail = (user) => user.requested_email || user.email;
// What may be merged into a record: a waiting registration, or an inactive login account that never logged in.
const canBeMerged = (user) => !isNoLogin(user) && !user.last_login && (!!user.registration_pending || user.status !== 'active');
// What is really stored: the first role's name, or '' when the user has none.
// What each sortable column of the user tables sorts by (the raw values, not the formatted cell text).
const text = (value) => ({ value, type: 'text' });
export const USER_COLUMNS = {
    id: { value: (u) => u.id, type: 'number' },
    username: text(shownUsername),
    name: text((u) => `${u.first_name || ''} ${u.last_name || ''}`),
    email: text(shownEmail),
    group: text((u) => u.group_name),
    jobPosition: text((u) => u.job_position),
    role: text((u) => (u.roles || []).map((r) => r.role)),
    registered: { value: (u) => u.created_at, type: 'date' },
    lastLogin: { value: (u) => u.last_login, type: 'date' }
};
const storedRoleOf = (user) => (user.roles && user.roles[0] && user.roles[0].role) || '';
// For the lists: every stored role, or an honest "(no role)" - never a guess.
const rolesLabel = (user) => ((user.roles || []).map(r => r.role).join(', ')) || '(no role)';

// What the search box looks in: the user name, first and last name (and both together), e-mail, group and role. A role is
// found as stored ("facility_staff") or in words ("facility staff"). A registration that matched a record is searched by
// what the person asked for, not by the stored placeholder. Every typed word must be found (core's useSearchedRows).
export function userSearchText(user) {
    const roles = (user.roles || []).map((r) => String(r.role || ''));
    return [
        shownUsername(user), user.first_name, user.last_name, `${user.first_name || ''} ${user.last_name || ''}`,
        shownEmail(user), user.group_name, ...roles, ...roles.map((role) => role.replace(/_/g, ' '))
    ].filter(Boolean).join(' ');
}

// The fields of the edit form that are plain text (the others have their own boxes).
const PROFILE_FIELDS = [
    ['university', 'University'], ['company', 'Company'], ['faculty', 'Faculty'], ['institute', 'Institute'],
    ['building', 'Building'], ['room', 'Room'], ['phone_number', 'Phone Number'],
    ['profile_link', 'Profile Link', 'url'], ['linkedin_link', 'LinkedIn Link', 'url'], ['group_website', 'Group Website', 'url']
];
const Row = ({ name, label, children }) => (
    <div className="mff-field">
        <label className="mff-label" htmlFor={`ue-${name}`}>{label}</label>
        {children}
    </div>
);

function UsersManagement({ userData }) {
    const [pendingUsers, setPendingUsers] = useState([]);
    const [activeUsers, setActiveUsers] = useState([]);
    const [archivedUsers, setArchivedUsers] = useState([]);
    const [groups, setGroups] = useState([]);
    const [jobPositions, setJobPositions] = useState([]);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);
    // The edit form being open, what is typed in it (never the password) and the "create no-login user" form being
    // open are remembered per user (pageState.js): leaving the page or reloading brings the same form back.
    const [savedForm, setSavedForm, resetSavedForm] = usePageState('core.users.editForm', null);
    const [editPassword, setEditPassword] = useState('');
    const editingUser = savedForm ? savedForm : null;
    const editForm = savedForm ? { ...savedForm, password: editPassword } : {};
    const setEditForm = (next) => {
        const value = typeof next === 'function' ? next(editForm) : next;
        if (!value || Object.keys(value).length === 0) { resetSavedForm(); setEditPassword(''); return; }
        const { password, ...rest } = value;
        setEditPassword(password || '');
        setSavedForm(rest);
    };
    const [creatingNoLogin, setCreatingNoLogin] = usePageState('core.users.creatingNoLogin', false);
    // The open "Approve & merge" screen ({ sourceId, targetId, choices, search }) and whether the merge log is open.
    const [merging, setMerging, resetMerging] = usePageState('core.users.merge', null);
    const [mergeLogOpen, setMergeLogOpen] = usePageState('core.users.mergeLogOpen', false);
    const [mergedMessage, setMergedMessage] = useState('');
    // The open approval with its project step ({ userId, project, approved, failure }), see ApprovalProject.js.
    const [approval, setApproval, resetApproval] = usePageState('core.users.approval', null);
    const [checkingApproval, setCheckingApproval] = useState(null);
    const [logVersion, setLogVersion] = useState(0);
    // Each table has its own remembered sort; with none chosen the rows stay in name order (classifyUsers).
    // Whoever approves also sees, for each waiting registration, the server's Linux account of that user name.
    const mayApprove = !!userData?.roles?.some(r => r.role === 'developer' || r.role === 'administrator');
    const [blockedVersion, setBlockedVersion] = useState(0);
    const linuxAccounts = useLinuxAccounts(pendingUsers.map((u) => u.id), mayApprove, blockedVersion);
    const pendingColumns = { ...USER_COLUMNS, linuxAccount: text((u) => (linuxAccounts[u.id] ? linuxAccountText(linuxAccounts[u.id]) : null)) };
    // One search box narrows all three tables (core's useSearchedRows over everybody; the text is kept per user).
    const allUsers = useMemo(() => [...pendingUsers, ...activeUsers, ...archivedUsers], [pendingUsers, activeUsers, archivedUsers]);
    const search = useSearchedRows(allUsers, { rememberAs: 'core.users', text: userSearchText });
    const searching = search.searching;
    const keep = new Set(search.rows.map((u) => u.id));
    const found = (list) => (searching ? list.filter((user) => keep.has(user.id)) : list);
    const foundPending = found(pendingUsers);
    const foundActive = found(activeUsers);
    const foundInactive = found(archivedUsers);
    const pendingTable = useSortedRows(foundPending, pendingColumns, { rememberAs: 'core.users.pendingTable' });
    const activeTable = useSortedRows(foundActive, USER_COLUMNS, { rememberAs: 'core.users.activeTable' });
    const inactiveTable = useSortedRows(foundInactive, USER_COLUMNS, { rememberAs: 'core.users.inactiveTable' });

    // The list of accounts is for developers and administrators; others see a note instead (and nothing is asked).
    const mayList = canListUsers(userData);

    useEffect(() => {
        if (mayList) fetchUsers(); else setLoading(false);
    }, [mayList]);   // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        fetchGroups();
        fetchJobPositions();
    }, []);

    // A remembered edit form for a user that no longer exists (deleted since) is dropped quietly.
    useEffect(() => {
        if (loading || !savedForm || savedForm.id == null) return;
        const all = allUsers;
        if (all.length > 0 && !all.some((u) => u.id === savedForm.id)) { resetSavedForm(); setEditPassword(''); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    // ... and so is a remembered merge screen whose registration was settled since.
    useEffect(() => {
        if (loading || !merging) return;
        const all = allUsers;
        if (all.length > 0 && !all.some((u) => u.id === merging.sourceId && canBeMerged(u))) resetMerging();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    // ... and a remembered approval of a registration that someone else has settled since (not one that only has its
    // project step left).
    useEffect(() => {
        if (loading || !approval || approval.approved) return;
        const all = allUsers;
        if (all.length > 0 && !pendingUsers.some((u) => u.id === approval.userId)) resetApproval();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    // "Loading" is only for the first read: later reads change the lists quietly, so an open dialog stays as it is.
    const loadedOnce = useRef(false);
    const fetchUsers = async (forceRefresh = false) => {
        if (!loadedOnce.current) setLoading(true);
        try {
            const res = await api.get('/users', forceRefresh ? { cache: false } : { cache: true, ttl: 30000 });
            const users = res.data?.users || res.data?.items || res.data || [];

            const { pending, active, inactive: archived } = classifyUsers(users);

            setPendingUsers(pending);
            setActiveUsers(active);
            setArchivedUsers(archived);
            loadedOnce.current = true;
        } catch (err) {
            setError('Failed to load users. Please try again.');
            console.error('Error fetching users:', err);
        } finally {
            setLoading(false);
        }
    };

    const fetchGroups = async () => {
        try {
            const res = await api.get('/groups', { cache: true, ttl: 60000 });
            setGroups(res.data || []);
        } catch (err) {
            console.error('Error fetching groups:', err);
        }
    };

    const fetchJobPositions = async () => {
        try {
            const res = await api.get('/users/job-positions');
            setJobPositions((res.data && res.data.jobPositions) || []);
        } catch (err) {
            console.error('Error fetching job positions:', err);
        }
    };

    const handleEdit = (user) => {
        setMergedMessage('');
        setError('');
        setEditForm({
            id: user.id,
            username: user.username || '',
            first_name: user.first_name,
            last_name: user.last_name,
            email: user.email,
            university: user.university || '',
            company: user.company || '',
            faculty: user.faculty || '',
            institute: user.institute || '',
            building: user.building || '',
            room: user.room || '',
            phone_number: user.phone_number || '',
            profile_link: user.profile_link || '',
            linkedin_link: user.linkedin_link || '',
            group_website: user.group_website || '',
            // The role actually stored for this user - '' when they have none. Never a made-up default: a form that
            // shows a role nobody saved makes the Users list and the access system disagree about who holds what.
            role: storedRoleOf(user),
            originalRole: storedRoleOf(user),
            originalRoles: (user.roles || []).map(r => r.role),
            group_id: user.group_id || '',
            job_position_id: user.job_position_id || '',
            status: user.status,
            account_type: user.account_type || 'standard',
            originalAccountType: user.account_type || 'standard',
            originalUsername: user.username || '',
            password: ''
        });
    };

    const handleCancelEdit = () => {
        setError('');
        setEditForm({});
    };

    const handleFormChange = (e) => {
        const { name, value } = e.target;
        setEditForm(prev => ({
            ...prev,
            [name]: value
        }));
    };

    const handleSaveUser = async () => {
        setError('');
        try {
            // The role is only sent when the admin actually changed it (saving other fields never rewrites roles).
            const { originalRole, originalRoles, originalAccountType, originalUsername, username, role, password, ...rest } = editForm;
            const payload = role && role !== originalRole ? { ...rest, role } : { ...rest };
            // The user name too is only sent when changed, so an old draft of this form never renames anyone back.
            // (a draft saved before this had no originalUsername: the list says what the name is)
            const was = originalUsername ?? [...pendingUsers, ...activeUsers, ...archivedUsers].find((u) => u.id === editForm.id)?.username;
            const wanted = (username || '').trim();
            const renaming = wanted !== was;
            if (renaming) payload.username = wanted;
            if (originalAccountType === 'no_login' && rest.account_type === 'standard') {
                // A no-login account has no password: switching it to standard needs one (so it can log in).
                if (!password) { setError('Set a password to make this a standard (login) account.'); return; }
                payload.password = password;
            }
            const res = await api.put(`/users/${editForm.id}`, payload);
            if (res?.data?.renamed) setMergedMessage(res.data.message);
            fetchUsers(true);
            setEditForm({});
        } catch (err) {
            setError((err.response && err.response.data && (err.response.data.message || err.response.data.error)) || 'Failed to update user. Please try again.');
            console.error('Error updating user:', err);
        }
    };

    const approveNow = async (userId) => {
        try {
            await api.post(`/users/${userId}/approve`, {});
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to approve user. Please try again.');
            console.error('Error approving user:', err);
        }
    };

    // An administrator or developer is offered a project for the new person first, whenever there are projects.
    const handleApproveUser = async (userId) => {
        setError('');
        setMergedMessage('');
        if (!canMergeUsers) { await approveNow(userId); return; }
        setCheckingApproval(userId);
        let offer;
        try {
            const res = await api.get(`/users/${userId}/project-options`, { cache: false });
            offer = !!(res && res.data && res.data.available === true);
        } catch (err) {
            // 404: no such endpoint. Anything else: still offer it - the panel shows the problem and can approve without.
            offer = !(err && err.response && err.response.status === 404);
        }
        setCheckingApproval(null);
        if (offer) setApproval({ userId, project: null, approved: false });
        else await approveNow(userId);
    };

    const handleArchiveUser = async (userId) => {
        try {
            await api.put(`/users/${userId}/status`, { status: 'inactive' });
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to make the user inactive. Please try again.');
            console.error('Error deactivating user:', err);
        }
    };

    const handleRejectUser = async (userId) => {
        try {
            await api.post(`/users/${userId}/reject`, {});
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to reject the registration. Please try again.');
            console.error('Error rejecting user:', err);
        }
    };

    const handleActivateUser = async (userId) => {
        try {
            await api.post(`/users/${userId}/activate`, {});
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to activate user. Please try again.');
            console.error('Error activating user:', err);
        }
    };

    const handleDeleteUser = async (userId, username) => {
        if (!window.confirm(`Are you sure you want to delete user ${username}? This action cannot be undone.`)) {
            return;
        }

        try {
            await api.delete(`/users/${userId}`);
            await fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to delete user. Please try again.');
            console.error('Error deleting user:', err);
        }
    };

    const hasRole = (requiredRoles) => {
        if (!userData || !userData.roles) {
            return false;
        }

        const exactMatch = userData.roles.some(r => r.role && (requiredRoles.includes(r.role) || r.role === 'developer'));
        const patternMatch = userData.roles.some(r => {
            if (!r.role) return false;
            const baseRole = r.role.split('_').slice(0, 2).join('_');
            return requiredRoles.includes(baseRole) || baseRole === 'developer';
        });

        return exactMatch || patternMatch;
    };

    const canEditUsers = hasRole(['developer', 'administrator', 'facility_manager']);
    const canDeleteUsers = hasRole(['developer', 'facility_manager', 'facility_staff']);

    // exactly the roles the merge endpoints accept
    const canMergeUsers = !!userData?.roles?.some(r => r.role === 'developer' || r.role === 'administrator');
    const openMerge = (user) => { setError(''); setMergedMessage(''); setMerging({ sourceId: user.id, targetId: null, choices: {}, search: '' }); };

    if (!mayList) {
        return (
            <div style={{ padding: '20px' }}>
                <h2>User Management<HelpIcon module="core" page="users" /></h2>
                <p>Only developers and administrators can see the list of users.</p>
            </div>
        );
    }

    if (loading) {
        return <div className="mff-loading">Loading user data...</div>;
    }

    const mayCreateNoLogin = hasRole(['developer', 'administrator']);
    const actions = (extra) => (
        <div className="mff-toolbar" style={{ margin: 0 }}>{extra}</div>
    );
    const editButton = (user) => (
        <button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${shownUsername(user)}`} onClick={() => handleEdit(user)}>Edit</button>
    );
    const deleteButton = (user) => canDeleteUsers && (
        <button type="button" className="mff-btn mff-btn-small mff-btn-danger" onClick={() => handleDeleteUser(user.id, shownUsername(user))}>Delete</button>
    );
    const typeCell = (user) => <>{shownUsername(user)}<TypeBadge user={user} /></>;

    return (
        <div style={{ padding: '20px' }}>
            <div className="mff-toolbar" style={{ justifyContent: 'space-between' }}>
                <h2>User Management<HelpIcon module="core" page="users" /></h2>
                {mayCreateNoLogin && <button
                    type="button"
                    className="mff-btn mff-btn-primary"
                    onClick={() => setCreatingNoLogin(true)}
                    title="Add a person who has no login: a PhD student, supervisor or PI. No password, no email is sent."
                >
                    + Create No-Login User
                </button>}
            </div>
            {error && !editingUser && <div role="alert" className="mff-error">{error}</div>}
            {mergedMessage && <div role="status" className="mff-ok">{mergedMessage}</div>}
            {canMergeUsers && <ProjectCreationSetting />}

            <div className="mff-toolbar">
                <HelpTip module="core" tab="users" tipKey="user-search">Search</HelpTip>
                <SearchBox search={search} placeholder="Name, user name, e-mail, group or role…" label="Search users" />
            </div>

            <div style={{ marginBottom: '30px' }}>
                <h3>Pending Approval</h3>
                <div className="mff-table-wrap">
                    <table className="mff-table">
                        <thead>
                            <tr>
                                <SortHeader table={pendingTable} column="id">ID</SortHeader>
                                <SortHeader table={pendingTable} column="username">Username</SortHeader>
                                <SortHeader table={pendingTable} column="name">Name</SortHeader>
                                <SortHeader table={pendingTable} column="email">Email</SortHeader>
                                {mayApprove && <SortHeader table={pendingTable} column="linuxAccount" label="Linux account"><HelpTip module="core" tab="users" tipKey="linux-account">Linux account</HelpTip></SortHeader>}
                                <SortHeader table={pendingTable} column="group">Group</SortHeader>
                                <SortHeader table={pendingTable} column="jobPosition">Job position</SortHeader>
                                <SortHeader table={pendingTable} column="role">Requested Role</SortHeader>
                                <SortHeader table={pendingTable} column="registered">Date Registered</SortHeader>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {foundPending.length === 0 ? (
                                <tr>
                                    <td colSpan={mayApprove ? 10 : 9} style={{ textAlign: 'center' }}>{searching && pendingUsers.length > 0 ? 'No pending users match the search' : 'No pending users'}</td>
                                </tr>
                            ) : (
                                pendingTable.rows.map(user => (
                                    <tr key={user.id}>
                                        <td className="mff-muted">{user.id}</td>
                                        <td>{typeCell(user)}
                                            {isMatched(user) && (
                                                <div className="mff-meta">
                                                    {user.merge_target_id ? `Matches no-login record #${user.merge_target_id} (${user.merge_target_username})` : 'The record it matched has been deleted'}
                                                    {user.merge_target_id && !canMergeUsers ? ' - an administrator has to merge it' : ''}
                                                </div>
                                            )}
                                        </td>
                                        <td>{user.first_name} {user.last_name}</td>
                                        <td>{shownEmail(user)}</td>
                                        {mayApprove && <td><LinuxAccountText entry={linuxAccounts[user.id]} /></td>}
                                        <td>{user.group_name || 'N/A'}</td>
                                        <td>{user.job_position || '—'}</td>
                                        <td>{rolesLabel(user)}</td>
                                        <td>{formatDate(user.created_at)}</td>
                                        <td>
                                            {actions((
                                                <>
                                                    {canMergeUsers && canBeMerged(user) && (
                                                        <button type="button" className="mff-btn mff-btn-small" onClick={() => openMerge(user)}
                                                            title="Approve this registration by merging it into an existing no-login record">
                                                            Approve &amp; merge…
                                                        </button>
                                                    )}
                                                    {canEditUsers && (
                                                        <>
                                                            {!(isMatched(user) && user.merge_target_id) && <button
                                                                type="button"
                                                                className="mff-btn mff-btn-small mff-btn-primary"
                                                                onClick={() => handleApproveUser(user.id)}
                                                                disabled={checkingApproval === user.id}
                                                            >
                                                                Approve
                                                            </button>}
                                                            <button type="button" className="mff-btn mff-btn-small" onClick={() => handleRejectUser(user.id)}>Reject</button>
                                                            {!isMatched(user) && editButton(user)}
                                                        </>
                                                    )}
                                                    {deleteButton(user)}
                                                </>
                                            ))}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <div style={{ marginBottom: '30px' }}>
                <h3>Active Users</h3>
                <div className="mff-table-wrap">
                    <table className="mff-table">
                        <thead>
                            <tr>
                                <SortHeader table={activeTable} column="id">ID</SortHeader>
                                <SortHeader table={activeTable} column="username">Username</SortHeader>
                                <SortHeader table={activeTable} column="name">Name</SortHeader>
                                <SortHeader table={activeTable} column="email">Email</SortHeader>
                                <SortHeader table={activeTable} column="group">Group</SortHeader>
                                <SortHeader table={activeTable} column="jobPosition">Job position</SortHeader>
                                <SortHeader table={activeTable} column="role">Role</SortHeader>
                                <SortHeader table={activeTable} column="lastLogin">Last Login</SortHeader>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {foundActive.length === 0 ? (
                                <tr>
                                    <td colSpan="9" style={{ textAlign: 'center' }}>{searching && activeUsers.length > 0 ? 'No active users match the search' : 'No active users'}</td>
                                </tr>
                            ) : (
                                activeTable.rows.map(user => (
                                    <tr key={user.id}>
                                        <td className="mff-muted">{user.id}</td>
                                        <td>{user.username}<TypeBadge user={user} /></td>
                                        <td>{user.first_name} {user.last_name}</td>
                                        <td>{user.email}</td>
                                        <td>{user.group_name || 'N/A'}</td>
                                        <td>{user.job_position || '—'}</td>
                                        <td>{rolesLabel(user)}</td>
                                        <td>{formatDate(user.last_login, 'Never')}</td>
                                        <td>
                                            {actions((
                                                <>
                                                    {canEditUsers && (
                                                        <>
                                                            {editButton(user)}
                                                            <button type="button" className="mff-btn mff-btn-small" onClick={() => handleArchiveUser(user.id)}>Make inactive</button>
                                                        </>
                                                    )}
                                                    {deleteButton(user)}
                                                </>
                                            ))}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <div>
                <h3>Inactive Users</h3>
                <div className="mff-table-wrap">
                    <table className="mff-table">
                        <thead>
                            <tr>
                                <SortHeader table={inactiveTable} column="id">ID</SortHeader>
                                <SortHeader table={inactiveTable} column="username">Username</SortHeader>
                                <SortHeader table={inactiveTable} column="name">Name</SortHeader>
                                <SortHeader table={inactiveTable} column="email">Email</SortHeader>
                                <SortHeader table={inactiveTable} column="group">Group</SortHeader>
                                <SortHeader table={inactiveTable} column="jobPosition">Job position</SortHeader>
                                <SortHeader table={inactiveTable} column="role">Role</SortHeader>
                                <SortHeader table={inactiveTable} column="lastLogin">Last Login</SortHeader>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            {foundInactive.length === 0 ? (
                                <tr>
                                    <td colSpan="9" style={{ textAlign: 'center' }}>{searching && archivedUsers.length > 0 ? 'No inactive users match the search' : 'No inactive users'}</td>
                                </tr>
                            ) : (
                                inactiveTable.rows.map(user => (
                                    <tr key={user.id}>
                                        <td className="mff-muted">{user.id}</td>
                                        <td>{user.username}<TypeBadge user={user} /></td>
                                        <td>{user.first_name} {user.last_name}</td>
                                        <td>{user.email}</td>
                                        <td>{user.group_name || 'N/A'}</td>
                                        <td>{user.job_position || '—'}</td>
                                        <td>{rolesLabel(user)}</td>
                                        <td>{formatDate(user.last_login, 'Never')}</td>
                                        <td>
                                            {actions((
                                                <>
                                                    {canMergeUsers && canBeMerged(user) && (
                                                        <button type="button" className="mff-btn mff-btn-small" onClick={() => openMerge(user)}
                                                            title="This account never logged in: merge it into an existing no-login record">
                                                            Merge into record…
                                                        </button>
                                                    )}
                                                    {canEditUsers && (
                                                        <>
                                                            {editButton(user)}
                                                            <button type="button" className="mff-btn mff-btn-small mff-btn-primary" onClick={() => handleActivateUser(user.id)}>Activate</button>
                                                        </>
                                                    )}
                                                    {deleteButton(user)}
                                                </>
                                            ))}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {canMergeUsers && <BlockedUserNames onChanged={() => setBlockedVersion((v) => v + 1)} />}
            {canMergeUsers && <MergeLog open={mergeLogOpen === true} onToggle={setMergeLogOpen} version={logVersion} />}

            {/* Everything that is added or edited here opens over the list, never in its place. */}
            {approval && canMergeUsers && (
                <ApprovalPanel
                    key={approval.userId}
                    user={allUsers.find((u) => u.id === approval.userId)}
                    state={approval}
                    onChange={setApproval}
                    onClose={() => { resetApproval(); fetchUsers(true); }}
                    onDone={(message) => { resetApproval(); setMergedMessage(message); fetchUsers(true); }}
                />
            )}
            {merging && canMergeUsers && (
                <MergeAccounts
                    key={merging.sourceId}
                    state={merging}
                    onChange={setMerging}
                    onClose={() => { resetMerging(); fetchUsers(true); }}
                    onMerged={(message, projectLeft) => {
                        resetMerging();
                        setMergedMessage(message);
                        setLogVersion((v) => v + 1);
                        // the merge is done but its project step failed: keep the choice and offer it again
                        if (projectLeft) setApproval({ ...projectLeft, approved: true });
                        fetchUsers(true);
                    }}
                />
            )}
            {editingUser && canEditUsers && (
                <Dialog
                    title="Edit User"
                    width={820}
                    onClose={handleCancelEdit}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={handleCancelEdit}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleSaveUser}>Save Changes</button>
                        </>
                    )}
                >
                    <form onSubmit={(e) => e.preventDefault()}>
                        <div className="mff-form-grid">
                            <Row name="username" label="Username">
                                <input id="ue-username" className="mff-input mff-input-block" type="text" name="username" value={editForm.username} onChange={handleFormChange} />
                            </Row>
                            <Row name="status" label="Status">
                                <select id="ue-status" className="mff-input mff-input-block" name="status" value={editForm.status} onChange={handleFormChange}>
                                    <option value="active">Active</option>
                                    <option value="inactive">Inactive</option>
                                </select>
                            </Row>
                            <Row name="account_type" label="Account type">
                                <select id="ue-account_type" className="mff-input mff-input-block" name="account_type" value={editForm.account_type} onChange={handleFormChange}>
                                    <option value="standard">Standard (can log in)</option>
                                    <option value="no_login">No login (contact / record only)</option>
                                </select>
                                {editForm.originalAccountType === 'standard' && editForm.account_type === 'no_login' && (
                                    <div className="mff-meta mff-warn-text">
                                        Making this a no-login account removes its password and MFA and signs it out everywhere.
                                    </div>
                                )}
                            </Row>
                            {editForm.originalAccountType === 'no_login' && editForm.account_type === 'standard' && (
                                <Row name="password" label="New password (required to allow login)">
                                    <input id="ue-password" className="mff-input mff-input-block" type="password" name="password" autoComplete="new-password" value={editForm.password} onChange={handleFormChange} />
                                    <div className="mff-meta">At least 8 characters with an upper-case letter, a lower-case letter and a number.</div>
                                </Row>
                            )}
                            <Row name="first_name" label="First Name">
                                <input id="ue-first_name" className="mff-input mff-input-block" type="text" name="first_name" value={editForm.first_name} onChange={handleFormChange} />
                            </Row>
                            <Row name="last_name" label="Last Name">
                                <input id="ue-last_name" className="mff-input mff-input-block" type="text" name="last_name" value={editForm.last_name} onChange={handleFormChange} />
                            </Row>
                            <Row name="email" label="Email">
                                <input id="ue-email" className="mff-input mff-input-block" type="email" name="email" value={editForm.email} onChange={handleFormChange} />
                            </Row>
                            <Row name="group_id" label="Group">
                                <select id="ue-group_id" className="mff-input mff-input-block" name="group_id" value={editForm.group_id} onChange={handleFormChange}>
                                    <option value="">No Group</option>
                                    {groups.map(group => (
                                        <option key={group.id} value={group.id}>{group.group_name}</option>
                                    ))}
                                </select>
                            </Row>
                            <Row name="job_position_id" label="Job position">
                                <select id="ue-job_position_id" className="mff-input mff-input-block" name="job_position_id" value={editForm.job_position_id} onChange={handleFormChange}>
                                    <option value="">Not set</option>
                                    {jobPositions.map(jp => (
                                        <option key={jp.id} value={jp.id}>{jp.name}</option>
                                    ))}
                                </select>
                            </Row>
                            <Row name="role" label="Role">
                                <select id="ue-role" className="mff-input mff-input-block" name="role" value={editForm.role} onChange={handleFormChange}>
                                    {editForm.role === '' && <option value="">(no role saved - choose one)</option>}
                                    {editForm.role && !['facility_user', 'facility_staff', 'facility_manager', 'facility_superuser', 'administrator', 'developer'].includes(editForm.role) && <option value={editForm.role}>{editForm.role}</option>}
                                    {editForm.role === 'administrator' && !hasRole(['developer', 'administrator']) && <option value="administrator">Administrator</option>}
                                    {editForm.role === 'developer' && !hasRole(['developer']) && <option value="developer">Developer</option>}
                                    <option value="facility_user">Facility User</option>
                                    <option value="facility_staff">Facility Staff</option>
                                    <option value="facility_manager">Facility Manager</option>
                                    <option value="facility_superuser">Facility Superuser</option>
                                    {hasRole(['developer', 'administrator']) && (
                                        <option value="administrator">Administrator</option>
                                    )}
                                    {hasRole(['developer']) && (
                                        <option value="developer">Developer</option>
                                    )}
                                </select>
                                {editForm.originalRoles && editForm.originalRoles.length > 1 && (
                                    <div className="mff-meta mff-warn-text">
                                        This user holds several roles ({editForm.originalRoles.join(', ')}). Leave the role unchanged to keep them all; choosing another replaces them with that one.
                                    </div>
                                )}
                            </Row>
                            {PROFILE_FIELDS.map(([name, label, type]) => (
                                <Row key={name} name={name} label={label}>
                                    <input id={`ue-${name}`} className="mff-input mff-input-block" type={type || 'text'} name={name} value={editForm[name]} onChange={handleFormChange} />
                                </Row>
                            ))}
                        </div>
                        {/* Inside the dialog: the form is long, and a message at the top of the page would be out of sight. */}
                        {error && <div role="alert" className="mff-error">{error}</div>}
                    </form>
                </Dialog>
            )}
            {creatingNoLogin && mayCreateNoLogin && (
                <CreateNoLoginUser
                    users={allUsers}
                    groups={groups}
                    jobPositions={jobPositions}
                    onCancel={() => setCreatingNoLogin(false)}
                    onCreated={() => { setCreatingNoLogin(false); fetchUsers(true); }}
                />
            )}
        </div>
    );
}

export default UsersManagement;
