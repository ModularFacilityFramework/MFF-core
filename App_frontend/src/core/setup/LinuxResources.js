import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { sortRows } from '../tables/naturalSort';
import { usePageState } from '../hooks/usePageState';
import { formatDateTime } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';

// The Linux account parts of Users & Groups -> Resources: what each account is on the servers, adding or handing over
// one, the machines, the changes waiting for a yes and the settings. Only shown where a module that manages machines is
// installed. A machine is changed only where it has been switched on here, a test machine first.

const REAL = { __realToken: true };
const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };

export const STATE_WORDS = {
    ready: 'ready',
    change: 'to be done',
    'take-over': 'take over?',
    waiting: 'waiting',
    unchecked: 'not checked yet',
    conflict: 'conflict',
    failed: 'failed',
    windows: 'Windows sign-in only'
};
const ACTION_WORDS = {
    create: 'create the account', 'make-home': 'make the home folder', 'add-group': 'add to a group', 'remove-group': 'remove from a group',
    disable: 'disable', enable: 'enable', record: 'note that MFF manages it',
    'allow-sign-in': 'let them sign in', 'refuse-sign-in': 'stop them signing in',
    'make-windows-home': 'make the windows_home folder',
    'set-password': 'set the password', 'lock-password': 'lock the password', 'end-sessions': 'end open sessions'
};
const KIND_WORDS = { university: 'University person', outside: 'Outside person', service: 'Service account' };

function MachineStates({ details }) {
    if (!details.length) return <div style={note}>No server has been checked yet.</div>;
    return (
        <ul style={{ margin: '4px 0' }}>
            {details.map((d) => (
                <li key={d.machine}>
                    {d.machine}: {STATE_WORDS[d.result] || d.result}
                    {d.reason ? ` (${d.reason})` : ''}
                    {d.actions ? `: would ${d.actions.map((a) => ACTION_WORDS[a] || a).join(', ')}` : ''}
                </li>
            ))}
        </ul>
    );
}

// One account: what is recorded and what the servers say, or the form to record it.
// subject: { userId } or { name } (a service account); label is what to call it.
export function LinuxPanel({ subject, label, account, onChange, busy }) {
    const [looked, setLooked] = useState(null);
    const [error, setError] = useState('');
    const service = subject.userId === undefined;
    const [kind, setKind] = useState(service ? 'service' : 'university');
    const [uid, setUid] = useState('');
    const query = service ? subject.name : subject.userId;

    useEffect(() => {
        if (account) return undefined;
        let wanted = true;
        setError('');
        api.get('/resources/linux/candidate', { ...REAL, params: service ? { name: query } : { userId: query } })
            .then((res) => { if (wanted) setLooked(res.data); })
            .catch((err) => { if (wanted) setError(err.response?.data?.message || 'Could not look for the account.'); });
        return () => { wanted = false; };
    }, [account, service, query]);

    if (account) {
        const state = account.status.state;
        return (
            <div>
                <strong>Linux account of {label}</strong>
                <div>
                    {account.name}, number {account.uid}, main group {account.group} ({account.gid}). {KIND_WORDS[account.kind]}.
                    {account.takenOver ? ' Taken over.' : ''}{account.windowsOnly ? ' Made for the Windows sign-in only: no Linux login (tick the Linux account to give it one).' : (account.wanted ? '' : ' Switched off.')}
                </div>
                <MachineStates details={account.status.details} />
                {(account.sessions || []).length > 0 && (
                    <div>
                        Still signed in: {account.sessions.map((s) => `${s.machine} (${s.count})`).join(', ')}.{' '}
                        {account.sessions.some((s) => s.canEnd) && (
                            <button type="button" disabled={busy}
                                onClick={() => onChange(() => api.post(`/resources/linux/accounts/${account.id}/end-sessions`, {}, REAL))}>
                                End their open sessions
                            </button>
                        )}
                        <span style={note}>Programs running in those sessions are stopped. Jobs in the job system are not touched.</span>
                    </div>
                )}
                {state === 'take-over' && (
                    <button type="button" disabled={busy}
                        onClick={() => onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { takeOver: true }, REAL))}>Take over</button>
                )}
                {state === 'conflict' && account.wanted && (
                    <button type="button" disabled={busy} title="For an account that was closed by hand on a machine: MFF may open it again"
                        onClick={() => onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { reopen: true }, REAL))}>Allow re-opening</button>
                )}
            </div>
        );
    }

    if (error) return <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>;
    if (!looked) return <div style={note}>Looking on the machines…</div>;

    const exists = looked.found.length > 0;
    const blocked = looked.problems.length > 0 || looked.machinesRead === 0;
    const needsNumber = !exists && kind === 'university';
    const add = () => onChange(() => api.post('/resources/linux/accounts', {
        ...(service ? { name: looked.name } : { userId: subject.userId }),
        kind,
        ...(needsNumber ? { uid: Number(uid) } : {}),
        ...(exists ? { takeOver: true } : {})
    }, REAL));

    return (
        <div>
            <strong>Linux account "{looked.name}" for {label}</strong>
            {looked.machinesRead === 0 && <div>No machine has been checked yet. Use "Check machines now" first.</div>}
            {exists ? (
                <>
                    <div>It exists already. Check that it is the same person:</div>
                    <ul style={{ margin: '4px 0' }}>
                        {looked.found.map((f) => (
                            <li key={f.machine}>{f.machine}: number {f.uid}, group {f.group}{f.fullName ? `, full name "${f.fullName}"` : ''}</li>
                        ))}
                    </ul>
                </>
            ) : looked.machinesRead > 0 && <div>It is on none of the {looked.machinesRead} machines read.</div>}
            {looked.problems.map((p) => <div key={p} role="alert" style={{ color: 'var(--danger)' }}>{p}</div>)}
            {!blocked && (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '6px' }}>
                    {!service && (
                        <select aria-label="Kind of person" value={kind} onChange={(e) => setKind(e.target.value)}>
                            <option value="university">{KIND_WORDS.university}</option>
                            <option value="outside">{KIND_WORDS.outside}</option>
                        </select>
                    )}
                    {needsNumber && (
                        <input aria-label="University number" inputMode="numeric" placeholder="University number" value={uid}
                            onChange={(e) => setUid(e.target.value.replace(/\D/g, ''))} />
                    )}
                    {!exists && kind !== 'university' && <span style={note}>MFF picks the number.</span>}
                    <button type="button" disabled={busy || (needsNumber && !uid)} onClick={add}>
                        {exists ? 'Take over' : 'Add'}
                    </button>
                </div>
            )}
        </div>
    );
}

const SERVICE_COLUMNS = {
    name: (a) => a.name,
    uid: { value: (a) => a.uid, type: 'number' },
    wanted: (a) => a.wanted,
    state: (a) => STATE_WORDS[a.status.state]
};

// The fourth list: accounts no person signs in to.
export function ServiceAccounts({ accounts, search, busy, onChange }) {
    const [open, setOpen] = usePageState('core.resources.service.open', '', (s) => typeof s === 'string');
    const [name, setName] = usePageState('core.resources.service.newName', '', (s) => typeof s === 'string');
    const wanted = search.trim().toLowerCase();
    const table = useSortedRows(accounts.filter((a) => a.name.includes(wanted)), SERVICE_COLUMNS, { rememberAs: 'core.resources.service' });
    const shown = accounts.find((a) => a.name === open) || null;

    return (
        <div>
            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px', flexWrap: 'wrap' }}>
                <input aria-label="Name of a service account" placeholder="Account name" value={name} onChange={(e) => setName(e.target.value.trim())} />
                <button type="button" disabled={!name} onClick={() => setOpen(name)}>Look up</button>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name" style={cell}>Name</SortHeader>
                        <SortHeader table={table} column="uid" style={cell}>Number</SortHeader>
                        <SortHeader table={table} column="wanted" style={cell}>Linux account</SortHeader>
                        <SortHeader table={table} column="state" style={cell}>On the servers</SortHeader>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.length === 0 && <tr><td colSpan={4} style={cell}>No service accounts</td></tr>}
                    {table.rows.map((a) => (
                        <tr key={a.id}>
                            <td style={cell}>{a.name}</td>
                            <td style={cell}>{a.uid}</td>
                            <td style={cell}>
                                <input type="checkbox" aria-label={`Linux account for ${a.name}`} checked={a.wanted} disabled={busy}
                                    onChange={(e) => onChange(() => api.put(`/resources/linux/accounts/${a.id}`, { wanted: e.target.checked }, REAL))} />
                            </td>
                            <td style={cell}>
                                <button type="button" aria-expanded={open === a.name} onClick={() => setOpen(open === a.name ? '' : a.name)}>
                                    {STATE_WORDS[a.status.state]}
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {open && (
                <div style={{ ...cell, background: 'var(--surface-alt)' }}>
                    <LinuxPanel key={open} subject={{ name: open }} label={open} account={shown} busy={busy} onChange={onChange} />
                </div>
            )}
        </div>
    );
}

const ROLE_WORDS = { mff: 'this app\'s server', server: 'server', workstation: 'workstation' };
const kindWords = (m) => (m.os === 'windows' ? 'Windows PC' : ROLE_WORDS[m.role] || m.role);
const RULE_WORDS = { report: 'only report', enforce: 'enforce' };
export const MACHINE_COLUMNS = {
    name: (m) => m.name,
    signIn: (m) => RULE_WORDS[m.signIn],
    testMachine: (m) => (m.testMachine ? 'yes' : 'no'),
    role: kindWords,
    state: (m) => m.state,
    accounts: { value: (m) => m.accounts, type: 'number' },
    checked: { value: (m) => m.checkedAt, type: 'date' }
};

// The removed machines, the most recently removed first, by the real date (an unknown date last).
export const newestRemovedFirst = (list) => sortRows(list, { removed: { value: (m) => m.removedAt, type: 'date' } }, { column: 'removed', direction: 'desc' });

const asText = (groups) => groups.map((g) => `${g.name}:${g.gid}`).join(', ');
const asGroup = (text) => {
    const [name, gid] = text.split(':').map((s) => s.trim());
    return { name, gid: Number(gid) };
};

function LinuxSettings({ settings, busy, onChange }) {
    const [draft, setDraft, clearDraft] = usePageState('core.resources.linux.settingsDraft', null);
    const saved = {
        homeBase: settings.homeBase,
        orgGroup: settings.orgGroup ? asText([settings.orgGroup]) : '',
        managedGroups: asText(settings.managedGroups),
        protected: settings.protected.join(', ')
    };
    const form = draft || saved;
    const field = (key, label, hint) => (
        <label style={{ display: 'block', marginBottom: '6px' }}>
            <span style={{ display: 'inline-block', minWidth: '260px' }}>{label}</span>
            <input aria-label={label} placeholder={hint} value={form[key]} onChange={(e) => setDraft({ ...form, [key]: e.target.value })} />
        </label>
    );
    const save = () => onChange(async () => {
        const res = await api.put('/resources/linux/settings', {
            homeBase: form.homeBase,
            orgGroup: form.orgGroup.trim() ? asGroup(form.orgGroup) : null,
            managedGroups: form.managedGroups.split(',').filter((s) => s.trim()).map(asGroup),
            protected: form.protected.split(',').map((s) => s.trim()).filter(Boolean)
        }, REAL);
        clearDraft();
        return res;
    });
    return (
        <div style={{ marginTop: '10px' }}>
            <strong><HelpTip module="core" tab="resources" tipKey="linux-settings">Linux settings</HelpTip></strong>
            {field('homeBase', 'Home folders are in', '/home')}
            {field('orgGroup', 'Main group of university accounts', 'name:number')}
            {field('managedGroups', 'Extra groups for every person', 'name:number, name:number')}
            {field('protected', 'Names MFF must never touch', 'name, name')}
            <button type="button" disabled={busy || !draft} onClick={save}>Save settings</button>
            {draft && <button type="button" onClick={clearDraft} style={{ marginLeft: '8px' }}>Discard changes</button>}
        </div>
    );
}

const CHANGE_COLUMNS = {
    name: (c) => c.name,
    machine: (c) => c.machine,
    what: (c) => c.actions.join(', ')
};

// What would be done, for whom, on which machines - and the yes.
function PendingChanges({ pending, busy, onChange }) {
    const table = useSortedRows(pending.changes, CHANGE_COLUMNS, { rememberAs: 'core.resources.linuxChanges' });
    if (!pending.changes.length && !pending.blocked.length) return null;
    const apply = () => onChange(() => api.post('/resources/linux/apply', { expect: pending.hash }, REAL));
    return (
        <div style={{ marginTop: '8px' }}>
            {pending.changes.length > 0 && (
                <>
                    <strong>Changes waiting for your yes</strong>
                    <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
                        <thead>
                            <tr>
                                <SortHeader table={table} column="name" style={cell}>Account</SortHeader>
                                <SortHeader table={table} column="machine" style={cell}>Machine</SortHeader>
                                <SortHeader table={table} column="what" style={cell}>What would be done</SortHeader>
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((c) => (
                                <tr key={`${c.name}:${c.machineId}`}>
                                    <td style={cell}>{c.name}</td>
                                    <td style={cell}>{c.machine}</td>
                                    <td style={cell}>{c.actions.map((a) => ACTION_WORDS[a] || a).join(', ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <button type="button" disabled={busy} onClick={apply}>Make these changes</button>
                    <span style={note}>On a machine being tried for the first time, keep an administrator session open.</span>
                </>
            )}
            {pending.blocked.map((b) => <div key={b.name} style={note}>Held back: {b.name} - {b.reason}</div>)}
        </div>
    );
}

// The same for the Windows PCs: who would be let in or taken off, and the yes. It covers that person on that PC only and
// never has anything to do with a Linux machine.
function WindowsChanges({ pending, busy, onChange }) {
    const table = useSortedRows((pending && pending.changes) || [], CHANGE_COLUMNS, { rememberAs: 'core.resources.windowsChanges' });
    if (!pending || (!pending.changes.length && !pending.blocked.length)) return null;
    const apply = () => onChange(() => api.post('/resources/linux/windows/apply', { expect: pending.hash }, REAL));
    return (
        <div style={{ marginTop: '8px' }}>
            {pending.changes.length > 0 && (
                <>
                    <strong>Windows PCs: changes waiting for your yes</strong>
                    <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
                        <thead>
                            <tr>
                                <SortHeader table={table} column="name" style={cell}>Person</SortHeader>
                                <SortHeader table={table} column="machine" style={cell}>Windows PC</SortHeader>
                                <SortHeader table={table} column="what" style={cell}>What would be done</SortHeader>
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.map((c) => (
                                <tr key={`${c.name}:${c.machineId}`}>
                                    <td style={cell}>{c.name}</td>
                                    <td style={cell}>{c.machine}</td>
                                    <td style={cell}>{c.actions.map((a) => ACTION_WORDS[a] || a).join(', ')}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <button type="button" disabled={busy} onClick={apply}>Make these changes on the Windows PCs</button>
                    <span style={note}>This yes is for these people on these Windows PCs only. Where it says to make an account or folder, that is done first, on the app server only, and only if it is missing.</span>
                </>
            )}
            {pending.blocked.map((b) => <div key={`${b.name}:${b.reason}`} style={note}>Held back: {b.name} - {b.reason}</div>)}
        </div>
    );
}

const REPORT_COLUMNS = {
    name: (r) => r.name,
    machine: (r) => r.machine,
    would: (r) => r.allowed
};

// Where a sign-in rule that only reports would change who gets in.
function SignInReport({ report }) {
    const table = useSortedRows(report, REPORT_COLUMNS, { rememberAs: 'core.resources.signInReport' });
    if (!report.length) return null;
    return (
        <div style={{ marginTop: '10px' }}>
            <strong>What the sign-in rules would change</strong>
            <table style={{ borderCollapse: 'collapse', margin: '4px 0' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name" style={cell}>Account</SortHeader>
                        <SortHeader table={table} column="machine" style={cell}>Machine</SortHeader>
                        <SortHeader table={table} column="would" style={cell}>Would then</SortHeader>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((r) => (
                        <tr key={`${r.name}:${r.machine}`}>
                            <td style={cell}>{r.name}</td>
                            <td style={cell}>{r.machine}</td>
                            <td style={cell}>{r.allowed ? 'be let in' : 'be refused'}{r.reason ? <span style={note}>{r.reason}</span> : null}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// Which workstations one person, group or role may sign in to.
export function SignInPanel({ row, linux, busy, onChange }) {
    const [number, setNumber] = useState('');
    const workstations = linux.machines.filter((m) => m.role === 'workstation');
    const own = (id) => linux.signInTicks.some((t) => t.kind === row.kind && t.id === row.id && t.machineId === id);
    const from = (id) => (row.kind === 'user' && linux.signInFrom[row.id]?.[id]) || [];
    // A Windows PC is signed in to with the campus login (the user name): an outside person has none, so no tick that does nothing.
    const noCampusLogin = row.kind === 'user' && (linux.accounts || []).some((a) => a.userId === row.id && a.kind === 'outside');
    // nobody has an account for this person yet: their University number is typed once, when they are ticked for a Windows PC
    const needsNumber = row.kind === 'user' && (linux.windowsNeedsNumber || []).includes(row.id);
    return (
        <div>
            <strong>Workstations {row.name} may sign in to</strong>
            <ul style={{ margin: '4px 0', listStyle: 'none', paddingLeft: 0 }}>
                {workstations.map((m) => (
                    <li key={m.id}>
                        {m.os === 'windows' && noCampusLogin && !own(m.id) ? (
                            <span>{m.name} <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>{row.name} has no campus login, so cannot sign in on this Windows PC</span></span>
                        ) : (
                        <label>
                            <input type="checkbox" aria-label={`Sign-in to ${m.name} for ${row.name}`} checked={own(m.id) || from(m.id).length > 0}
                                disabled={busy || (!own(m.id) && from(m.id).length > 0) || (m.os === 'windows' && needsNumber && !own(m.id) && !number)}
                                onChange={(e) => onChange(() => api.put('/resources/linux/signin',
                                    { kind: row.kind, id: row.id, machineId: m.id, enabled: e.target.checked,
                                        ...(m.os === 'windows' && needsNumber && e.target.checked ? { uid: Number(number) } : {}) }, REAL))} />
                            {' '}{m.name}
                        </label>
                        )}
                        {m.os === 'windows' && needsNumber && !own(m.id) && (
                            <span style={{ marginLeft: '8px' }}>
                                <input aria-label={`University number of ${row.name}`} inputMode="numeric" placeholder="University number" value={number}
                                    onChange={(e) => setNumber(e.target.value.replace(/\D/g, ''))} />
                                <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>{row.name} has no account yet: type the University number to tick (a no-login account is made for the Windows sign-in)</span>
                            </span>
                        )}
                        {m.os === 'windows' && noCampusLogin && own(m.id) && <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>no campus login: this does nothing</span>}
                        {m.os === 'windows' && row.kind !== 'user' && <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>only people with a campus login can sign in on a Windows PC</span>}
                        {!own(m.id) && from(m.id).length > 0 && <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>from {from(m.id).join(', ')}</span>}
                    </li>
                ))}
            </ul>
        </div>
    );
}

export function LinuxMachines({ linux, busy, onChange }) {
    const [open, setOpen] = usePageState('core.resources.linux.machinesOpen', false, (s) => typeof s === 'boolean');
    const table = useSortedRows(linux.machines, MACHINE_COLUMNS, { rememberAs: 'core.resources.machines' });
    // a test machine is only asked for while a change or the sign-in rule has still to be tried
    const testing = !(linux.testPassed && linux.signInTested);
    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '8px 10px', marginBottom: '12px' }}>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                {linux.machines.some((m) => m.mode !== 'off')
                    ? <span>MFF creates and disables Linux accounts on: <strong>{linux.machines.filter((m) => m.mode !== 'off').map((m) => (m.mode === 'test' ? `${m.name} (test)` : m.name)).join(', ')}</strong>.</span>
                    : <span>Linux accounts are only <strong>compared</strong>: MFF changes no machine.</span>}
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Machines and settings</button>
                <button type="button" disabled={busy || linux.checking} onClick={() => onChange(() => api.post('/resources/linux/check', {}, REAL))}>
                    {linux.checking ? 'Checking…' : 'Check machines now'}
                </button>
            </div>
            <PendingChanges pending={linux.pending} busy={busy} onChange={onChange} />
            <WindowsChanges pending={linux.pending.windows} busy={busy} onChange={onChange} />
            {open && (
                <>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ borderCollapse: 'collapse', marginTop: '8px' }}>
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="name" style={cell}>Machine</SortHeader>
                                    <SortHeader table={table} column="role" style={cell}>Kind</SortHeader>
                                    <SortHeader table={table} column="state" style={cell}>State</SortHeader>
                                    <SortHeader table={table} column="accounts" style={cell}>Accounts</SortHeader>
                                    <SortHeader table={table} column="checked" style={cell}>Last read</SortHeader>
                                    {testing && (
                                        <SortHeader table={table} column="testMachine" label="Test machine" style={cell}>
                                            <HelpTip module="core" tab="resources" tipKey="linux-change">Test machine</HelpTip>
                                        </SortHeader>
                                    )}
                                    <SortHeader table={table} column="signIn" label="Sign-in rule" style={cell}>
                                        <HelpTip module="core" tab="resources" tipKey="sign-in-rule">Sign-in rule</HelpTip>
                                    </SortHeader>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.length === 0 && <tr><td colSpan={testing ? 7 : 6} style={cell}>No machine has been listed yet</td></tr>}
                                {table.rows.map((m) => (
                                    <tr key={m.id}>
                                        <td style={cell}>{m.name}</td>
                                        <td style={cell}>{kindWords(m)}</td>
                                        <td style={cell}>
                                            {m.state}{m.error || m.reason ? <span style={note}>{m.error || m.reason}</span> : null}
                                            {!m.helperApplies && <span style={note}>the machine only allows comparing</span>}
                                        </td>
                                        <td style={cell}>{m.accounts ?? ''}</td>
                                        <td style={cell}>{formatDateTime(m.checkedAt, 'never')}</td>
                                        {testing && (
                                            <td style={cell}>
                                                {m.os === 'windows' ? <span style={note}>not for a Windows PC</span> : (
                                                <input type="checkbox" aria-label={`Test machine ${m.name}`} checked={!!m.testMachine}
                                                    disabled={busy || (!m.testMachine && !m.helperApplies)}
                                                    onChange={(e) => {
                                                        const testMachine = e.target.checked;
                                                        onChange(() => api.put(`/resources/linux/machines/${encodeURIComponent(m.id)}`, { testMachine }, REAL));
                                                    }} />)}
                                            </td>
                                        )}
                                        <td style={cell}>
                                            {m.os === 'windows' ? <span>always applied<span style={note}>the sign-in is checked by the campus sign-in server; a removal takes effect at the next sign-in, not for a session already open</span></span> : (<>
                                            <select aria-label={`Sign-in rule of ${m.name}`} value={m.signIn} disabled={busy || m.wantedVersion < 2}
                                                onChange={(e) => {
                                                    const signIn = e.target.value;
                                                    onChange(() => api.put(`/resources/linux/machines/${encodeURIComponent(m.id)}`, { signIn }, REAL));
                                                }}>
                                                <option value="report">{RULE_WORDS.report}</option>
                                                <option value="enforce" disabled={!m.helperApplies || (m.mode !== 'test' && !linux.signInTested)}>
                                                    {RULE_WORDS.enforce}{m.mode !== 'test' && !linux.signInTested ? ' (after a test)' : ''}
                                                </option>
                                            </select>
                                            {m.wantedVersion < 2 && <span style={note}>the machine cannot do this yet</span>}
                                            </>)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <span style={note}>Before trying a change on a test machine or enforcing a sign-in rule, keep an administrator session open on that machine.</span>
                    {(linux.removedMachines || []).length > 0 && (
                        <div style={{ marginTop: '10px' }}>
                            <strong>Removed machines that still hold accounts</strong>
                            <ul style={{ margin: '4px 0' }}>
                                {newestRemovedFirst(linux.removedMachines).map((m) => (
                                    <li key={`${m.name}:${m.removedAt}`}>
                                        {m.name}, removed {formatDateTime(m.removedAt, 'on an unknown date')}:{' '}
                                        {(m.accounts || []).map((a) => `${a.name}${a.enabled ? '' : ' (switched off)'}`).join(', ')}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    <SignInReport report={linux.signInReport} />
                    <LinuxSettings settings={linux.settings} busy={busy} onChange={onChange} />
                </>
            )}
        </div>
    );
}
