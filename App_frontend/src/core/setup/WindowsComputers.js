import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { getPageState } from '../pageState';
import { formatDate, formatDateTime } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import ChipArea, { GREEN, RED } from './access/ChipArea';

// Users & Groups -> Resources -> Windows computers: who may sign in to each Windows computer. Per computer, the boxes of
// chips of Setup -> Preferences -> Access (access/ChipArea): a small box "Administrators", a big box "Users", and "No
// access" with every other role, group and person. A click in "No access" adds to Users, a click in a box takes out, and
// chips are dragged from box to box. What is in the boxes is only a draft (kept per user, marked as unsaved) until "Save
// and apply" is clicked: that saves the boxes and applies them, and the list under them says for each person how it went.
// Nobody has access until they are added; an MFF administrator or developer gets none by being one, and someone in both
// boxes is an administrator.
// A save holds only its own computer: its buttons wait and it says so, the other computers can be used meanwhile.
// Under the boxes: "No longer have access" (taken out of a box, left a group or role, disabled or deleted), each with a
// "Delete from this computer" button. A person with no account on the app server gets one by itself (no login, only for
// their files), and is "Done" only when the computer says it has read their account there. Nothing here ever deletes or
// renames a Linux account, home folder or windows_home.
// Where the machine module can set computers up, each computer also says what it really has (its words, read from the
// computer) with "Set up this computer" and "Undo the setup". A run takes minutes and holds only that computer. Only the
// undo asks first: it takes the sign-in off a computer other people may be using.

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

export const SETUP_WORDS = { ready: 'Set up', partly: 'Partly set up', none: 'Not set up', unknown: 'Not known' };
const RUN_WORDS = { setup: 'Set up', undo: 'Undo of the setup' };
const PART_WORDS = (ok) => (ok === true ? 'Yes' : ok === false ? 'No' : 'Not read');
const PART_COLUMNS = { name: (p) => p.name, ok: (p) => PART_WORDS(p.ok), note: (p) => p.note };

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
                        <td style={cell}>{LEVEL_WORDS[p.level]}{p.via !== 'user' && <span style={note}>through a {p.via}</span>}</td>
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

function Parts({ label, rows, rememberAs }) {
    const table = useSortedRows(rows, PART_COLUMNS, { rememberAs });
    if (!rows.length) return null;
    return (
        <table aria-label={label} style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
            <thead>
                <tr>
                    <SortHeader table={table} column="name" style={cell}>Part</SortHeader>
                    <SortHeader table={table} column="ok" style={cell}>In place</SortHeader>
                    <SortHeader table={table} column="note" style={cell}>Details</SortHeader>
                </tr>
            </thead>
            <tbody>
                {table.rows.map((p) => (
                    <tr key={p.name}>
                        <td style={cell}>{p.name}</td>
                        <td style={cell}>{PART_WORDS(p.ok)}</td>
                        <td style={cell}>{p.note}</td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

// What the computer has, and the two runs. `running` is the run going on, as the server says it or as just asked here.
function Setup({ computer, running, busy, refused, onRun }) {
    const { setup, name } = computer;
    const { last } = setup;
    const undo = () => {
        // asked for: the one run that takes something away from other people
        if (!window.confirm(`Undo the setup of ${name}? This takes the sign-in tile and the sign-in service off that computer, which other people may be using.`)) return;
        onRun('undo');
    };
    return (
        <div role="group" aria-label={`Setup of ${name}`} style={{ marginBottom: '10px' }}>
            <div>
                <strong>{SETUP_WORDS[setup.state] || SETUP_WORDS.unknown}</strong>
                {setup.text && `: ${setup.text}`}
            </div>
            <span style={note}>{setup.checkedAt ? `Read from the computer on ${formatDateTime(setup.checkedAt)}.` : 'Not read from the computer yet.'}</span>
            <Parts label={`What ${name} has`} rows={setup.parts} rememberAs="core.resources.windows.parts" />
            <div style={{ margin: '6px 0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" disabled={busy} aria-label={`Set up ${name}`} onClick={() => onRun('setup')}>Set up this computer</button>
                <button type="button" disabled={busy} aria-label={`Undo the setup of ${name}`} onClick={undo}>Undo the setup</button>
                {running && (
                    <span role="status">
                        {running.text || (running.action === 'undo' ? `Undoing the setup of ${name}…` : `Setting up ${name}…`)}
                        {running.startedAt && ` Started ${formatDateTime(running.startedAt)}.`} This can take several minutes. The other computers can be used meanwhile.
                    </span>
                )}
            </div>
            {refused && !running && <div role="alert" style={{ color: 'var(--danger)' }}>{refused}</div>}
            {last && !running && (
                <div role={last.ok ? 'status' : 'alert'} style={last.ok ? undefined : { color: 'var(--danger)' }}>
                    {RUN_WORDS[last.action]} {last.ok ? 'finished' : 'failed'}{last.finishedAt && ` on ${formatDateTime(last.finishedAt)}`}{last.text && `: ${last.text}`}
                    <Parts label={`Steps on ${name}`} rows={last.steps} rememberAs="core.resources.windows.steps" />
                </div>
            )}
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
        Promise.all([api.get('/groups', REAL), api.get('/users', REAL)])
            .then(([groups, users]) => {
                if (!wanted) return;
                const groupList = Array.isArray(groups.data) ? groups.data : [];
                const userList = Array.isArray(users.data) ? users.data : (users.data?.users || []);
                setLoaded({
                    groups: groupList.filter((g) => !g.archived_at).map((g) => ({ type: 'group', id: Number(g.id), name: g.group_name })),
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

function Computer({ computer, choices, saving, answer, onChange, onRead }) {
    const draftKey = `core.resources.windows.draft:${computer.id}`;
    const [draft, setDraft, clearDraft] = usePageState(draftKey, null, validDraft);
    const [starting, setStarting] = useState(null);       // the run just asked for, until the server has answered
    const [refused, setRefused] = useState('');
    const applying = saving || !!computer.saving;     // asked from here, or said by the server (after a reload)
    const running = starting ? { action: starting } : computer.setup?.running || null;
    const busy = applying || !!running;      // everything of this computer waits, the other computers do not
    const run = async (action) => {
        setStarting(action);
        setRefused('');
        try {
            const res = await api.post(`/resources/linux/windows/${encodeURIComponent(computer.id)}/${action}`, {}, REAL);
            if (res.data?.message) setRefused(res.data.message);
        } catch (err) {
            setRefused(err.response?.data?.message || 'It is not known whether it started.');
        }
        await onRead();
        setStarting(null);
    };
    const saved = { admins: computer.boxes.admins, users: computer.boxes.users };
    const boxes = draft || saved;
    const dirty = !!draft && !sameBoxes(draft, saved);
    const nameOf = new Map(choices.map((c) => [keyOf(c), c.name]));
    const chips = (which) => boxes[which].map((g) => ({ type: g.type, id: g.id, name: nameOf.get(keyOf(g)) || g.label }));
    const inABox = new Set([...boxes.admins, ...boxes.users].map(keyOf));
    // take it out of the box it was in (`from`), put it in the box `to`; either may be neither (the "No access" box)
    const move = (type, id, from, to) => {
        const key = keyOf({ type, id });
        const next = { admins: boxes.admins, users: boxes.users };
        if (next[from]) next[from] = next[from].filter((g) => keyOf(g) !== key);
        if (next[to] && !next[to].some((g) => keyOf(g) === key)) next[to] = [...next[to], { type, id: Number(id), label: nameOf.get(key) || key }];
        setDraft(next);
    };
    const box = (which, title, style) => (
        <ChipArea title={title} color={RED} dragKind={which} items={chips(which)} emptyText="None" style={style}
            hint="Click to remove (or drag to another box)"
            onClickItem={(type, id) => move(type, id, which, null)} onDropItem={(type, id, from) => move(type, id, from, which)} />
    );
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
            {computer.setup && <Setup computer={computer} running={running} busy={busy} refused={refused} onRun={run} />}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'stretch', marginBottom: '12px' }}>
                {box('admins', 'Administrators', { flex: 1 })}
                {box('users', 'Users', { flex: 3, minHeight: '90px' })}
            </div>
            <div style={{ display: 'flex' }}>
                <ChipArea title="No access" color={GREEN} dragKind="available" pool emptyText="Everyone is already granted"
                    hint="Click to add to Users (or drag to Administrators)" items={choices.filter((c) => !inABox.has(keyOf(c)))}
                    onClickItem={(type, id) => move(type, id, 'available', 'users')} onDropItem={(type, id, from) => move(type, id, from, null)} />
            </div>
            <span style={note}>Click a name under No access to add it to Users; drag it to Administrators to make an administrator.</span>
            <div style={{ margin: '10px 0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" disabled={busy} onClick={apply} style={dirty ? { fontWeight: 'bold' } : undefined}>
                    {applying ? 'Saving and applying…' : 'Save and apply'}
                </button>
                {applying && <span role="status">{computer.name} is being saved: this can take a minute. The other computers can be used meanwhile.</span>}
                {dirty && !applying && <span role="status" style={{ color: 'var(--warning, #b45309)', fontWeight: 'bold' }}>Unsaved changes: nothing has been sent to {computer.name} yet.</span>}
            </div>
            {answer && !applying && (
                <div role={answer.failed ? 'alert' : 'status'} style={{ marginBottom: '8px', ...(answer.failed ? { color: 'var(--danger)' } : {}) }}>{answer.text}</div>
            )}
            <span style={note}>Someone in both boxes is an administrator. An MFF administrator or developer has no access here unless added. Somebody who joins or leaves a group or role in a box gains or loses access without another save.</span>
            <PeopleTable people={computer.people} />
            {computer.notAllowed.map((p) => <div key={p.name} style={note}>Cannot sign in: {p.name} - {p.reason}</div>)}
            <FormerTable computer={computer} busy={busy} onChange={onChange} />
        </section>
    );
}

export default function WindowsComputers({ linux, saving = {}, answers = {}, onChange, onRead }) {
    const computers = (linux && linux.windows && linux.windows.computers) || [];
    const { all: choices, error } = useChoices(linux && linux.windows && linux.windows.roles);
    return (
        <div>
            <h3 style={{ margin: '0 0 8px' }}><HelpTip module="core" tab="resources" tipKey="windows-computers">Windows computers</HelpTip></h3>
            {!computers.length && <div>No Windows computer is listed yet. The computers come from Fleet: add one there.</div>}
            {error && <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}
            {computers.map((c) => (
                <Computer key={c.id} computer={c} choices={choices} saving={!!saving[c.id]} answer={answers[c.id]}
                    onChange={(what) => onChange(c.id, what)} onRead={onRead} />
            ))}
        </div>
    );
}
