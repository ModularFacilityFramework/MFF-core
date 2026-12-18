import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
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
// a small list under a heading gets its search box only when it is long (or while it is being searched)
const SEARCH_FROM = 8;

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

// One account: what is recorded and what the servers say, or the form to record it. It is a dialog over the page (the
// user's rule 4a); the form's two fields are kept per user, and Cancel, x and Escape drop them.
// subject: { userId } or { name } (a service account); label is what to call it; onClose closes the dialog.
export function LinuxPanel({ subject, label, account, onChange, busy, onClose, notice }) {
    const [looked, setLooked] = useState(null);
    const [error, setError] = useState('');
    const service = subject.userId === undefined;
    const query = service ? subject.name : subject.userId;
    const [draft, setDraft, clearDraft] = usePageState(`core.resources.linux.addDraft:${service ? 'name' : 'user'}-${query}`,
        { kind: service ? 'service' : 'university', uid: '' }, (v) => !!v && typeof v.kind === 'string' && typeof v.uid === 'string');
    const { kind, uid } = draft;
    const close = () => { clearDraft(); if (onClose) onClose(); };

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
            <Dialog title={`Linux account of ${label}`} onClose={close} width={640}>
                {notice}
                <div>
                    {account.name}, number {account.uid}, main group {account.group} ({account.gid}). {KIND_WORDS[account.kind]}.
                    {account.takenOver ? ' Taken over.' : ''}{account.windowsOnly ? ' Made for the Windows sign-in only: no Linux login (tick the Linux account to give it one).' : (account.wanted ? '' : ' Switched off.')}
                </div>
                <MachineStates details={account.status.details} />
                {(account.sessions || []).length > 0 && (
                    <div>
                        Still signed in: {account.sessions.map((s) => `${s.machine} (${s.count})`).join(', ')}.{' '}
                        {account.sessions.some((s) => s.canEnd) && (
                            <button type="button" className="mff-btn mff-btn-small" disabled={busy}
                                onClick={() => onChange(() => api.post(`/resources/linux/accounts/${account.id}/end-sessions`, {}, REAL))}>
                                End their open sessions
                            </button>
                        )}
                        <span style={note}>Programs running in those sessions are stopped. Jobs in the job system are not touched.</span>
                    </div>
                )}
                {state === 'take-over' && (
                    <button type="button" className="mff-btn" disabled={busy}
                        onClick={() => onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { takeOver: true }, REAL))}>Take over</button>
                )}
                {state === 'conflict' && account.wanted && (
                    <button type="button" className="mff-btn" disabled={busy} title="For an account that was closed by hand on a machine: MFF may open it again"
                        onClick={() => onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { reopen: true }, REAL))}>Allow re-opening</button>
                )}
            </Dialog>
        );
    }

    if (error) return <Dialog title={`Linux account of ${label}`} onClose={close} width={640}>{notice}<div role="alert" style={{ color: 'var(--danger)' }}>{error}</div></Dialog>;
    if (!looked) return <Dialog title={`Linux account of ${label}`} onClose={close} width={640}>{notice}<div style={note}>Looking on the machines…</div></Dialog>;

    const exists = looked.found.length > 0;
    const blocked = looked.problems.length > 0 || looked.machinesRead === 0;
    const needsNumber = !exists && kind === 'university';
    // the dialog closes when the account was added
    const add = async () => {
        const done = await onChange(() => api.post('/resources/linux/accounts', {
            ...(service ? { name: looked.name } : { userId: subject.userId }),
            kind,
            ...(needsNumber ? { uid: Number(uid) } : {}),
            ...(exists ? { takeOver: true } : {})
        }, REAL));
        if (done !== false) close();
    };

    return (
        <Dialog title={`Linux account of ${label}`} onClose={close} width={640}
            actions={!blocked && (
                <>
                    <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                    <button type="button" className="mff-btn mff-btn-primary" disabled={busy || (needsNumber && !uid)} onClick={add}>
                        {exists ? 'Take over' : 'Add'}
                    </button>
                </>
            )}>
            {notice}
            <strong>Linux account "{looked.name}" for {label}</strong>
            {looked.machinesRead === 0 && <div>No machine has been read yet. They are read by themselves every few minutes: look again shortly.</div>}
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
                <div className="mff-toolbar" style={{ marginTop: '6px' }}>
                    {!service && (
                        <select className="mff-input" aria-label="Kind of person" value={kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value })}>
                            <option value="university">{KIND_WORDS.university}</option>
                            <option value="outside">{KIND_WORDS.outside}</option>
                        </select>
                    )}
                    {needsNumber && (
                        <input className="mff-input" aria-label="University number" inputMode="numeric" placeholder="University number" value={uid}
                            onChange={(e) => setDraft({ ...draft, uid: e.target.value.replace(/\D/g, '') })} />
                    )}
                    {!exists && kind !== 'university' && <span style={note}>MFF picks the number.</span>}
                </div>
            )}
        </Dialog>
    );
}

const SERVICE_COLUMNS = {
    name: (a) => a.name,
    uid: { value: (a) => a.uid, type: 'number' },
    wanted: (a) => a.wanted,
    state: (a) => STATE_WORDS[a.status.state]
};

// The fourth list: accounts no person signs in to. "Add a service account" and an account's state open dialogs.
export function ServiceAccounts({ accounts, busy, onChange, notice }) {
    const [open, setOpen] = usePageState('core.resources.service.open', '', (s) => typeof s === 'string');
    const [adding, setAdding] = usePageState('core.resources.service.adding', false, (s) => typeof s === 'boolean');
    const [name, setName, clearName] = usePageState('core.resources.service.newName', '', (s) => typeof s === 'string');
    const search = useSearchedRows(accounts, { rememberAs: 'core.resources.service', fields: ['name', 'uid', (a) => STATE_WORDS[a.status.state]] });
    const table = useSortedRows(search.rows, SERVICE_COLUMNS, { rememberAs: 'core.resources.service' });
    const shown = accounts.find((a) => a.name === open) || null;
    const closeAdd = () => { clearName(); setAdding(false); };
    const lookUp = () => { const wanted = name; closeAdd(); setOpen(wanted); };

    return (
        <div>
            <div className="mff-toolbar">
                <button type="button" className="mff-btn mff-btn-primary" onClick={() => setAdding(true)}>Add a service account</button>
            </div>
            {accounts.length > 0 && <SearchBox search={search} placeholder="Search service accounts" />}
            {accounts.length > 0 && !search.rows.length ? <div style={cell}>No service account matches.</div> : (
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
                                    <button type="button" className="mff-btn mff-btn-small" aria-expanded={open === a.name} onClick={() => setOpen(a.name)}>
                                        {STATE_WORDS[a.status.state]}
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {adding && (
                <Dialog title="Add a service account" onClose={closeAdd} width={480}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeAdd}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" disabled={!name} onClick={lookUp}>Look up</button>
                        </>
                    )}>
                    <label className="mff-toolbar">Account name
                        <input className="mff-input" aria-label="Name of a service account" placeholder="Account name" value={name}
                            onChange={(e) => setName(e.target.value.trim())} />
                    </label>
                </Dialog>
            )}
            {open && <LinuxPanel key={open} subject={{ name: open }} label={open} account={shown} busy={busy} onChange={onChange} onClose={() => setOpen('')} notice={notice} />}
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

const NOT_SET = 'not set';

// The settings read as lines; "Edit settings" opens the form in a dialog. Save closes it; Cancel, x and Escape close it
// and drop what was typed; what is typed stays if the user leaves the page or reloads.
function LinuxSettings({ settings, busy, onChange }) {
    const [editing, setEditing] = usePageState('core.resources.linux.settingsEditing', false, (s) => typeof s === 'boolean');
    const [draft, setDraft, clearDraft] = usePageState('core.resources.linux.settingsDraft', null);
    const saved = {
        homeBase: settings.homeBase,
        orgGroup: settings.orgGroup ? asText([settings.orgGroup]) : '',
        managedGroups: asText(settings.managedGroups),
        protected: settings.protected.join(', ')
    };
    const form = draft || saved;
    const close = () => { clearDraft(); setEditing(false); };
    const field = (key, label, hint) => (
        <label className="mff-toolbar">
            <span style={{ display: 'inline-block', minWidth: '260px' }}>{label}</span>
            <input className="mff-input" aria-label={label} placeholder={hint} value={form[key]} onChange={(e) => setDraft({ ...form, [key]: e.target.value })} />
        </label>
    );
    const save = async () => {
        const done = await onChange(async () => {
            const res = await api.put('/resources/linux/settings', {
                homeBase: form.homeBase,
                orgGroup: form.orgGroup.trim() ? asGroup(form.orgGroup) : null,
                managedGroups: form.managedGroups.split(',').filter((s) => s.trim()).map(asGroup),
                protected: form.protected.split(',').map((s) => s.trim()).filter(Boolean)
            }, REAL);
            clearDraft();
            return res;
        });
        if (done !== false) setEditing(false);
    };
    const line = (label, value) => <div style={{ fontSize: '13px' }}>{label}: <strong>{value || NOT_SET}</strong></div>;
    return (
        <div style={{ marginTop: '10px' }}>
            <strong><HelpTip module="core" tab="resources" tipKey="linux-settings">Linux settings</HelpTip></strong>
            {line('Home folders are in', saved.homeBase)}
            {line('Main group of university accounts', saved.orgGroup)}
            {line('Extra groups for every person', saved.managedGroups)}
            {line('Names MFF must never touch', saved.protected)}
            <button type="button" className="mff-btn" style={{ marginTop: '6px' }} onClick={() => setEditing(true)}>Edit settings</button>
            {editing && (
                <Dialog title="Linux settings" onClose={close} width={640}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" disabled={busy || !draft} onClick={save}>Save settings</button>
                        </>
                    )}>
                    {field('homeBase', 'Home folders are in', '/home')}
                    {field('orgGroup', 'Main group of university accounts', 'name:number')}
                    {field('managedGroups', 'Extra groups for every person', 'name:number, name:number')}
                    {field('protected', 'Names MFF must never touch', 'name, name')}
                </Dialog>
            )}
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
    const search = useSearchedRows(pending.changes, { rememberAs: 'core.resources.linuxChanges', fields: ['name', 'machine', (c) => c.actions.map((a) => ACTION_WORDS[a] || a).join(' ')] });
    const table = useSortedRows(search.rows, CHANGE_COLUMNS, { rememberAs: 'core.resources.linuxChanges' });
    if (!pending.changes.length && !pending.blocked.length) return null;
    const apply = () => onChange(() => api.post('/resources/linux/apply', { expect: pending.hash }, REAL));
    return (
        <div style={{ marginTop: '8px' }}>
            {pending.changes.length > 0 && (
                <>
                    <strong>Changes waiting for your yes</strong>
                    {(pending.changes.length > SEARCH_FROM || search.searching) && <SearchBox search={search} placeholder="Search the changes" />}
                    {!search.rows.length ? <div style={note}>No change matches.</div> : (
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
                    )}
                    <button type="button" className="mff-btn" disabled={busy} onClick={apply}>Make these changes</button>
                    <span style={note}>On a machine being tried for the first time, keep an administrator session open.</span>
                </>
            )}
            {pending.blocked.map((b) => <div key={b.name} style={note}>Held back: {b.name} - {b.reason}</div>)}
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
    const search = useSearchedRows(report, { rememberAs: 'core.resources.signInReport', fields: ['name', 'machine', (r) => (r.allowed ? 'be let in' : 'be refused'), 'reason'] });
    const table = useSortedRows(search.rows, REPORT_COLUMNS, { rememberAs: 'core.resources.signInReport' });
    if (!report.length) return null;
    return (
        <div style={{ marginTop: '10px' }}>
            <strong>What the sign-in rules would change</strong>
            {(report.length > SEARCH_FROM || search.searching) && <SearchBox search={search} placeholder="Search the sign-in changes" />}
            {!search.rows.length ? <div style={note}>No change matches.</div> : (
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
            )}
        </div>
    );
}

// Which workstations one person, group or role may sign in to. (A Windows computer has its own tab, Windows computers.)
export function SignInPanel({ row, linux, busy, onChange, onClose, notice }) {
    const workstations = linux.machines.filter((m) => m.role === 'workstation' && m.os !== 'windows');
    const own = (id) => linux.signInTicks.some((t) => t.kind === row.kind && t.id === row.id && t.machineId === id);
    const from = (id) => (row.kind === 'user' && linux.signInFrom[row.id]?.[id]) || [];
    return (
        <Dialog title={`Workstation sign-in: ${row.name}`} onClose={onClose} width={560}>
            {notice}
            <strong>Workstations {row.name} may sign in to</strong>
            <ul style={{ margin: '4px 0', listStyle: 'none', paddingLeft: 0 }}>
                {workstations.map((m) => (
                    <li key={m.id}>
                        <label>
                            <input type="checkbox" aria-label={`Sign-in to ${m.name} for ${row.name}`} checked={own(m.id) || from(m.id).length > 0}
                                disabled={busy || (!own(m.id) && from(m.id).length > 0)}
                                onChange={(e) => onChange(() => api.put('/resources/linux/signin',
                                    { kind: row.kind, id: row.id, machineId: m.id, enabled: e.target.checked }, REAL))} />
                            {' '}{m.name}
                        </label>
                        {!own(m.id) && from(m.id).length > 0 && <span style={{ ...note, display: 'inline', marginLeft: '8px' }}>from {from(m.id).join(', ')}</span>}
                    </li>
                ))}
            </ul>
        </Dialog>
    );
}

export function LinuxMachines({ linux, busy, onChange }) {
    const [open, setOpen] = usePageState('core.resources.linux.machinesOpen', false, (s) => typeof s === 'boolean');
    const search = useSearchedRows(linux.machines, { rememberAs: 'core.resources.machines', fields: ['name', 'state', 'reason', 'error', kindWords, (m) => RULE_WORDS[m.signIn]] });
    const table = useSortedRows(search.rows, MACHINE_COLUMNS, { rememberAs: 'core.resources.machines' });
    // a test machine is only asked for while a change or the sign-in rule has still to be tried
    const testing = !(linux.testPassed && linux.signInTested);
    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '8px 10px', marginBottom: '12px' }}>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                {linux.machines.some((m) => m.mode !== 'off')
                    ? <span>MFF creates and disables Linux accounts on: <strong>{linux.machines.filter((m) => m.mode !== 'off').map((m) => (m.mode === 'test' ? `${m.name} (test)` : m.name)).join(', ')}</strong>.</span>
                    : <span>Linux accounts are only <strong>compared</strong>: MFF changes no machine.</span>}
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Machines and settings</button>
            </div>
            <PendingChanges pending={linux.pending} busy={busy} onChange={onChange} />
            {open && (
                <>
                    {linux.machines.length > 0 && <SearchBox search={search} placeholder="Search machines" />}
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
                                {table.rows.length === 0 && <tr><td colSpan={testing ? 7 : 6} style={cell}>{linux.machines.length ? 'No machine matches.' : 'No machine has been listed yet'}</td></tr>}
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
