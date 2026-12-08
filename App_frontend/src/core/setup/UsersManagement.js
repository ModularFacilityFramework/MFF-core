import React, { useState, useEffect } from 'react';
import { formatDate } from '../dates';
import api from '../api/client';
import CreateNoLoginUser from './CreateNoLoginUser';
import MergeAccounts, { MergeLog } from './MergeAccounts';
import BlockedUserNames from './BlockedUserNames';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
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
        title={isNoLogin(user) ? 'No-login account: a contact/record that cannot log in' : 'Standard account: can log in when active'}
        style={{ marginLeft: '6px', padding: '1px 6px', borderRadius: '8px', fontSize: '11px', background: isNoLogin(user) ? 'var(--line)' : '#e6f0ff', color: 'var(--ink-muted)' }}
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
const mergeButton = { marginRight: '5px', padding: '5px 10px', backgroundColor: 'var(--brand)', color: 'white', border: 'none' };
// What is really stored: the first role's name, or '' when the user has none.
// What each sortable column of the user tables sorts by (the raw values, not the formatted cell text).
const text = (value) => ({ value, type: 'text' });
const USER_COLUMNS = {
    id: { value: (u) => u.id, type: 'number' },
    username: text(shownUsername),
    name: text((u) => `${u.first_name || ''} ${u.last_name || ''}`),
    email: text(shownEmail),
    group: text((u) => u.group_name),
    jobPosition: text((u) => u.job_position),
    role: text((u) => (u.roles || []).map((r) => r.role)),
    registered: { value: (u) => u.created_at, type: 'date' },
    lastLogin: { value: (u) => u.last_login, type: 'date' },
    storage: (u) => !!u.workspace_storage_enabled
};
const storedRoleOf = (user) => (user.roles && user.roles[0] && user.roles[0].role) || '';
// For the lists: every stored role, or an honest "(no role)" - never a guess.
const rolesLabel = (user) => ((user.roles || []).map(r => r.role).join(', ')) || '(no role)';

// The search box: the typed letters anywhere in the user name, first or last name (or both together), e-mail, group or
// role, whatever the capitals. A role is found as stored ("facility_staff") or in words ("facility staff").
export function matchesUserSearch(user, search) {
    const needle = String(search || '').trim().toLowerCase();
    if (!needle) return true;
    const roles = (user.roles || []).map((r) => String(r.role || ''));
    return [
        shownUsername(user), user.first_name, user.last_name, `${user.first_name || ''} ${user.last_name || ''}`,
        shownEmail(user), user.group_name, ...roles, ...roles.map((role) => role.replace(/_/g, ' '))
    ].some((value) => String(value || '').toLowerCase().includes(needle));
}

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
    // One search box narrows all three tables; only what is shown changes.
    const [search, setSearch] = usePageState('core.users.search', '', (saved) => typeof saved === 'string');
    const found = (list) => list.filter((user) => matchesUserSearch(user, search));
    const foundPending = found(pendingUsers);
    const foundActive = found(activeUsers);
    const foundInactive = found(archivedUsers);
    const totalUsers = pendingUsers.length + activeUsers.length + archivedUsers.length;
    const shownUsers = foundPending.length + foundActive.length + foundInactive.length;
    const searching = search.trim() !== '';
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
        const all = [...pendingUsers, ...activeUsers, ...archivedUsers];
        if (all.length > 0 && !all.some((u) => u.id === savedForm.id)) { resetSavedForm(); setEditPassword(''); }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    // ... and so is a remembered merge screen whose registration was settled since.
    useEffect(() => {
        if (loading || !merging) return;
        const all = [...pendingUsers, ...activeUsers, ...archivedUsers];
        if (all.length > 0 && !all.some((u) => u.id === merging.sourceId && canBeMerged(u))) resetMerging();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    // ... and a remembered approval of a registration that someone else has settled since (not one that only has its
    // project step left).
    useEffect(() => {
        if (loading || !approval || approval.approved) return;
        const all = [...pendingUsers, ...activeUsers, ...archivedUsers];
        if (all.length > 0 && !pendingUsers.some((u) => u.id === approval.userId)) resetApproval();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, pendingUsers, activeUsers, archivedUsers]);

    const fetchUsers = async (forceRefresh = false) => {
        setLoading(true);
        try {
            const res = await api.get('/users', forceRefresh ? { cache: false } : { cache: true, ttl: 30000 });
            const users = res.data?.users || res.data?.items || res.data || [];

            const { pending, active, inactive: archived } = classifyUsers(users);

            setPendingUsers(pending);
            setActiveUsers(active);
            setArchivedUsers(archived);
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
            if (renaming && was !== undefined && !window.confirm(`Change the user name from ${was} to ${wanted}? They will sign in with the new name.`)) return;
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

    const handleToggleWorkspaceStorage = async (userId, currentValue) => {
        try {
            await api.put(`/users/${userId}/workspace-storage`, { enabled: !currentValue });
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to update workspace storage access. Please try again.');
            console.error('Error updating workspace storage access:', err);
        }
    };

    // The job position set straight from the row (the Edit form can set it too). '' clears it.
    const handleSetJobPosition = async (userId, jobPositionId) => {
        setError('');
        try {
            await api.put(`/users/${userId}`, { job_position_id: jobPositionId === '' ? null : Number(jobPositionId) });
            fetchUsers(true);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to update the job position. Please try again.');
            console.error('Error updating job position:', err);
        }
    };

    const handleDeleteUser = async (userId, username) => {
        if (!window.confirm(`Are you sure you want to delete user ${username}? This action cannot be undone.`)) {
            return;
        }

        try {
            await api.delete(`/users/${userId}`);
            // Force refresh without cache
            setLoading(true);
            const res = await api.get('/users', { cache: false });
            const users = res.data?.users || res.data?.items || res.data || [];

            const { pending, active, inactive: archived } = classifyUsers(users);

            setPendingUsers(pending);
            setActiveUsers(active);
            setArchivedUsers(archived);
            setLoading(false);
        } catch (err) {
            setError(err.response?.data?.message || 'Failed to delete user. Please try again.');
            console.error('Error deleting user:', err);
            setLoading(false);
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

    // Job position cell: a select for those who may edit users, plain text ("—" when none) for the rest.
    const jobPositionCell = (user) => (
        <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
            {canEditUsers && !isMatched(user) ? (
                <select
                    value={user.job_position_id || ''}
                    onChange={(e) => handleSetJobPosition(user.id, e.target.value)}
                    aria-label={`Job position of ${shownUsername(user)}`}
                    style={{ maxWidth: '170px', padding: '3px' }}
                >
                    <option value="">—</option>
                    {jobPositions.map(jp => <option key={jp.id} value={jp.id}>{jp.name}</option>)}
                </select>
            ) : (user.job_position || '—')}
        </td>
    );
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
        return <div style={{ textAlign: 'center', padding: '20px' }}>Loading user data...</div>;
    }

    if (approval && canMergeUsers) {
        return (
            <ApprovalPanel
                key={approval.userId}
                user={[...pendingUsers, ...activeUsers, ...archivedUsers].find((u) => u.id === approval.userId)}
                state={approval}
                onChange={setApproval}
                onClose={() => { resetApproval(); fetchUsers(true); }}
                onDone={(message) => { resetApproval(); setMergedMessage(message); fetchUsers(true); }}
            />
        );
    }

    if (merging && canMergeUsers) {
        return (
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
        );
    }

    if (editingUser) {
        return (
            <div style={{ padding: '20px' }}>
                <h2>Edit User</h2>

                <form>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px' }}>
                        <div>
                            <label>Username:</label>
                            <input
                                type="text"
                                name="username"
                                value={editForm.username}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Status:</label>
                            <select
                                name="status"
                                value={editForm.status}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            >
                                <option value="active">Active</option>
                                <option value="inactive">Inactive</option>
                            </select>
                        </div>
                        <div>
                            <label>Account type:</label>
                            <select
                                name="account_type"
                                value={editForm.account_type}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            >
                                <option value="standard">Standard (can log in)</option>
                                <option value="no_login">No login (contact / record only)</option>
                            </select>
                            {editForm.originalAccountType === 'standard' && editForm.account_type === 'no_login' && (
                                <div style={{ fontSize: '12px', color: '#856404', marginBottom: '10px' }}>
                                    Making this a no-login account removes its password and MFA and signs it out everywhere.
                                </div>
                            )}
                        </div>
                        {editForm.originalAccountType === 'no_login' && editForm.account_type === 'standard' && (
                            <div>
                                <label>New password (required to allow login):</label>
                                <input
                                    type="password"
                                    name="password"
                                    autoComplete="new-password"
                                    value={editForm.password}
                                    onChange={handleFormChange}
                                    style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                                />
                                <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>At least 8 characters with an upper-case letter, a lower-case letter and a number.</div>
                            </div>
                        )}
                        <div>
                            <label>First Name:</label>
                            <input
                                type="text"
                                name="first_name"
                                value={editForm.first_name}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Last Name:</label>
                            <input
                                type="text"
                                name="last_name"
                                value={editForm.last_name}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Email:</label>
                            <input
                                type="email"
                                name="email"
                                value={editForm.email}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Group:</label>
                            <select
                                name="group_id"
                                value={editForm.group_id}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            >
                                <option value="">No Group</option>
                                {groups.map(group => (
                                    <option key={group.id} value={group.id}>{group.group_name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label>Job position:</label>
                            <select
                                name="job_position_id"
                                value={editForm.job_position_id}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            >
                                <option value="">Not set</option>
                                {jobPositions.map(jp => (
                                    <option key={jp.id} value={jp.id}>{jp.name}</option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label>Role:</label>
                            <select
                                name="role"
                                value={editForm.role}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            >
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
                                <div style={{ fontSize: '12px', color: '#856404', marginBottom: '10px' }}>
                                    This user holds several roles ({editForm.originalRoles.join(', ')}). Leave the role unchanged to keep them all; choosing another replaces them with that one.
                                </div>
                            )}
                        </div>
                        <div>
                            <label>University:</label>
                            <input
                                type="text"
                                name="university"
                                value={editForm.university}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Company:</label>
                            <input
                                type="text"
                                name="company"
                                value={editForm.company}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Faculty:</label>
                            <input
                                type="text"
                                name="faculty"
                                value={editForm.faculty}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Institute:</label>
                            <input
                                type="text"
                                name="institute"
                                value={editForm.institute}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Building:</label>
                            <input
                                type="text"
                                name="building"
                                value={editForm.building}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Room:</label>
                            <input
                                type="text"
                                name="room"
                                value={editForm.room}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Phone Number:</label>
                            <input
                                type="text"
                                name="phone_number"
                                value={editForm.phone_number}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Profile Link:</label>
                            <input
                                type="url"
                                name="profile_link"
                                value={editForm.profile_link}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>LinkedIn Link:</label>
                            <input
                                type="url"
                                name="linkedin_link"
                                value={editForm.linkedin_link}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                        <div>
                            <label>Group Website:</label>
                            <input
                                type="url"
                                name="group_website"
                                value={editForm.group_website}
                                onChange={handleFormChange}
                                style={{ width: '100%', padding: '8px', marginBottom: '10px' }}
                            />
                        </div>
                    </div>

                    {/* Beside the button: the form is long, and a message at its top would be out of sight. */}
                    {error && <div role="alert" style={{ color: 'red', marginTop: '15px' }}>{error}</div>}
                    <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                        <button
                            type="button"
                            onClick={handleCancelEdit}
                            style={{ padding: '10px 20px' }}
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleSaveUser}
                            style={{ padding: '10px 20px', backgroundColor: 'var(--brand)', color: 'white', border: 'none' }}
                        >
                            Save Changes
                        </button>
                    </div>
                </form>
            </div>
        );
    }

    if (creatingNoLogin) {
        return (
            <CreateNoLoginUser
                users={[...pendingUsers, ...activeUsers, ...archivedUsers]}
                groups={groups}
                jobPositions={jobPositions}
                onCancel={() => setCreatingNoLogin(false)}
                onCreated={() => { setCreatingNoLogin(false); fetchUsers(true); }}
            />
        );
    }

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
                <h2>User Management<HelpIcon module="core" page="users" /></h2>
                {hasRole(['developer', 'administrator']) && <button
                    type="button"
                    onClick={() => setCreatingNoLogin(true)}
                    title="Add a person who has no login: a PhD student, supervisor or PI. No password, no email is sent."
                    style={{ padding: '8px 14px', backgroundColor: '#28a745', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                    + Create No-Login User
                </button>}
            </div>
            {error && <div style={{ color: 'red', marginBottom: '15px' }}>{error}</div>}
            {mergedMessage && <div role="status" style={{ color: 'green', marginBottom: '15px' }}>{mergedMessage}</div>}
            {canMergeUsers && <ProjectCreationSetting />}

            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                <HelpTip module="core" tab="users" tipKey="user-search">Search</HelpTip>
                <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    aria-label="Search users"
                    placeholder="Name, user name, e-mail, group or role…"
                    style={{ width: '320px', maxWidth: '100%', padding: '6px' }}
                />
                <span role="status" style={{ color: 'var(--ink-muted)' }}>{shownUsers} of {totalUsers} users</span>
            </div>

            <div style={{ marginBottom: '30px' }}>
                <h3>Pending Approval</h3>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={pendingTable} column="id" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>ID</SortHeader>
                            <SortHeader table={pendingTable} column="username" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Username</SortHeader>
                            <SortHeader table={pendingTable} column="name" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Name</SortHeader>
                            <SortHeader table={pendingTable} column="email" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Email</SortHeader>
                            {mayApprove && <SortHeader table={pendingTable} column="linuxAccount" label="Linux account" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}><HelpTip module="core" tab="users" tipKey="linux-account">Linux account</HelpTip></SortHeader>}
                            <SortHeader table={pendingTable} column="group" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Group</SortHeader>
                            <SortHeader table={pendingTable} column="jobPosition" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Job position</SortHeader>
                            <SortHeader table={pendingTable} column="role" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Requested Role</SortHeader>
                            <SortHeader table={pendingTable} column="registered" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Date Registered</SortHeader>
                            <SortHeader table={pendingTable} column="storage" label="Server Storage" style={{ textAlign: 'center', padding: '8px', borderBottom: '1px solid var(--line)' }}><HelpTip module="core" tab="users" tipKey="server-storage">Server Storage</HelpTip></SortHeader>
                            <th style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {foundPending.length === 0 ? (
                            <tr>
                                <td colSpan={mayApprove ? 11 : 10} style={{ textAlign: 'center', padding: '8px' }}>{searching && pendingUsers.length > 0 ? 'No pending users match the search' : 'No pending users'}</td>
                            </tr>
                        ) : (
                            pendingTable.rows.map(user => (
                                <tr key={user.id}>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>{user.id}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{shownUsername(user)}<TypeBadge user={user} />
                                        {isMatched(user) && (
                                            <div style={{ fontSize: '12px', color: 'var(--brand-dark)' }}>
                                                {user.merge_target_id ? `Matches no-login record #${user.merge_target_id} (${user.merge_target_username})` : 'The record it matched has been deleted'}
                                                {user.merge_target_id && !canMergeUsers ? ' - an administrator has to merge it' : ''}
                                            </div>
                                        )}
                                    </td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.first_name} {user.last_name}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{shownEmail(user)}</td>
                                    {mayApprove && <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}><LinuxAccountText entry={linuxAccounts[user.id]} /></td>}
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.group_name || 'N/A'}</td>
                                    {jobPositionCell(user)}
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{rolesLabel(user)}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{formatDate(user.created_at)}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', textAlign: 'center' }}>
                                        <input
                                            type="checkbox"
                                            checked={!!user.workspace_storage_enabled}
                                            disabled={!canEditUsers}
                                            onChange={() => handleToggleWorkspaceStorage(user.id, user.workspace_storage_enabled)}
                                        />
                                    </td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                        {canMergeUsers && canBeMerged(user) && (
                                            <button onClick={() => openMerge(user)} style={mergeButton}
                                                title="Approve this registration by merging it into an existing no-login record">
                                                Approve &amp; merge…
                                            </button>
                                        )}
                                        {canEditUsers && (
                                            <>
                                                {!(isMatched(user) && user.merge_target_id) && <button
                                                    onClick={() => handleApproveUser(user.id)}
                                                    disabled={checkingApproval === user.id}
                                                    style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: 'green', color: 'white', border: 'none' }}
                                                >
                                                    Approve
                                                </button>}
                                                <button
                                                    onClick={() => handleRejectUser(user.id)}
                                                    style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: 'var(--ink-muted)', color: 'white', border: 'none' }}
                                                >
                                                    Reject
                                                </button>
                                                {!isMatched(user) && <button
                                                    onClick={() => handleEdit(user)}
                                                    style={{ marginRight: '5px', padding: '5px 10px' }}
                                                >
                                                    Edit
                                                </button>}
                                            </>
                                        )}
                                        {canDeleteUsers && (
                                            <button
                                                onClick={() => handleDeleteUser(user.id, shownUsername(user))}
                                                style={{ padding: '5px 10px', backgroundColor: '#cc0000', color: 'white', border: 'none' }}
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            <div style={{ marginBottom: '30px' }}>
                <h3>Active Users</h3>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={activeTable} column="id" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>ID</SortHeader>
                            <SortHeader table={activeTable} column="username" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Username</SortHeader>
                            <SortHeader table={activeTable} column="name" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Name</SortHeader>
                            <SortHeader table={activeTable} column="email" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Email</SortHeader>
                            <SortHeader table={activeTable} column="group" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Group</SortHeader>
                            <SortHeader table={activeTable} column="jobPosition" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Job position</SortHeader>
                            <SortHeader table={activeTable} column="role" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Role</SortHeader>
                            <SortHeader table={activeTable} column="lastLogin" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Last Login</SortHeader>
                            <SortHeader table={activeTable} column="storage" label="Server Storage" style={{ textAlign: 'center', padding: '8px', borderBottom: '1px solid var(--line)' }}><HelpTip module="core" tab="users" tipKey="server-storage">Server Storage</HelpTip></SortHeader>
                            <th style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {foundActive.length === 0 ? (
                            <tr>
                                <td colSpan="10" style={{ textAlign: 'center', padding: '8px' }}>{searching && activeUsers.length > 0 ? 'No active users match the search' : 'No active users'}</td>
                            </tr>
                        ) : (
                            activeTable.rows.map(user => (
                                <tr key={user.id}>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>{user.id}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.username}<TypeBadge user={user} /></td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.first_name} {user.last_name}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.email}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.group_name || 'N/A'}</td>
                                    {jobPositionCell(user)}
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{rolesLabel(user)}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{formatDate(user.last_login, 'Never')}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', textAlign: 'center' }}>
                                        <input
                                            type="checkbox"
                                            checked={!!user.workspace_storage_enabled}
                                            disabled={!canEditUsers}
                                            onChange={() => handleToggleWorkspaceStorage(user.id, user.workspace_storage_enabled)}
                                        />
                                    </td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                        {canEditUsers && (
                                            <>
                                                <button
                                                    onClick={() => handleEdit(user)}
                                                    style={{ marginRight: '5px', padding: '5px 10px' }}
                                                >
                                                    Edit
                                                </button>
                                                <button
                                                    onClick={() => handleArchiveUser(user.id)}
                                                    style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: 'var(--ink-muted)', color: 'white', border: 'none' }}
                                                >
                                                    Make inactive
                                                </button>
                                            </>
                                        )}
                                        {canDeleteUsers && (
                                            <button
                                                onClick={() => handleDeleteUser(user.id, user.username)}
                                                style={{ padding: '5px 10px', backgroundColor: '#cc0000', color: 'white', border: 'none' }}
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            <div>
                <h3>Inactive Users</h3>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={inactiveTable} column="id" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>ID</SortHeader>
                            <SortHeader table={inactiveTable} column="username" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Username</SortHeader>
                            <SortHeader table={inactiveTable} column="name" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Name</SortHeader>
                            <SortHeader table={inactiveTable} column="email" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Email</SortHeader>
                            <SortHeader table={inactiveTable} column="group" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Group</SortHeader>
                            <SortHeader table={inactiveTable} column="jobPosition" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Job position</SortHeader>
                            <SortHeader table={inactiveTable} column="role" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Role</SortHeader>
                            <SortHeader table={inactiveTable} column="lastLogin" style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Last Login</SortHeader>
                            <SortHeader table={inactiveTable} column="storage" label="Server Storage" style={{ textAlign: 'center', padding: '8px', borderBottom: '1px solid var(--line)' }}><HelpTip module="core" tab="users" tipKey="server-storage">Server Storage</HelpTip></SortHeader>
                            <th style={{ textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {foundInactive.length === 0 ? (
                            <tr>
                                <td colSpan="10" style={{ textAlign: 'center', padding: '8px' }}>{searching && archivedUsers.length > 0 ? 'No inactive users match the search' : 'No inactive users'}</td>
                            </tr>
                        ) : (
                            inactiveTable.rows.map(user => (
                                <tr key={user.id}>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>{user.id}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.username}<TypeBadge user={user} /></td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.first_name} {user.last_name}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.email}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{user.group_name || 'N/A'}</td>
                                    {jobPositionCell(user)}
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{rolesLabel(user)}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>{formatDate(user.last_login, 'Never')}</td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)', textAlign: 'center' }}>
                                        <input
                                            type="checkbox"
                                            checked={!!user.workspace_storage_enabled}
                                            disabled={!canEditUsers}
                                            onChange={() => handleToggleWorkspaceStorage(user.id, user.workspace_storage_enabled)}
                                        />
                                    </td>
                                    <td style={{ padding: '8px', borderBottom: '1px solid var(--line)' }}>
                                        {canMergeUsers && canBeMerged(user) && (
                                            <button onClick={() => openMerge(user)} style={mergeButton}
                                                title="This account never logged in: merge it into an existing no-login record">
                                                Merge into record…
                                            </button>
                                        )}
                                        {canEditUsers && (
                                            <>
                                                <button
                                                    onClick={() => handleEdit(user)}
                                                    style={{ marginRight: '5px', padding: '5px 10px' }}
                                                >
                                                    Edit
                                                </button>
                                                <button
                                                    onClick={() => handleActivateUser(user.id)}
                                                    style={{ marginRight: '5px', padding: '5px 10px', backgroundColor: 'green', color: 'white', border: 'none' }}
                                                >
                                                    Activate
                                                </button>
                                            </>
                                        )}
                                        {canDeleteUsers && (
                                            <button
                                                onClick={() => handleDeleteUser(user.id, user.username)}
                                                style={{ padding: '5px 10px', backgroundColor: '#cc0000', color: 'white', border: 'none' }}
                                            >
                                                Delete
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))
                        )}
                    </tbody>
                </table>
            </div>

            {canMergeUsers && <BlockedUserNames onChanged={() => setBlockedVersion((v) => v + 1)} />}
            {canMergeUsers && <MergeLog open={mergeLogOpen === true} onToggle={setMergeLogOpen} version={logVersion} />}
        </div>
    );
}

export default UsersManagement;
