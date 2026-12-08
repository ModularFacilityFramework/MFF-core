import React, { useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { formatDateTime } from '../dates';
import { HelpTip } from '../userHelp/HelpIcon';

// The Linux account parts of Users & Groups -> Resources: what each account is on the servers, adding or handing over
// one, the machines and the settings. Only shown where a module that manages machines is installed. Nothing here
// changes a machine: MFF compares.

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
    failed: 'failed'
};
const ACTION_WORDS = {
    create: 'create the account', 'make-home': 'make the home folder', 'add-group': 'add to a group', 'remove-group': 'remove from a group',
    disable: 'disable', enable: 'enable', record: 'note that MFF manages it'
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
                    {account.takenOver ? ' Taken over.' : ''}{account.wanted ? '' : ' Switched off.'}
                </div>
                <MachineStates details={account.status.details} />
                {state === 'take-over' && (
                    <button type="button" disabled={busy} onClick={() => {
                        if (window.confirm(`The account "${account.name}" is already on a server. Let MFF take it over?`)) {
                            onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { takeOver: true }, REAL));
                        }
                    }}>Take over</button>
                )}
                {state === 'conflict' && account.wanted && (
                    <button type="button" disabled={busy} onClick={() => {
                        if (window.confirm(`If "${account.name}" was closed by hand on a machine, allow MFF to open it again?`)) {
                            onChange(() => api.put(`/resources/linux/accounts/${account.id}`, { reopen: true }, REAL));
                        }
                    }}>Allow re-opening</button>
                )}
            </div>
        );
    }

    if (error) return <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>;
    if (!looked) return <div style={note}>Looking on the machines…</div>;

    const exists = looked.found.length > 0;
    const blocked = looked.problems.length > 0 || looked.machinesRead === 0;
    const needsNumber = !exists && kind === 'university';
    const add = () => {
        if (exists && !window.confirm(`Take over the existing account "${looked.name}" (number ${looked.found[0].uid}) for ${label}?`)) return;
        onChange(() => api.post('/resources/linux/accounts', {
            ...(service ? { name: looked.name } : { userId: subject.userId }),
            kind,
            ...(needsNumber ? { uid: Number(uid) } : {}),
            ...(exists ? { takeOver: true } : {})
        }, REAL));
    };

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
const MACHINE_COLUMNS = {
    name: (m) => m.name,
    role: (m) => ROLE_WORDS[m.role] || m.role,
    state: (m) => m.state,
    accounts: { value: (m) => m.accounts, type: 'number' },
    checked: { value: (m) => m.checkedAt, type: 'date' }
};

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

export function LinuxMachines({ linux, busy, onChange }) {
    const [open, setOpen] = usePageState('core.resources.linux.machinesOpen', false, (s) => typeof s === 'boolean');
    const table = useSortedRows(linux.machines, MACHINE_COLUMNS, { rememberAs: 'core.resources.machines' });
    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '8px 10px', marginBottom: '12px' }}>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                <span>Linux accounts are only <strong>compared</strong>: MFF changes no machine yet.</span>
                <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>Machines and settings</button>
                <button type="button" disabled={busy || linux.checking} onClick={() => onChange(() => api.post('/resources/linux/check', {}, REAL))}>
                    {linux.checking ? 'Checking…' : 'Check machines now'}
                </button>
            </div>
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
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.length === 0 && <tr><td colSpan={5} style={cell}>No machine has been listed yet</td></tr>}
                                {table.rows.map((m) => (
                                    <tr key={m.id}>
                                        <td style={cell}>{m.name}</td>
                                        <td style={cell}>{ROLE_WORDS[m.role] || m.role}</td>
                                        <td style={cell}>{m.state}{m.error || m.reason ? <span style={note}>{m.error || m.reason}</span> : null}</td>
                                        <td style={cell}>{m.accounts ?? ''}</td>
                                        <td style={cell}>{formatDateTime(m.checkedAt, 'never')}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <LinuxSettings settings={linux.settings} busy={busy} onChange={onChange} />
                </>
            )}
        </div>
    );
}
