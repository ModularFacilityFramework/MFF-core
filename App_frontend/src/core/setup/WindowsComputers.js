import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { getPageState } from '../pageState';
import { formatDate } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import ChipArea, { GREEN, RED } from './access/ChipArea';
import ShareDialog from '../components/ShareDialog';

// Users & Groups -> Resources -> Windows computers: who may sign in to each Windows computer. Per computer, "Administrators"
// and "Users": people, groups and equipment groups are added and removed in each as in sharing (components/ShareDialog);
// roles are chips (access/ChipArea), clicked or dragged between the two role boxes and "Roles with no access". What is
// chosen is only a draft (kept per user, marked as unsaved) until "Save and apply" is clicked: that saves and applies it,
// and the list under it says for each person how it went. Adding to one list takes out of the other.
// Nobody has access until they are added; an MFF administrator or developer gets none by being one, and someone in both
// lists is an administrator.
// A save holds only its own computer: its buttons wait and it says so, the other computers can be used meanwhile.
// Under the boxes: "No longer have access" (taken out of a box, left a group or role, disabled or deleted), each with a
// "Delete from this computer" button. A person with no account on the app server gets one by itself (no login, only for
// their files), and is "Done" only when the computer says it has read their account there. Nothing here ever deletes or
// renames a Linux account, home folder or windows_home.

const REAL = { __realToken: true };
const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };

export const WINDOWS_STATE_WORDS = { done: 'Done', waiting: 'Waiting', failed: 'Failed', blocked: 'Blocked' };
export const WHY_WORDS = {
    removed: 'Removed from the list',
    left: 'Left the group or role',
    disabled: 'MFF user disabled',
    deleted: 'MFF user deleted'
};
const LEVEL_WORDS = { admin: 'Administrator', user: 'User' };
const NO_LEVELS = [];
const TYPE_WORDS = { equipment: 'equipment group' };
const LISTS = {
    admins: { title: 'Administrators', other: 'users', otherTitle: 'Users', words: { current: 'Administrators of this computer', empty: 'None', add: 'Add administrators', added: 'Added', types: TYPE_WORDS } },
    users: { title: 'Users', other: 'admins', otherTitle: 'Administrators', words: { current: 'Users of this computer', empty: 'None', add: 'Add users', added: 'Added', types: TYPE_WORDS } }
};
const VIA_WORDS = { group: 'a group', equipment: 'an equipment group', role: 'a role' };

const key = (list) => JSON.stringify([...list].map((g) => `${g.type}:${g.id}`).sort());
const sameBoxes = (a, b) => key(a.admins) === key(b.admins) && key(a.users) === key(b.users);
const validBox = (list) => Array.isArray(list) && list.every((g) => !!g && typeof g.type === 'string' && typeof g.id === 'number' && typeof g.label === 'string');
const validDraft = (saved) => saved === null || (!!saved && validBox(saved.admins) && validBox(saved.users));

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

function PeopleTable({ people }) {
    const table = useSortedRows(people, PEOPLE_COLUMNS, { rememberAs: 'core.resources.windows.people' });
    if (!people.length) return <div style={note}>Nobody has access to this computer yet.</div>;
    return (
        <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
            <thead>
                <tr>
                    <SortHeader table={table} column="name" style={cell}>Person</SortHeader>
                    <SortHeader table={table} column="login" style={cell}>Login</SortHeader>
                    <SortHeader table={table} column="level" style={cell}>As</SortHeader>
                    <SortHeader table={table} column="state" style={cell}>On the computer</SortHeader>
                </tr>
            </thead>
            <tbody>
                {table.rows.map((p) => (
                    <tr key={p.login}>
                        <td style={cell}>{p.name}</td>
                        <td style={cell}>{p.login}</td>
                        <td style={cell}>{LEVEL_WORDS[p.level]}{p.via !== 'user' && <span style={note}>through {VIA_WORDS[p.via] || `a ${p.via}`}</span>}</td>
                        <td style={cell}>
                            <strong>{WINDOWS_STATE_WORDS[p.state]}</strong>
                            {p.reason && <span style={note}>{p.reason}</span>}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

function FormerTable({ computer, busy, onChange }) {
    const table = useSortedRows(computer.former, FORMER_COLUMNS, { rememberAs: 'core.resources.windows.former' });
    if (!computer.former.length) return null;
    const remove = (p) => {
        // permanent: the one thing here that cannot be got back
        if (!window.confirm(`Delete ${p.name} (${p.login}) from ${computer.name} for good? Their Windows account on it is removed. Their Linux account and files are not touched.`)) return;
        onChange(() => api.delete(`/resources/linux/windows/${encodeURIComponent(computer.id)}/people/${encodeURIComponent(p.login)}`, REAL));
    };
    return (
        <div style={{ marginTop: '10px' }}>
            <strong>No longer have access</strong>
            <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name" style={cell}>Person</SortHeader>
                        <SortHeader table={table} column="login" style={cell}>Login</SortHeader>
                        <SortHeader table={table} column="since" style={cell}>Since</SortHeader>
                        <SortHeader table={table} column="why" style={cell}>Why</SortHeader>
                        <SortHeader table={table} column="state" style={cell}>On the computer</SortHeader>
                        <th style={cell} />
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((p) => (
                        <tr key={p.login}>
                            <td style={cell}>{p.name}</td>
                            <td style={cell}>{p.login}</td>
                            <td style={cell}>{formatDate(p.since)}</td>
                            <td style={cell}>{WHY_WORDS[p.why] || p.why}</td>
                            <td style={cell}>
                                <strong>{WINDOWS_STATE_WORDS[p.state]}</strong>
                                {p.reason && <span style={note}>{p.reason}</span>}
                            </td>
                            <td style={cell}>
                                <button type="button" disabled={busy || p.deleting} aria-label={`Delete ${p.name} from ${computer.name}`} onClick={() => remove(p)}>
                                    Delete from this computer
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <span style={note}>They cannot sign in. Their Windows account is kept, so adding them again brings it back as it was; deleting it cannot be undone.</span>
        </div>
    );
}

const keyOf = (item) => `${item.type}:${Number(item.id)}`;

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
    const draftKey = `core.resources.windows.draft:${computer.id}`;
    const [draft, setDraft, clearDraft] = usePageState(draftKey, null, validDraft);
    const busy = saving || !!computer.saving;     // asked from here, or said by the server (after a reload)
    const saved = { admins: computer.boxes.admins, users: computer.boxes.users };
    const boxes = draft || saved;
    const dirty = !!draft && !sameBoxes(draft, saved);
    const nameOf = new Map(choices.map((c) => [keyOf(c), c.name]));
    const labelled = (g) => nameOf.get(keyOf(g)) || g.label;
    const chips = (which) => boxes[which].filter((g) => g.type === 'role').map((g) => ({ type: g.type, id: g.id, name: labelled(g) }));
    const inABox = new Set([...boxes.admins, ...boxes.users].map(keyOf));
    // take it out of the box it was in (`from`), put it in the box `to`; either may be neither (the "No access" box)
    const move = (type, id, from, to) => {
        const key = keyOf({ type, id });
        const next = { admins: boxes.admins, users: boxes.users };
        if (next[from]) next[from] = next[from].filter((g) => keyOf(g) !== key);
        if (next[to] && !next[to].some((g) => keyOf(g) === key)) next[to] = [...next[to], { type, id: Number(id), label: nameOf.get(key) || key }];
        setDraft(next);
    };
    const roleBox = (which, title) => (
        <ChipArea title={title} color={RED} dragKind={which} items={chips(which)} emptyText="None"
            hint="Click to remove (or drag to another box)"
            onClickItem={(type, id) => move(type, id, which, null)} onDropItem={(type, id, from) => move(type, id, from, which)} />
    );
    const list = (which) => {
        const { title, other, otherTitle, words } = LISTS[which];
        const there = new Set(boxes[other].map(keyOf));
        // someone in the other list is said to be there: adding them here moves them
        const offer = (c) => ({ type: c.type, id: c.id, label: `${c.name}${there.has(keyOf(c)) ? ` - in ${otherTitle}` : ''}` });
        return (
            <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                <ShareDialog inline title={title} levels={NO_LEVELS} words={words} rememberAs={`core.resources.windows.${which}:${computer.id}`}
                    people={{ users: choices.filter((c) => c.type === 'user').map(offer), groups: choices.filter((c) => c.type === 'group' || c.type === 'equipment').map(offer) }}
                    grants={boxes[which].filter((g) => g.type !== 'role').map((g) => ({ type: g.type, id: g.id, label: labelled(g) }))}
                    onGrant={({ type, id }) => move(type, id, other, which)} onRevoke={({ type, id }) => move(type, id, which, null)} />
            </div>
        );
    };
    const send = (list) => list.map(({ type, id }) => ({ type, id }));
    const apply = () => onChange(async () => {
        const sent = { admins: boxes.admins, users: boxes.users };
        const res = await api.put(`/resources/linux/windows/${encodeURIComponent(computer.id)}/access`,
            { admins: send(sent.admins), users: send(sent.users) }, REAL);
        // the boxes can be changed again while this runs: that newer draft is not sent yet, so it is kept
        if (sameBoxes(getPageState(draftKey) || sent, sent)) clearDraft();
        return res;
    });
    return (
        <section aria-label={computer.name} style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '10px 12px', marginBottom: '16px' }}>
            <h3 style={{ margin: '0 0 6px' }}>{computer.name}</h3>
            {computer.reason && <div style={note}>{computer.state === 'ready' ? computer.reason : `State: ${computer.state}. ${computer.reason}`}</div>}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start', marginBottom: '12px' }}>
                {list('admins')}
                {list('users')}
            </div>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'stretch' }}>
                {roleBox('admins', 'Administrator roles')}
                {roleBox('users', 'User roles')}
                <ChipArea title="Roles with no access" color={GREEN} dragKind="available" pool emptyText="Every role is already granted"
                    hint="Click to add to User roles (or drag to Administrator roles)" items={choices.filter((c) => c.type === 'role' && !inABox.has(keyOf(c)))}
                    onClickItem={(type, id) => move(type, id, 'available', 'users')} onDropItem={(type, id, from) => move(type, id, from, null)} />
            </div>
            <span style={note}>Click a role under "Roles with no access" to add it to User roles; drag it to Administrator roles to make its people administrators.</span>
            <div style={{ margin: '10px 0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" disabled={busy} onClick={apply} style={dirty ? { fontWeight: 'bold' } : undefined}>
                    {busy ? 'Saving and applying…' : 'Save and apply'}
                </button>
                {busy && <span role="status">{computer.name} is being saved: this can take a minute. The other computers can be used meanwhile.</span>}
                {dirty && !busy && <span role="status" style={{ color: 'var(--warning, #b45309)', fontWeight: 'bold' }}>Unsaved changes: nothing has been sent to {computer.name} yet.</span>}
            </div>
            {answer && !busy && (
                <div role={answer.failed ? 'alert' : 'status'} style={{ marginBottom: '8px', ...(answer.failed ? { color: 'var(--danger)' } : {}) }}>{answer.text}</div>
            )}
            <span style={note}>Someone in both lists is an administrator. An MFF administrator or developer has no access here unless added. Somebody who joins or leaves a group, equipment group or role listed here gains or loses access without another save.</span>
            <PeopleTable people={computer.people} />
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
