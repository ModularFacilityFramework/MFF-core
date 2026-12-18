// A person needs a project before they can do anything in a project module, so approving a registration offers one in
// the same step (administrators and developers): a new project they own, and/or read or write access to existing ones.
// Always offered, never required. The projects belong to the module that provides them; core sends it the choice after
// the account is approved (all or nothing, and it can be tried again). Also here: the facility setting about who may
// create projects. The choice being typed is part of the saved page state.
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import { notifyProjectsChanged } from '../projectsClient';
import LinuxAccountText, { useLinuxAccounts } from './LinuxAccount';
import { HelpTip } from '../userHelp/HelpIcon';

const serverMessage = (err, fallback) => (err && err.response && err.response.data && err.response.data.message) || fallback;
const ACCESS_TEXT = { none: 'none', read: 'read', write: 'write', owner: 'owner' };

export const EMPTY_PROJECT_CHOICE = { createProject: false, title: '', description: '', grants: {}, search: '' };
export const choiceOf = (value) => ({ ...EMPTY_PROJECT_CHOICE, ...(value && typeof value === 'object' ? value : {}) });

const OPTION_COLUMNS = {
    number: { value: (p) => p.number, type: 'text' },
    title: { value: (p) => p.title, type: 'text' },
    owner: { value: (p) => p.owner_label, type: 'text' },
    current: { value: (p) => ACCESS_TEXT[p.target_access], type: 'text' }
};

// What to send, from what is on screen. A grant for a project that is no longer offered is left out.
// -> { body: null } nothing chosen | { body } | { problem }
export function assignmentBody(value, projects) {
    const choice = choiceOf(value);
    if (choice.createProject && !choice.title.trim()) return { problem: 'Enter a title for the new project, or untick "Create a new project".' };
    const grants = (projects || [])
        .filter((p) => choice.grants[String(p.id)] === 'read' || choice.grants[String(p.id)] === 'write')
        .map((p) => ({ project_id: p.id, access: choice.grants[String(p.id)] }));
    const create = choice.createProject ? { title: choice.title.trim(), description: choice.description.trim() } : null;
    return { body: create || grants.length ? { create, grants } : null };
}

export async function applyProject(userId, body) {
    const res = await api.post(`/users/${userId}/project-assignment`, body);
    notifyProjectsChanged();
    return res.data;
}

export const projectDoneText = (done) => [
    done && done.created ? `Project "${done.created.title}" created for them.` : '',
    done && done.granted ? `Access given to ${done.granted} project${done.granted === 1 ? '' : 's'}.` : ''
].filter(Boolean).join(' ');

// The projects that can be offered for this account: { state: 'loading' | 'ready' | 'unavailable' | 'error', projects }
export function useProjectOptions(userId) {
    const [result, setResult] = useState({ state: 'loading', projects: [], error: '', userId: null });
    const [again, setAgain] = useState(0);
    useEffect(() => {
        if (!userId) return undefined;
        let cancelled = false;
        const set = (next) => { if (!cancelled) setResult({ projects: [], error: '', ...next, userId }); };
        set({ state: 'loading' });
        api.get(`/users/${userId}/project-options`, { cache: false })
            .then((res) => set(res.data && res.data.available === true
                ? { state: 'ready', projects: Array.isArray(res.data.projects) ? res.data.projects : [] }
                : { state: 'unavailable' }))
            .catch((err) => set(err && err.response && err.response.status === 404
                ? { state: 'unavailable' } : { state: 'error', error: serverMessage(err, 'Could not load the projects.') }));
        return () => { cancelled = true; };
    }, [userId, again]);
    const retry = useCallback(() => setAgain((n) => n + 1), []);
    const current = result.userId === userId ? result : { state: 'loading', projects: [], error: '' };
    return { ...current, retry };
}

export function ProjectAssignmentFields({ projects, value, onChange }) {
    const choice = choiceOf(value);
    const set = (patch) => onChange({ ...choice, ...patch });
    const needle = choice.search.trim().toLowerCase();
    const shown = projects.filter((p) => !needle || `${p.number || ''} ${p.title || ''} ${p.owner_label || ''}`.toLowerCase().includes(needle));
    const columns = { ...OPTION_COLUMNS, give: { value: (p) => choice.grants[String(p.id)] || '', type: 'text' } };
    const table = useSortedRows(shown, columns, { rememberAs: 'core.users.approval.projects' });
    const chosen = projects.filter((p) => choice.grants[String(p.id)]).length;
    const grant = (id, access) => {
        const grants = { ...choice.grants };
        if (access) grants[String(id)] = access;
        else delete grants[String(id)];
        set({ grants });
    };
    return (
        <div data-testid="project-assignment">
            <label style={{ display: 'block', marginBottom: '6px' }}>
                <input type="checkbox" checked={choice.createProject} onChange={(e) => set({ createProject: e.target.checked })} style={{ marginRight: '8px' }} />
                Create a new project for them (they are its owner)
            </label>
            {choice.createProject && (
                <div style={{ marginLeft: '24px', maxWidth: '560px' }}>
                    <input className="mff-input mff-input-block mff-field" value={choice.title} onChange={(e) => set({ title: e.target.value })} placeholder="Project title" aria-label="Project title for them" />
                    <textarea className="mff-input mff-input-block mff-field" value={choice.description} onChange={(e) => set({ description: e.target.value })} placeholder="Description (optional)" aria-label="Project description for them" rows={2} />
                </div>
            )}
            <p style={{ margin: '10px 0 6px' }}><strong>Give access to existing projects</strong>{chosen > 0 ? ` (${chosen} chosen)` : ''}</p>
            {projects.length === 0 ? <p style={{ color: 'var(--ink-muted)' }}>There is no existing project to give access to.</p> : (
                <>
                    <SearchBox value={choice.search} onChange={(text) => set({ search: text })} placeholder="Search number, title or owner" label="Search projects to give access to" />
                    <div style={{ maxHeight: '300px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '4px' }}>
                        <table className="mff-table">
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="number">Number</SortHeader>
                                    <SortHeader table={table} column="title">Project</SortHeader>
                                    <SortHeader table={table} column="owner">Owner</SortHeader>
                                    <SortHeader table={table} column="current">Has now</SortHeader>
                                    <SortHeader table={table} column="give">Give</SortHeader>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((p) => (
                                    <tr key={p.id}>
                                        <td>{p.number || p.id}</td>
                                        <td>{p.title}</td>
                                        <td>{p.owner_label}</td>
                                        <td>{ACCESS_TEXT[p.target_access] || 'none'}</td>
                                        <td>
                                            <select className="mff-input" value={choice.grants[String(p.id)] || ''} disabled={p.target_access === 'owner'} aria-label={`Access to ${p.title}`}
                                                onChange={(e) => grant(p.id, e.target.value)}>
                                                <option value="">no change</option>
                                                <option value="read">read</option>
                                                <option value="write">write</option>
                                            </select>
                                        </td>
                                    </tr>
                                ))}
                                {table.rows.length === 0 && <tr><td colSpan={5}>No project matches.</td></tr>}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </div>
    );
}

// "Approve" for one waiting registration, with the project step.
//   state = { userId, project, approved, failure }   (saved by the caller)
// approved: the account is already approved and only the project step is left (it failed, or the page was reloaded).
export function ApprovalPanel({ user, state, onChange, onClose, onDone }) {
    const { userId, approved } = state;
    const options = useProjectOptions(userId);
    const linuxAccounts = useLinuxAccounts([userId], !approved);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const choice = choiceOf(state.project);
    const ready = options.state === 'ready';
    const { body, problem } = ready ? assignmentBody(choice, options.projects) : { body: null };
    const name = user ? `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username : `user #${userId}`;
    const failure = error || state.failure || '';

    // `withProject` false: approve only (or, once approved, leave it at that)
    const confirm = async (withProject) => {
        if (withProject && problem) { setError(problem); return; }
        setBusy(true);
        setError('');
        let done = approved;
        const said = approved ? [] : [`${name} is approved.`];
        try {
            if (!done) {
                await api.post(`/users/${userId}/approve`, {});
                done = true;
            }
            if (withProject && body) said.push(projectDoneText(await applyProject(userId, body)));
            onDone(said.filter(Boolean).join(' '));
        } catch (err) {
            if (done) {
                const text = `Approved. The project step failed: ${serverMessage(err, 'the server could not do it.')}`;
                onChange({ ...state, approved: true, failure: text });
            } else {
                setError(serverMessage(err, 'Failed to approve user. Please try again.'));
            }
        } finally {
            setBusy(false);
        }
    };
    const set = (project) => { setError(''); onChange({ ...state, project, failure: '' }); };
    // A dialog over the user list. Cancel (Skip once approved), the x and Escape close it and drop the choice.
    return (
        <Dialog
            title={approved ? `Give ${name} a project` : `Approve ${name}`}
            width={820}
            onClose={onClose}
            actions={(
                <>
                    <button type="button" className="mff-btn" disabled={busy} onClick={onClose}>{approved ? 'Skip' : 'Cancel'}</button>
                    {!approved && <button type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={() => confirm(false)}>Approve without a project</button>}
                    {(!!body || !!problem) && (
                        <button type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={() => confirm(true)}>
                            {approved ? 'Set up the project' : 'Approve and set up the project'}
                        </button>
                    )}
                </>
            )}
        >
            {user && !approved && <p>{user.requested_username || user.username}, {user.requested_email || user.email}</p>}
            {!approved && (
                <p><HelpTip module="core" tab="users" tipKey="linux-account">Linux account</HelpTip>: <LinuxAccountText entry={linuxAccounts[userId]} /></p>
            )}
            {failure && <div role="alert" className="mff-error">{failure}</div>}
            {options.state === 'loading' && <div role="status" className="mff-loading">Loading projects...</div>}
            {options.state === 'error' && (
                <div role="alert" className="mff-error">{options.error} <button type="button" className="mff-btn mff-btn-small" onClick={options.retry}>Try again</button></div>
            )}
            {options.state === 'unavailable' && <p>Projects are not available at the moment.</p>}
            {ready && (
                <>
                    <h3>Project (optional)</h3>
                    <p className="mff-hint">They need a project they can write to before they can start work in a project module.</p>
                    <ProjectAssignmentFields projects={options.projects} value={choice} onChange={set} />
                </>
            )}
        </Dialog>
    );
}

// "People who already have a project may create more": shown to administrators and developers when projects exist.
export function ProjectCreationSetting() {
    const [value, setValue] = useState(null);
    const [error, setError] = useState('');
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const provider = await api.get('/projects/provider');
                if (!provider || !provider.data || provider.data.available !== true) return;
                const res = await api.get('/projects/settings');
                if (!cancelled && typeof res.data.members_may_create === 'boolean') setValue(res.data.members_may_create);
            } catch (_) { /* no projects here: nothing to set */ }
        })();
        return () => { cancelled = true; };
    }, []);
    if (value === null) return null;
    const save = async (next) => {
        setError('');
        try {
            const res = await api.put('/projects/settings', { members_may_create: next });
            setValue(res.data.members_may_create);
            notifyProjectsChanged();
        } catch (err) {
            setError(serverMessage(err, 'Could not save the setting.'));
        }
    };
    return (
        <div style={{ margin: '0 0 15px' }}>
            <label>
                <input type="checkbox" checked={value} onChange={(e) => save(e.target.checked)} style={{ marginRight: '8px' }} />
                People who already have a project may create more projects
            </label>
            <div className="mff-meta" style={{ marginLeft: '24px' }}>Administrators and developers always may. Someone without a project requests one.</div>
            {error && <div role="alert" className="mff-error">{error}</div>}
        </div>
    );
}
