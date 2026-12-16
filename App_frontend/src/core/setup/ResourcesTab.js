import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { usePageState } from '../hooks/usePageState';
import { HelpIcon, HelpTip } from '../userHelp/HelpIcon';
import { levelLabel } from './access/types';
import { LinuxPanel, ServiceAccounts, LinuxMachines, SignInPanel, STATE_WORDS } from './LinuxResources';
import { JobPanel, JobNodes, JOB_WORDS, jobTick } from './JobResources';
import WindowsComputers from './WindowsComputers';

// Users & Groups -> Resources (developer/administrator): what one person, group or role gets. The same grants as the
// Setup screens (Modules and Access), seen the other way round. Each tick changes one grant, then the list is read
// again; it is also read again when the window gets the focus, so changes made elsewhere show.

// Access administration goes out as the real developer, never as a viewed ("view as") person.
const REAL = { __realToken: true };
const LISTS = [['users', 'Users', 'user'], ['groups', 'Groups', 'group'], ['roles', 'Roles', 'role']];
const APP_PAGES = 'core:pages';
const LINUX = 'core:linux';
const SERVICE = 'service';      // the fourth list, only with Linux accounts
const WINDOWS = 'windows';      // the last: who may sign in to each Windows computer (always there, whatever is listed)
const SIGNIN = 'core:signin';
const JOBS = 'core:jobs';

const cell = { textAlign: 'left', padding: '8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const middle = { ...cell, textAlign: 'center' };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };
const small = { fontSize: '11px', padding: '1px 6px', marginLeft: '6px', cursor: 'pointer' };

const hasModule = (row, moduleId) => {
    const tick = row.modules[moduleId];
    return !!tick && (row.fixedBy.length > 0 || tick.own || tick.from.length > 0);
};
const hasStorage = (row) => row.storage.own || row.storage.from.length > 0;

function columnsFor(list, modules, linuxOf, workstationsOf, jobsOf) {
    return {
        ...(jobsOf ? { jobs: jobsOf } : {}),
        ...(linuxOf ? { linux: linuxOf } : {}),
        ...(workstationsOf ? { workstations: { value: workstationsOf, type: 'number' } } : {}),
        name: (r) => r.name,
        ...(list === 'users'
            ? { group: (r) => r.group, login: (r) => r.login.enabled }
            : { members: { value: (r) => r.members, type: 'number' } }),
        ...Object.fromEntries(modules.filter((m) => !m.private).map((m) => [`module:${m.id}`, (r) => hasModule(r, m.id)])),
        ...(list === 'roles' ? { appPages: { value: (r) => r.appPages.filter((p) => p.open).length, type: 'number' } } : {}),
        storage: hasStorage
    };
}

const PAGE_COLUMNS = {
    page: (p) => p.label,
    own: (p) => p.own,
    level: { value: (p) => ['none', 'read', 'write'].indexOf(p.level), type: 'number' }
};

const NOT_KNOWN = 'No answer came back in time, so it is not known whether the change was made: it may still be going on. Look at the list again in a few minutes.';

// what the screen says when a change did not come back as done
const failureText = (err) => {
    // no answer at all, or the web server gave up waiting: the app server may still be doing it
    const unanswered = !err.response || [502, 503, 504].includes(err.response.status);
    return err.response?.data?.message || (unanswered ? NOT_KNOWN : 'The change was not saved.');
};

function PagesPanel({ row, mod, data, busy, onSet }) {
    const table = useSortedRows(data ? data.pages : [], PAGE_COLUMNS, { rememberAs: 'core.resources.pagesTable' });
    if (!data) return <div style={note}>Loading…</div>;
    return (
        <div>
            <strong>{mod.label}: pages for {row.name}</strong>
            {!data.hasModule && (
                <span style={note}>
                    {row.kind === 'user'
                        ? 'This person does not have the module, so no page opens. Tick the module first.'
                        : `This ${row.kind} does not have the module: these settings count for members who get it another way.`}
                </span>
            )}
            <table style={{ borderCollapse: 'collapse', marginTop: '6px' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="page" style={cell}>Page</SortHeader>
                        <SortHeader table={table} column="own" style={cell}>Set here</SortHeader>
                        <SortHeader table={table} column="level" style={cell}>Has now</SortHeader>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((page) => (
                        <tr key={page.key}>
                            <td style={cell}>{page.label}{page.admin && <span style={note}>setup page</span>}</td>
                            <td style={cell}>
                                <select aria-label={`${page.label} for ${row.name}`} value={page.own || ''}
                                    disabled={busy || data.fixed} onChange={(e) => onSet(page.key, e.target.value || null)}>
                                    <option value="">Not set here</option>
                                    <option value="none">None</option>
                                    {data.accessLevels && <option value="read">Look only</option>}
                                    <option value="write">{levelLabel('write', data.accessLevels)}</option>
                                </select>
                            </td>
                            <td style={cell}>
                                {levelLabel(page.level, data.accessLevels)}
                                <span style={note}>{page.from}</span>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function ResourcesTab() {
    const [chosen, setList] = usePageState('core.resources.list', 'users', [...LISTS.map(([key]) => key), SERVICE, WINDOWS]);
    const [search, setSearch] = usePageState('core.resources.search', '', (s) => typeof s === 'string');
    const [open, setOpen] = usePageState('core.resources.open', null,
        (s) => s === null || (!!s && typeof s.kind === 'string' && typeof s.id === 'number' && typeof s.module === 'string'));
    const [data, setData] = useState(null);
    const [pages, setPages] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [linux, setLinux] = useState(null);
    const [jobs, setJobs] = useState(null);
    // each Windows computer is saved on its own: which are running, and what each last answered
    const [saving, setSaving] = useState({});
    const [answers, setAnswers] = useState({});
    const latest = useRef(0);
    const latestLinux = useRef(0);
    const list = chosen === SERVICE && linux && !linux.available ? 'users' : chosen;

    const loadLinux = useCallback(async () => {
        const asked = ++latestLinux.current;
        let read;
        try {
            const res = await api.get('/resources/linux', REAL);
            read = res.data && res.data.available ? res.data : { available: false };
        } catch (_) {
            read = { available: false };     // the rest of the tab works without it
        }
        if (asked === latestLinux.current) setLinux(read);     // two saves can end together: the newest reading stays
    }, []);

    const loadJobs = useCallback(async () => {
        try {
            const res = await api.get('/resources/jobs', REAL);
            setJobs(res.data && res.data.available ? res.data : null);
        } catch (_) {
            setJobs(null);
        }
    }, []);

    const load = useCallback(async () => {
        const asked = ++latest.current;
        loadLinux();
        loadJobs();
        if (list === SERVICE || list === WINDOWS) return;
        try {
            const res = await api.get('/resources', { ...REAL, params: { list } });
            if (asked === latest.current) setData(res.data);
        } catch (err) {
            if (asked === latest.current) setError(err.response?.data?.message || 'Could not read the list.');
        }
    }, [list, loadLinux, loadJobs]);

    useEffect(() => {
        load();
        window.addEventListener('focus', load);
        return () => window.removeEventListener('focus', load);
    }, [load]);

    // while the machines are being read, or a Windows computer is being saved or set up, look again until it is done
    useEffect(() => {
        if (!linux) return undefined;
        const computers = linux.windows?.computers || [];
        const soon = linux.checking || computers.some((c) => c.saving);
        if (!soon && !computers.some((c) => c.setup?.running)) return undefined;
        const timer = setTimeout(loadLinux, soon ? 3000 : 5000);     // a setup takes minutes
        return () => clearTimeout(timer);
    }, [linux, loadLinux]);

    const ready = !!data && data.list === list;
    const modules = ready ? data.modules : [];
    const rows = ready ? data.rows : [];
    const wanted = search.trim().toLowerCase();
    const found = wanted
        ? rows.filter((r) => [r.name, r.username, r.group, ...(r.roles || [])].some((v) => String(v || '').toLowerCase().includes(wanted)))
        : rows;
    const withLinux = !!linux && !!linux.available;
    const accountOf = (row) => (withLinux ? linux.accounts.find((a) => a.userId === row.id) || null : null);
    const wished = (row) => (withLinux && linux.wishedBy[row.id]) || [];
    const linuxTick = (row) => (row.kind === 'user'
        ? !!accountOf(row)?.wanted
        : withLinux && linux.grants[`${row.kind}s`].includes(row.id));
    const workstations = withLinux ? linux.machines.filter((m) => m.role === 'workstation' && m.os !== 'windows') : [];
    const signInCount = (row) => workstations.filter((m) => linux.signInTicks.some((x) => x.kind === row.kind && x.id === row.id && x.machineId === m.id)
        || (row.kind === 'user' && linux.signInFrom[row.id]?.[m.id])).length;
    const jobsOn = (row) => (row.kind === 'user' ? jobTick(jobs.people[row.id]) : jobs.grants[`${row.kind}s`].includes(row.id));
    const table = useSortedRows(found,
        columnsFor(list, modules, withLinux ? linuxTick : null, workstations.length ? signInCount : null, jobs ? jobsOn : null),
        { rememberAs: `core.resources.${list}` });

    // The open pages of one row: read again whenever the list is.
    const openKey = open && ![APP_PAGES, LINUX, SIGNIN, JOBS].includes(open.module) ? `${open.kind}:${open.id}:${open.module}` : '';
    useEffect(() => {
        if (!openKey || !data) return undefined;
        let wantedStill = true;
        const [kind, id, ...module] = openKey.split(':');
        api.get('/resources/pages', { ...REAL, params: { kind, id: Number(id), module: module.join(':') } })
            .then((res) => { if (wantedStill) setPages({ key: openKey, ...res.data }); })
            .catch(() => { if (wantedStill) setPages(null); });
        return () => { wantedStill = false; };
    }, [openKey, data]);

    const change = async (what) => {
        setBusy(true);
        setError('');
        setMessage('');
        try {
            const res = await what();
            if (res?.data?.message) setMessage(res.data.message);
        } catch (err) {
            setError(failureText(err));
        }
        await load();
        setBusy(false);
    };

    // A change of one Windows computer: it holds only that computer, and its answer is shown there.
    const changeComputer = async (id, what) => {
        setSaving((now) => ({ ...now, [id]: true }));
        setAnswers((now) => ({ ...now, [id]: null }));
        let answer = null;
        try {
            const res = await what();
            if (res?.data?.message) answer = { text: res.data.message };
        } catch (err) {
            answer = { text: failureText(err), failed: true };
        }
        await loadLinux();
        setAnswers((now) => ({ ...now, [id]: answer }));
        setSaving((now) => ({ ...now, [id]: false }));
    };

    const setGrant = (row, moduleId, level, pageKey) => change(() => api.patch('/modules-management/grants', {
        keepOthers: true,
        changes: [{ moduleId, ...(pageKey ? { pageKey } : {}), subjectType: row.kind, subjectId: row.id, level }]
    }, REAL));

    const setStorage = (row, enabled) => change(() => api.put('/resources/storage', { kind: row.kind, id: row.id, enabled }, REAL));

    const setLogin = (row, enabled) => {
        // the one thing here that cannot be got back
        if (!enabled && !window.confirm(`Stop ${row.name} signing in? Their password and two-factor sign-in are deleted and they are signed out everywhere.`)) return;
        change(() => api.put(`/users/${row.id}/login`, { enabled }, REAL));
    };

    const setLinuxTick = (row, enabled) => {
        if (row.kind !== 'user') {
            change(() => api.put('/resources/linux/grants', { kind: row.kind, id: row.id, enabled }, REAL));
            return;
        }
        const account = accountOf(row);
        if (!account) {      // nothing is recorded until the account has been looked at
            setOpen({ kind: row.kind, id: row.id, module: LINUX });
            return;
        }
        change(() => api.put(`/resources/linux/accounts/${account.id}`, { wanted: enabled }, REAL));
    };

    // a person is added or blocked in their panel, where it shows what would be run
    const setJobsTick = (row, enabled) => {
        if (row.kind === 'user') setOpen({ kind: row.kind, id: row.id, module: JOBS });
        else change(() => api.put('/resources/jobs/grants', { kind: row.kind, id: row.id, enabled }, REAL));
    };

    const toggleOpen = (row, module) => {
        const same = open && open.kind === row.kind && open.id === row.id && open.module === module;
        setOpen(same ? null : { kind: row.kind, id: row.id, module });
    };
    const isOpen = (row) => !!open && open.kind === row.kind && open.id === row.id;

    const columnCount = 3 + (list === 'users' ? 1 : 0) + (list === 'roles' ? 1 : 0) + (withLinux ? 1 : 0) + (workstations.length ? 1 : 0) + (jobs ? 1 : 0) + modules.length;
    const lists = [...LISTS, ...(withLinux ? [[SERVICE, 'Service accounts']] : []), [WINDOWS, 'Windows computers']];

    return (
        <div>
            <h2>Resources<HelpIcon module="core" page="resources" /></h2>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
                {lists.map(([key, label]) => (
                    <button key={key} type="button" aria-pressed={list === key} onClick={() => setList(key)}
                        style={{ padding: '6px 14px', fontWeight: list === key ? 'bold' : 'normal', border: `1px solid ${list === key ? 'var(--brand)' : 'var(--line)'}`, borderRadius: '4px', cursor: 'pointer' }}>
                        {label}
                    </button>
                ))}
                {list !== WINDOWS && (
                    <input type="search" aria-label="Search" placeholder="Search…" value={search}
                        onChange={(e) => setSearch(e.target.value)} style={{ padding: '6px 10px', minWidth: '220px' }} />
                )}
            </div>

            {error && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '8px' }}>{error}</div>}
            {message && <div role="status" style={{ marginBottom: '8px' }}>{message}</div>}
            {withLinux && <LinuxMachines linux={linux} busy={busy} onChange={change} />}
            {jobs && <JobNodes jobs={jobs} busy={busy} onChange={change} />}

            {list === WINDOWS ? (linux
                ? <WindowsComputers linux={linux} saving={saving} answers={answers} onChange={changeComputer} onRead={loadLinux} />
                : <div>Loading…</div>
            ) : list === SERVICE ? (withLinux
                ? <ServiceAccounts accounts={linux.accounts.filter((a) => a.userId === null)} search={search} busy={busy} onChange={change} />
                : <div>Loading…</div>
            ) : !ready ? <div>Loading…</div> : (
                <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr>
                                <SortHeader table={table} column="name" style={cell}>Name</SortHeader>
                                {list === 'users'
                                    ? <SortHeader table={table} column="group" style={cell}>Group</SortHeader>
                                    : <SortHeader table={table} column="members" style={cell}>Members</SortHeader>}
                                {modules.map((m) => (
                                    <SortHeader key={m.id} table={table} column={`module:${m.id}`} label={m.label} style={middle}>{m.label}</SortHeader>
                                ))}
                                {list === 'roles' && (
                                    <SortHeader table={table} column="appPages" label="App pages" style={middle}>
                                        <HelpTip module="core" tab="resources" tipKey="app-pages">App pages</HelpTip>
                                    </SortHeader>
                                )}
                                <SortHeader table={table} column="storage" label="Server Storage" style={middle}>
                                    <HelpTip module="core" tab="resources" tipKey="server-storage">Server Storage</HelpTip>
                                </SortHeader>
                                {withLinux && (
                                    <SortHeader table={table} column="linux" label="Linux account" style={middle}>
                                        <HelpTip module="core" tab="resources" tipKey="linux-account">Linux account</HelpTip>
                                    </SortHeader>
                                )}
                                {workstations.length > 0 && (
                                    <SortHeader table={table} column="workstations" label="Workstation sign-in" style={middle}>
                                        <HelpTip module="core" tab="resources" tipKey="workstation-sign-in">Workstation sign-in</HelpTip>
                                    </SortHeader>
                                )}
                                {jobs && (
                                    <SortHeader table={table} column="jobs" label={jobs.label} style={middle}>
                                        <HelpTip module="core" tab="resources" tipKey="job-system">{jobs.label}</HelpTip>
                                    </SortHeader>
                                )}
                                {list === 'users' && (
                                    <SortHeader table={table} column="login" label="Sign-in" style={middle}>
                                        <HelpTip module="core" tab="resources" tipKey="sign-in">Sign-in</HelpTip>
                                    </SortHeader>
                                )}
                            </tr>
                        </thead>
                        <tbody>
                            {table.rows.length === 0 && (
                                <tr><td colSpan={columnCount} style={middle}>{wanted && rows.length > 0 ? 'Nothing matches the search' : `No ${list}`}</td></tr>
                            )}
                            {table.rows.map((row) => {
                                const fixed = row.fixedBy.length > 0;
                                const noLogin = row.kind === 'user' && !row.login.enabled;
                                const openModule = isOpen(row) ? modules.find((m) => m.id === open.module) : null;
                                return (
                                    <React.Fragment key={row.id}>
                                        <tr>
                                            <td style={cell}>
                                                {row.name}
                                                {row.kind === 'user' && <span style={note}>{row.username}{row.active ? '' : ' (inactive)'}</span>}
                                            </td>
                                            <td style={cell}>{list === 'users' ? row.group : row.members}</td>
                                            {modules.map((m) => {
                                                if (m.private) {
                                                    return <td key={m.id} style={middle}><span style={note} title="Private: only the accounts it names. Not set here.">private</span></td>;
                                                }
                                                const tick = row.modules[m.id];
                                                const inherited = !fixed && !tick.own && tick.from.length > 0;
                                                return (
                                                    <td key={m.id} style={{ ...middle, opacity: noLogin ? 0.5 : 1 }}
                                                        title={noLogin ? 'No sign-in: counts when this person can sign in' : undefined}>
                                                        <input type="checkbox" aria-label={`${m.label} for ${row.name}`} checked={hasModule(row, m.id)}
                                                            disabled={busy || fixed || inherited}
                                                            onChange={(e) => setGrant(row, m.id, e.target.checked ? 'write' : null)} />
                                                        {m.pages.length > 0 && (
                                                            <button type="button" style={small} aria-expanded={openModule === m}
                                                                aria-label={`Pages of ${m.label} for ${row.name}`} onClick={() => toggleOpen(row, m.id)}>
                                                                pages
                                                            </button>
                                                        )}
                                                        {fixed && <span style={note}>always</span>}
                                                        {inherited && <span style={note}>from {tick.from.join(', ')}</span>}
                                                    </td>
                                                );
                                            })}
                                            {list === 'roles' && (
                                                <td style={middle}>
                                                    <button type="button" style={small} aria-expanded={isOpen(row) && open.module === APP_PAGES}
                                                        aria-label={`App pages of ${row.name}`} onClick={() => toggleOpen(row, APP_PAGES)}>
                                                        {row.appPages.filter((p) => p.open).length} of {row.appPages.length}
                                                    </button>
                                                </td>
                                            )}
                                            <td style={middle}>
                                                <input type="checkbox" aria-label={`Server storage for ${row.name}`} checked={hasStorage(row)}
                                                    disabled={busy || (!row.storage.own && row.storage.from.length > 0)}
                                                    onChange={(e) => setStorage(row, e.target.checked)} />
                                                {!row.storage.own && row.storage.from.length > 0 && <span style={note}>from {row.storage.from.join(', ')}</span>}
                                            </td>
                                            {withLinux && (
                                                <td style={middle}>
                                                    <input type="checkbox" aria-label={`Linux account for ${row.name}`} checked={linuxTick(row)}
                                                        disabled={busy || (row.kind === 'user' && row.login.pending)}
                                                        onChange={(e) => setLinuxTick(row, e.target.checked)} />
                                                    {row.kind === 'user' && accountOf(row) && (
                                                        <button type="button" style={small} aria-expanded={isOpen(row) && open.module === LINUX}
                                                            aria-label={`Linux account details of ${row.name}`} onClick={() => toggleOpen(row, LINUX)}>
                                                            {STATE_WORDS[accountOf(row).status.state]}
                                                        </button>
                                                    )}
                                                    {row.kind === 'user' && !accountOf(row) && wished(row).length > 0 && (
                                                        <span style={note}>to be added: {wished(row).join(', ')}</span>
                                                    )}
                                                </td>
                                            )}
                                            {workstations.length > 0 && (
                                                <td style={middle}>
                                                    <button type="button" style={small} aria-expanded={isOpen(row) && open.module === SIGNIN}
                                                        aria-label={`Workstations of ${row.name}`} onClick={() => toggleOpen(row, SIGNIN)}>
                                                        {signInCount(row)} of {workstations.length}
                                                    </button>
                                                </td>
                                            )}
                                            {jobs && (
                                                <td style={middle}>
                                                    <input type="checkbox" aria-label={`${jobs.label} for ${row.name}`} checked={jobsOn(row)}
                                                        disabled={busy || (row.kind === 'user' && row.login.pending)}
                                                        onChange={(e) => setJobsTick(row, e.target.checked)} />
                                                    {row.kind === 'user' && jobs.people[row.id] && (
                                                        <button type="button" style={small} aria-expanded={isOpen(row) && open.module === JOBS}
                                                            aria-label={`${jobs.label} details of ${row.name}`} onClick={() => toggleOpen(row, JOBS)}>
                                                            {JOB_WORDS[jobs.people[row.id].state]}
                                                        </button>
                                                    )}
                                                    {row.kind === 'user' && !jobsOn(row) && jobs.wishedBy[row.id] && (
                                                        <span style={note}>to be added: {jobs.wishedBy[row.id].join(', ')}</span>
                                                    )}
                                                </td>
                                            )}
                                            {list === 'users' && (
                                                <td style={middle}>
                                                    <input type="checkbox" aria-label={`Sign-in for ${row.name}`} checked={row.login.enabled}
                                                        disabled={busy || row.login.pending || row.id === data.self}
                                                        onChange={(e) => setLogin(row, e.target.checked)} />
                                                    {row.login.pending && <span style={note}>awaiting approval</span>}
                                                </td>
                                            )}
                                        </tr>
                                        {openModule && !openModule.private && (
                                            <tr>
                                                <td colSpan={columnCount} style={{ ...cell, background: 'var(--surface-alt)' }}>
                                                    <PagesPanel row={row} mod={openModule} busy={busy}
                                                        data={pages && pages.key === openKey ? pages : null}
                                                        onSet={(pageKey, level) => setGrant(row, openModule.id, level, pageKey)} />
                                                </td>
                                            </tr>
                                        )}
                                        {withLinux && row.kind === 'user' && isOpen(row) && open.module === LINUX && (
                                            <tr>
                                                <td colSpan={columnCount} style={{ ...cell, background: 'var(--surface-alt)' }}>
                                                    <LinuxPanel subject={{ userId: row.id }} label={row.name} account={accountOf(row)} busy={busy} onChange={change} />
                                                </td>
                                            </tr>
                                        )}
                                        {workstations.length > 0 && isOpen(row) && open.module === SIGNIN && (
                                            <tr>
                                                <td colSpan={columnCount} style={{ ...cell, background: 'var(--surface-alt)' }}>
                                                    <SignInPanel row={row} linux={linux} busy={busy} onChange={change} />
                                                </td>
                                            </tr>
                                        )}
                                        {jobs && row.kind === 'user' && isOpen(row) && open.module === JOBS && (
                                            <tr>
                                                <td colSpan={columnCount} style={{ ...cell, background: 'var(--surface-alt)' }}>
                                                    <JobPanel key={row.id} row={row} jobs={jobs} linuxAccount={accountOf(row)} busy={busy} onChange={change} />
                                                </td>
                                            </tr>
                                        )}
                                        {row.kind === 'role' && isOpen(row) && open.module === APP_PAGES && (
                                            <tr>
                                                <td colSpan={columnCount} style={{ ...cell, background: 'var(--surface-alt)' }}>
                                                    <strong>App pages for {row.name}</strong>
                                                    <span style={note}>Change these in Setup, Preferences, Access.</span>
                                                    <ul style={{ margin: '6px 0 0' }}>
                                                        {row.appPages.map((p) => <li key={p.name}>{p.name}: {p.open ? 'open' : 'not open'}</li>)}
                                                    </ul>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}

export default ResourcesTab;
