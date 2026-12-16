import React, { useCallback, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { formatDate } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';
import ShareDialog from '../components/ShareDialog';

// Users & Groups -> Resources -> Windows computers: who may sign in to each Windows computer. Two boxes per computer,
// "Administrators" (small) and "Users" (bigger), filled with the same sharing picker as everywhere else. What is in the
// boxes is only a draft (kept per user, marked as unsaved) until "Save and apply" is clicked: that saves the boxes and
// applies them, and the list under them says for each person how it went. Nobody has access until they are added; an
// MFF administrator or developer gets none by being one, and someone in both boxes is an administrator.
// Under the boxes: "No longer have access" (taken out of a box, left a group or role, disabled or deleted), each with a
// "Delete from this computer" button. Nothing here ever changes a Linux account, home folder or windows_home.

const REAL = { __realToken: true };
const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };

export const WINDOWS_STATE_WORDS = { done: 'Done', waiting: 'Waiting', failed: 'Failed', blocked: 'Blocked' };
export const WHY_WORDS = {
    removed: 'Taken out of a box',
    left: 'Left the group or role',
    disabled: 'MFF user disabled',
    deleted: 'MFF user deleted'
};
const LEVEL_WORDS = { admin: 'Administrator', user: 'User' };

const sameItem = (a, b) => a.type === b.type && Number(a.id) === Number(b.id);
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

// the University number of somebody who has no account anywhere, typed once
function NumberField({ person, busy, onChange }) {
    const [number, setNumber] = useState('');
    return (
        <span style={{ display: 'block', marginTop: '4px' }}>
            <input aria-label={`University number of ${person.name}`} inputMode="numeric" placeholder="University number" value={number}
                onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} />
            {' '}
            <button type="button" disabled={busy || !number}
                onClick={() => onChange(() => api.put('/resources/linux/windows/number', { userId: person.userId, uid: Number(number) }, REAL))}>
                Save the number
            </button>
            <span style={note}>A no-login account is made for {person.name} on the app server, only to hold the windows_home folder.</span>
        </span>
    );
}

function PeopleTable({ people, busy, onChange }) {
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
                        <td style={cell}>{LEVEL_WORDS[p.level]}{p.via !== 'user' && <span style={note}>through a {p.via}</span>}</td>
                        <td style={cell}>
                            <strong>{WINDOWS_STATE_WORDS[p.state]}</strong>
                            {p.reason && <span style={note}>{p.reason}</span>}
                            {p.needsNumber && <NumberField person={p} busy={busy} onChange={onChange} />}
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

function Box({ computer, which, title, listTitle, emptyText, boxes, edit }) {
    const level = which === 'admins' ? 'admin' : 'user';
    const listKey = JSON.stringify(boxes[which]);
    const loadGrants = useCallback(() => JSON.parse(listKey).map((g) => ({ ...g, level })), [listKey, level]);
    return (
        <div style={{ flex: which === 'admins' ? 1 : 2, minWidth: '260px' }}>
            <ShareDialog inline title={title} listTitle={listTitle} emptyText={emptyText} showLevel={false}
                levels={[{ value: level, label: LEVEL_WORDS[level] }]}
                rememberAs={`core.resources.windows.${computer.id}.${which}`}
                loadGrants={loadGrants}
                onGrant={({ type, id, label }) => edit(which, (list) => (list.some((g) => sameItem(g, { type, id })) ? list : [...list, { type, id: Number(id), label }]))}
                onRevoke={({ type, id }) => edit(which, (list) => list.filter((g) => !sameItem(g, { type, id })))} />
        </div>
    );
}

function Computer({ computer, busy, onChange }) {
    const [draft, setDraft, clearDraft] = usePageState(`core.resources.windows.draft:${computer.id}`, null, validDraft);
    const saved = { admins: computer.boxes.admins, users: computer.boxes.users };
    const boxes = draft || saved;
    const dirty = !!draft && !sameBoxes(draft, saved);
    const edit = (which, change) => setDraft({ ...boxes, [which]: change(boxes[which]) });
    const send = (list) => list.map(({ type, id }) => ({ type, id }));
    const apply = () => onChange(async () => {
        const res = await api.put(`/resources/linux/windows/${encodeURIComponent(computer.id)}/access`,
            { admins: send(boxes.admins), users: send(boxes.users) }, REAL);
        clearDraft();
        return res;
    });
    return (
        <section aria-label={computer.name} style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '10px 12px', marginBottom: '16px' }}>
            <h3 style={{ margin: '0 0 6px' }}>{computer.name}</h3>
            {computer.reason && <div style={note}>{computer.state === 'ready' ? computer.reason : `State: ${computer.state}. ${computer.reason}`}</div>}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <Box computer={computer} which="admins" title="Administrators" listTitle="Can administer this computer" emptyText="Nobody yet." boxes={boxes} edit={edit} />
                <Box computer={computer} which="users" title="Users" listTitle="Can sign in to this computer" emptyText="Nobody yet." boxes={boxes} edit={edit} />
            </div>
            <div style={{ margin: '10px 0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" disabled={busy} onClick={apply} style={dirty ? { fontWeight: 'bold' } : undefined}>Save and apply</button>
                {dirty && <span role="status" style={{ color: 'var(--warning, #b45309)', fontWeight: 'bold' }}>Unsaved changes: nothing has been sent to {computer.name} yet.</span>}
            </div>
            <span style={note}>Someone in both boxes is an administrator. An MFF administrator or developer has no access here unless added. Somebody who joins or leaves a group or role in a box gains or loses access without another save.</span>
            <PeopleTable people={computer.people} busy={busy} onChange={onChange} />
            {computer.notAllowed.map((p) => <div key={p.name} style={note}>Cannot sign in: {p.name} - {p.reason}</div>)}
            <FormerTable computer={computer} busy={busy} onChange={onChange} />
        </section>
    );
}

export default function WindowsComputers({ linux, busy, onChange }) {
    const computers = (linux && linux.windows && linux.windows.computers) || [];
    return (
        <div>
            <h3 style={{ margin: '0 0 8px' }}><HelpTip module="core" tab="resources" tipKey="windows-computers">Windows computers</HelpTip></h3>
            {!computers.length && <div>No Windows computer is listed yet. The computers come from Fleet: add one there.</div>}
            {computers.map((c) => <Computer key={c.id} computer={c} busy={busy} onChange={onChange} />)}
        </div>
    );
}
