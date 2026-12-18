import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import SearchBox from '../components/SearchBox';
import { formatDate } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import PeopleBoxes from '../components/PeopleBoxes';

// Users & Groups -> Resources -> Windows computers: who may sign in to each Windows computer. Per computer, the boxes of
// names (components/PeopleBoxes): a small box "Administrators", a big box "Users", and "No access" with every other role,
// group, equipment group and person. What is in the boxes is only a draft (kept per user, marked as unsaved) until "Save
// and apply" is clicked: that saves the boxes and applies them, and the list under them says for each person how it went.
// Nobody has access until they are added; an MFF administrator or developer gets none by being one, and someone in both
// boxes is an administrator.
// A save holds only its own computer: its buttons wait and it says so, the other computers can be used meanwhile.
// Under the boxes: "No longer have access" (taken out of a box, left a group or role, disabled or deleted), each with a
// "Delete from this computer" button. A person with no account on the app server gets one by itself (no login, only for
// their files), and is "Done" only when the computer says it has read their account there. Nothing here ever deletes or
// renames a Linux account, home folder or windows_home.

const REAL = { __realToken: true };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };

export const WINDOWS_STATE_WORDS = { done: 'Done', waiting: 'Waiting', failed: 'Failed', blocked: 'Blocked' };
export const WHY_WORDS = {
    removed: 'Taken out of a box',
    left: 'Left the group or role',
    disabled: 'MFF user disabled',
    deleted: 'MFF user deleted'
};
const LEVEL_WORDS = { admin: 'Administrator', user: 'User' };
const VIA_WORDS = { group: 'a group', equipment: 'an equipment group', role: 'a role' };

// a person list under a computer gets its search box only when it is long (or while it is being searched); the text is
// kept for each computer on its own
const SEARCH_FROM = 8;
const keyOf = (id) => String(id).replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60);

const BOXES = [{ key: 'admins', title: 'Administrators' }, { key: 'users', title: 'Users', main: true }];
// A computer attached to one Lab item has no Users box: its users come from that item's equipment groups.
const ADMIN_ONLY = [{ key: 'admins', title: 'Administrators' }];

const PEOPLE_COLUMNS = {
    name: (p) => p.name,
    login: (p) => p.login,
    level: (p) => LEVEL_WORDS[p.level],
    state: (p) => WINDOWS_STATE_WORDS[p.state]
};
const FORMER_COLUMNS = {
    name: (p) => p.name,
    login: (p) => p.login,
    since: { value: (p) => p.since, type: 'date' },
    why: (p) => WHY_WORDS[p.why] || p.why,
    state: (p) => WINDOWS_STATE_WORDS[p.state]
};

function PeopleTable({ people, computerId }) {
    const rememberAs = `core.resources.windows.people:${keyOf(computerId)}`;
    const search = useSearchedRows(people, { rememberAs, fields: ['name', 'login', (p) => LEVEL_WORDS[p.level], (p) => WINDOWS_STATE_WORDS[p.state], 'reason'] });
    const table = useSortedRows(search.rows, PEOPLE_COLUMNS, { rememberAs: 'core.resources.windows.people' });
    if (!people.length) return <div style={note}>Nobody has access to this computer yet.</div>;
    return (
        <>
        {(people.length > SEARCH_FROM || search.searching) && <SearchBox search={search} placeholder="Search the people" />}
        {!search.rows.length ? <div style={note}>Nobody matches.</div> : (
        <table className="mff-table" style={{ margin: '4px 0' }}>
            <thead>
                <tr>
                    <SortHeader table={table} column="name">Person</SortHeader>
                    <SortHeader table={table} column="login">Login</SortHeader>
                    <SortHeader table={table} column="level">As</SortHeader>
                    <SortHeader table={table} column="state">On the computer</SortHeader>
                </tr>
            </thead>
            <tbody>
                {table.rows.map((p) => (
                    <tr key={p.login}>
                        <td>{p.name}</td>
                        <td>{p.login}</td>
                        <td>{LEVEL_WORDS[p.level]}{p.via !== 'user' && <span style={note}>through {VIA_WORDS[p.via] || `a ${p.via}`}</span>}</td>
                        <td>
                            <strong>{WINDOWS_STATE_WORDS[p.state]}</strong>
                            {p.reason && <span style={note}>{p.reason}</span>}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
        )}
        </>
    );
}

function FormerTable({ computer, busy, onChange }) {
    const search = useSearchedRows(computer.former, { rememberAs: `core.resources.windows.former:${keyOf(computer.id)}`,
        fields: ['name', 'login', (p) => WHY_WORDS[p.why] || p.why, (p) => WINDOWS_STATE_WORDS[p.state], 'reason', (p) => formatDate(p.since)] });
    const table = useSortedRows(search.rows, FORMER_COLUMNS, { rememberAs: 'core.resources.windows.former' });
    if (!computer.former.length) return null;
    const remove = (p) => {
        // permanent: the one thing here that cannot be got back
        if (!window.confirm(`Delete ${p.name} (${p.login}) from ${computer.name} for good? Their Windows account on it is removed. Their Linux account and files are not touched.`)) return;
        onChange(() => api.delete(`/resources/linux/windows/${encodeURIComponent(computer.id)}/people/${encodeURIComponent(p.login)}`, REAL));
    };
    return (
        <div style={{ marginTop: '10px' }}>
            <strong>No longer have access</strong>
            {(computer.former.length > SEARCH_FROM || search.searching) && <SearchBox search={search} placeholder="Search the former people" />}
            {!search.rows.length ? <div style={note}>Nobody matches.</div> : (
            <table className="mff-table" style={{ margin: '4px 0' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name">Person</SortHeader>
                        <SortHeader table={table} column="login">Login</SortHeader>
                        <SortHeader table={table} column="since">Since</SortHeader>
                        <SortHeader table={table} column="why">Why</SortHeader>
                        <SortHeader table={table} column="state">On the computer</SortHeader>
                        <th />
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((p) => (
                        <tr key={p.login}>
                            <td>{p.name}</td>
                            <td>{p.login}</td>
                            <td>{formatDate(p.since)}</td>
                            <td>{WHY_WORDS[p.why] || p.why}</td>
                            <td>
                                <strong>{WINDOWS_STATE_WORDS[p.state]}</strong>
                                {p.reason && <span style={note}>{p.reason}</span>}
                            </td>
                            <td>
                                <button type="button" className="mff-btn mff-btn-danger" disabled={busy || p.deleting} aria-label={`Delete ${p.name} from ${computer.name}`} onClick={() => remove(p)}>
                                    Delete from this computer
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            )}
            <span style={note}>They cannot sign in. Their Windows account is kept, so adding them again brings it back as it was; deleting it cannot be undone.</span>
        </div>
    );
}

// Everyone who can be put in a box, as the Access editor lists them: the roles, the groups that are not archived and the
// active accounts.
function useChoices(roles) {
    const [loaded, setLoaded] = useState({ groups: [], users: [], error: '' });
    useEffect(() => {
        let wanted = true;
        // an older server has no equipment groups: the boxes work without them
        Promise.all([api.get('/groups', REAL), api.get('/users', REAL), api.get('/equipment-groups', REAL).catch(() => null)])
            .then(([groups, users, equipment]) => {
                if (!wanted) return;
                const groupList = Array.isArray(groups.data) ? groups.data : [];
                const userList = Array.isArray(users.data) ? users.data : (users.data?.users || []);
                setLoaded({
                    groups: [
                        ...groupList.filter((g) => !g.archived_at).map((g) => ({ type: 'group', id: Number(g.id), name: g.group_name })),
                        ...(equipment?.data?.groups || []).filter((g) => !g.archived).map((g) => ({ type: 'equipment', id: Number(g.id), name: g.name }))
                    ],
                    users: sortUsersByName(userList.filter((u) => u.status === 'active')).map((u) => ({ type: 'user', id: Number(u.id), name: userOptionLabel(u) })),
                    error: ''
                });
            })
            .catch((err) => { if (wanted) setLoaded({ groups: [], users: [], error: err.response?.data?.message || 'Could not load the people and groups.' }); });
        return () => { wanted = false; };
    }, []);
    return {
        all: [...(roles || []).map((r) => ({ type: 'role', id: Number(r.id), name: r.name })), ...loaded.groups, ...loaded.users],
        error: loaded.error
    };
}

function Computer({ computer, choices, saving, answer, onChange }) {
    const fromEquipment = computer.equipment || null;
    const busy = saving || !!computer.saving;     // asked from here, or said by the server (after a reload)
    const send = (list) => list.map(({ type, id }) => ({ type, id }));
    const apply = async (boxes) => {
        let sent = false;
        await onChange(async () => {
            const res = await api.put(`/resources/linux/windows/${encodeURIComponent(computer.id)}/access`,
                { admins: send(boxes.admins), users: send(boxes.users || computer.boxes.users) }, REAL);
            sent = true;
            return res;
        });
        return sent;
    };
    return (
        <section aria-label={computer.name} style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '10px 12px', marginBottom: '16px' }}>
            <h3 style={{ margin: '0 0 6px' }}>{computer.name}</h3>
            {computer.reason && <div style={note}>{computer.state === 'ready' ? computer.reason : `State: ${computer.state}. ${computer.reason}`}</div>}
            {fromEquipment && (
                <div style={{ margin: '4px 0 8px' }}>
                    <div>Users come from {fromEquipment.name} (groups: {fromEquipment.groups.length ? fromEquipment.groups.join(', ') : 'none'})</div>
                    <div style={note}>{fromEquipment.users.length ? fromEquipment.users.join(', ') : 'Nobody is in these groups yet.'}</div>
                </div>
            )}
            <PeopleBoxes boxes={fromEquipment ? ADMIN_ONLY : BOXES} outTitle="No access" outEmpty="Everyone is already granted" choices={choices}
                saved={fromEquipment ? { admins: computer.boxes.admins } : { admins: computer.boxes.admins, users: computer.boxes.users }} onSave={apply}
                rememberAs={`core.resources.windows.draft${fromEquipment ? '-admins' : ''}:${computer.id}`} busy={busy}
                saveLabel="Save and apply" busyLabel="Saving and applying…"
                busyText={`${computer.name} is being saved: this can take a minute. The other computers can be used meanwhile.`}
                unsavedText={`Unsaved changes: nothing has been sent to ${computer.name} yet.`}
                note={fromEquipment ? 'Click a name under No access to make an administrator.' : 'Click a name under No access to add it to Users; drag it to Administrators to make an administrator.'}>
                {answer && !busy && (
                    <div role={answer.failed ? 'alert' : 'status'} style={{ marginBottom: '8px', ...(answer.failed ? { color: 'var(--danger)' } : {}) }}>{answer.text}</div>
                )}
                <span style={note}>{fromEquipment ? 'Someone who is in the equipment groups and also an administrator is an administrator. An MFF administrator or developer has no access here unless added. Somebody who joins or leaves one of these groups, or when a group is archived, gains or loses access without another save.' : 'Someone in both boxes is an administrator. An MFF administrator or developer has no access here unless added. Somebody who joins or leaves a group, equipment group or role in a box gains or loses access without another save.'}</span>
            </PeopleBoxes>
            <PeopleTable people={computer.people} computerId={computer.id} />
            {computer.notAllowed.map((p) => <div key={p.name} style={note}>Cannot sign in: {p.name} - {p.reason}</div>)}
            <FormerTable computer={computer} busy={busy} onChange={onChange} />
        </section>
    );
}

export default function WindowsComputers({ linux, saving = {}, answers = {}, onChange }) {
    const computers = (linux && linux.windows && linux.windows.computers) || [];
    const { all: choices, error } = useChoices(linux && linux.windows && linux.windows.roles);
    return (
        <div>
            <h3 style={{ margin: '0 0 8px' }}><HelpTip module="core" tab="resources" tipKey="windows-computers">Windows computers</HelpTip></h3>
            {!computers.length && <div>No Windows computer is listed yet. The computers come from Fleet: add one there.</div>}
            {error && <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}
            {computers.map((c) => (
                <Computer key={c.id} computer={c} choices={choices} saving={!!saving[c.id]} answer={answers[c.id]}
                    onChange={(what) => onChange(c.id, what)} />
            ))}
        </div>
    );
}
