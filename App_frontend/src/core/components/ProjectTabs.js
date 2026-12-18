// The project layer of a module's page (coreApi.ui.ProjectTabs): the project the person works in is a PICKER ("P-0107
// Apoferritin ▾") - its list has "Project template" first, then their own and those shared with them, archived ones and
// (for an administrator) everyone's - and what is below shows the selected one. The picker sits at the right end of the
// Dashboard's tab row (ONE 30 px row with the module's tabs: shellContext.js); on a page without that row it has a 30 px
// row of its own. In Focus mode it is hidden (the Focus pill names the project).
//
//   <coreApi.ui.ProjectTabs rememberAs="abcfold.jobs" moduleId="abcfold">
//       {(selection) => <Jobs projectId={selection.projectId} canCreate={selection.canCreate} />}
//   </coreApi.ui.ProjectTabs>
//
// Props
//   rememberAs  required page-state key (moduleId.page): the selected tab is kept per user (leave, reload, sign in again)
//   moduleId    shows each project's item_counts[moduleId] on its tab
//   value       a project id: the tabs show it (controlled). undefined OR null: ProjectTabs picks and remembers.
//   onChange    (projectId, selection) - when the shown project, or what may be done with it, changes (never while
//               loading). With `value`, also when the person clicks another tab.
//   children    a function of the selection, or nodes
//
// selection = { ready, available, error, projectId, project, isTemplate, isArchived, canWrite,
//               canCreate, reason, hasWritableProject, locked, refresh() }
//   ready false: still loading, or the projects could not be loaded (error says so) - show nothing project-specific.
//   projectId null with ready true: there is no project at all (or none is provided here: available false).
//   canCreate: new items may go into this project (write access, not the template, not archived, not locked).
// A remembered project that is gone or no longer readable falls back to another project without an error, and is not
// forgotten: only choosing one writes it. A request that merely fails never changes the choice.
// Archived projects are listed under "Archived" in the picker; opening one shows it.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../context/AuthContext';
import { useRoles } from '../hooks/useRoles';
import { usePageState } from '../hooks/usePageState';
import { naturalCompare } from '../tables/naturalSort';
import api from '../api/client';
import { notifyProjectsChanged, projectTaskReason, useProjectStatus, useProjectsProvider, useProjectsRefresh } from '../projectsClient';
import ProjectLockedBanner from './ProjectLockedBanner';
import { useShell } from './shellContext';

const RECENT_KEY = 'core.projectPicker.recent'; // shared with ProjectPicker
const MAX_RECENT = 12;
const CLICK_AGE = 10000;

const same = (a, b) => String(a) === String(b);
const isId = (v) => v === null || typeof v === 'number' || typeof v === 'string';
const usable = (p) => !!p && p.can_write === true && !p.archived && !p.is_template;
// A template and a person's own ALL place show their title only; the number stays in the data (sorting, search).
const label = (p) => (p.is_template || p.is_personal ? p.title : `${p.number ? `${p.number} ` : ''}${p.title}`);
const gone = (err) => !!(err && err.response && (err.response.status === 404 || err.response.status === 403));
const loadError = (err) => ((err && err.response && err.response.status)
    ? `Could not load projects (server answered ${err.response.status}).` : 'Could not load projects.');

export function sortProjectTabs(projects) {
    return [...projects].sort((a, b) => (b.is_template ? 1 : 0) - (a.is_template ? 1 : 0)
        || naturalCompare(a.number || '', b.number || '') || naturalCompare(a.title || '', b.title || ''));
}

// What is shown when nothing is chosen yet: the project used last that can be worked in, else the first such one,
// else the template, else whatever there is.
export function defaultProject(tabs, recent) {
    for (const id of recent || []) {
        const p = tabs.find((x) => same(x.id, id));
        if (usable(p)) return p;
    }
    return tabs.find(usable) || tabs.find((p) => p.is_template) || tabs[0] || null;
}

const chip = (colour) => ({ display: 'inline-block', padding: '0 7px', borderRadius: '9px', fontSize: '10px', lineHeight: '16px', color: 'var(--on-chrome)', backgroundColor: colour });
const barButton = { flex: '0 0 auto', padding: '4px 10px', border: '1px solid var(--line)', borderRadius: '4px', backgroundColor: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer', fontSize: 'var(--menu-font-size)', whiteSpace: 'nowrap' };

function Badges({ project, moduleId }) {
    const count = moduleId && project.item_counts ? project.item_counts[moduleId] : undefined;
    return (
        <>
            {count > 0 && <span style={chip('var(--brand)')} title={`${count} in this module`}>{count}</span>}
            {project.archived && <span style={chip('var(--status-warn)')}>archived</span>}
            {!project.archived && !project.can_write && <span style={chip('var(--ink-muted)')}>read-only</span>}
        </>
    );
}

// The picker's list: search box, then the projects (template first), archived ones, and for an administrator everyone's.
function ProjectMenu({ projects, provider, isAdmin, moduleId, search, setSearch, selectedId, onPick, onClose, onNew, mayCreate }) {
    const [every, setEvery] = useState([]);
    const [error, setError] = useState('');
    useEffect(() => {
        if (!isAdmin) return undefined;
        let cancelled = false;
        const timer = setTimeout(() => {
            provider.list({ scope: 'all', search: search.trim(), includeArchived: true })
                .then((rows) => { if (!cancelled) { setEvery(Array.isArray(rows) ? rows : []); setError(''); } })
                .catch((err) => { if (!cancelled) setError(loadError(err)); });
        }, search ? 250 : 0);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [provider, isAdmin, search]);

    const needle = search.trim().toLowerCase();
    const matches = (p) => !needle || `${p.number || ''} ${p.title || ''} ${p.owner_label || ''}`.toLowerCase().includes(needle);
    const others = sortProjectTabs(every.filter((p) => !projects.some((x) => same(x.id, p.id)))).filter(matches);
    const sections = [
        ['Projects', projects.filter((p) => !p.archived && matches(p))],
        ['Archived', projects.filter((p) => p.archived && matches(p))],
        ['Other projects (you see these as an administrator)', others]
    ].filter(([, rows]) => rows.length);

    return (
        <div data-testid="project-menu" onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
            style={{ position: 'absolute', right: 0, top: '100%', zIndex: 30, width: '360px', maxWidth: '90vw', backgroundColor: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: '6px', boxShadow: '0 6px 18px var(--shadow)', padding: '8px' }}>
            <input type="search" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number, title or owner" aria-label="Search projects"
                style={{ width: '100%', padding: '6px', boxSizing: 'border-box', marginBottom: '6px' }} />
            <div style={{ maxHeight: '320px', overflow: 'auto' }}>
                {sections.map(([title, rows]) => (
                    <div key={title}>
                        <div style={{ fontSize: '11px', color: 'var(--ink-muted)', textTransform: 'uppercase', padding: '6px 4px 2px' }}>{title}</div>
                        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-label={title}>
                            {rows.map((p) => (
                                <li key={p.id}>
                                    <button type="button" onClick={() => onPick(p)} aria-current={same(p.id, selectedId) ? 'true' : undefined}
                                        style={{ display: 'flex', gap: '6px', alignItems: 'center', width: '100%', textAlign: 'left', padding: '5px 6px', border: 'none', cursor: 'pointer', color: 'inherit', fontStyle: p.is_template ? 'italic' : 'normal', fontWeight: same(p.id, selectedId) ? 'bold' : 'normal', backgroundColor: same(p.id, selectedId) ? 'var(--surface-hover)' : 'transparent' }}>
                                        <span style={{ flex: 1 }}>{label(p)}</span>
                                        <span style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>{p.owner_label}</span>
                                        <Badges project={p} moduleId={moduleId} />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </div>
                ))}
                {!sections.length && <div style={{ fontSize: '13px', color: 'var(--ink-muted)', padding: '6px' }}>No project matches.</div>}
                {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '12px' }}>{error}</div>}
            </div>
            {mayCreate && (
                <button type="button" style={{ ...barButton, marginTop: '6px', width: '100%' }} onClick={onNew}>+ New project</button>
            )}
        </div>
    );
}

export default function ProjectTabs({ rememberAs, moduleId, value, onChange, children }) {
    const base = rememberAs || 'core.projectTabs';
    const [again, setAgain] = useState(0);
    const provider = useProjectsProvider(again);
    const status = useProjectStatus();
    const { userData } = useAuth();
    const { hasAnyRole } = useRoles(userData);
    const isAdmin = hasAnyRole(['administrator', 'developer']);
    const [saved, setSaved] = usePageState(`${base}.selected`, null, isId);
    const [recent, setRecent] = usePageState(RECENT_KEY, [], Array.isArray);
    const [creating, setCreating] = usePageState(`${base}.creating`, false, (v) => typeof v === 'boolean');
    const [draft, setDraft, resetDraft] = usePageState(`${base}.newDraft`, { title: '', description: '' },
        (v) => !!v && typeof v.title === 'string' && typeof v.description === 'string');
    const [menuSearch, setMenuSearch] = usePageState(`${base}.menuSearch`, '', (v) => typeof v === 'string');
    const [menuOpen, setMenuOpen] = useState(false);
    const [createError, setCreateError] = useState('');
    const [busy, setBusy] = useState(false);

    // my own and shared projects, archived ones too; a failed refresh keeps the list there was
    const [data, setData] = useState({ projects: null, error: '' });
    const seq = useRef(0);
    const loadedAt = useRef(0);
    const reload = useCallback(async () => {
        if (!provider) return;
        const mine = ++seq.current;
        loadedAt.current = Date.now();
        try {
            const lists = await Promise.all(['mine', 'shared'].map((scope) => provider.list({ scope, search: '', includeArchived: true })));
            if (mine !== seq.current) return;
            const seen = new Map();
            lists.flat().forEach((p) => { if (p && !seen.has(String(p.id))) seen.set(String(p.id), p); });
            setData({ projects: sortProjectTabs([...seen.values()]), error: '' });
        } catch (err) {
            if (mine === seq.current) setData((d) => ({ projects: d.projects, error: loadError(err) }));
        }
    }, [provider]);
    useEffect(() => { reload(); }, [reload]);

    // the chosen project when it is in neither list (an administrator opening someone else's, or one just created)
    const wanted = value !== undefined && value !== null && value !== '' ? value : saved;
    const [extra, setExtra] = useState({ id: null, state: 'none', project: null });
    const listed = wanted !== null && data.projects ? data.projects.find((p) => same(p.id, wanted)) : undefined;
    const missing = wanted !== null && !!data.projects && !listed;
    const [tick, setTick] = useState(0); // bumped by every refresh, so the extra project is asked for again
    useEffect(() => {
        if (!provider || !missing) return undefined;
        let cancelled = false;
        setExtra((e) => (same(e.id, wanted) ? e : { id: wanted, state: 'loading', project: null }));
        provider.get(wanted)
            .then((p) => { if (!cancelled) setExtra({ id: wanted, state: p ? 'ok' : 'gone', project: p || null }); })
            .catch((err) => {
                if (cancelled) return;
                setExtra((e) => {
                    if (gone(err)) return { id: wanted, state: 'gone', project: null };
                    return same(e.id, wanted) && e.state === 'ok' ? e : { id: wanted, state: 'error', project: null, error: loadError(err) };
                });
            });
        return () => { cancelled = true; };
    }, [provider, missing, wanted, tick]);
    const extraNow = missing && same(extra.id, wanted) ? extra : { state: missing ? 'loading' : 'none', project: null };

    const refreshStatus = status.refresh;
    const refresh = useCallback(() => {
        // a provider that could not be reached is asked for again
        if (data.error) setAgain((n) => n + 1);
        reload();
        setTick((n) => n + 1);
        refreshStatus();
    }, [data.error, reload, refreshStatus]);
    useProjectsRefresh(useCallback(() => { reload(); setTick((n) => n + 1); }, [reload]));

    const tabs = useMemo(() => {
        const open = (data.projects || []).filter((p) => !p.archived || same(p.id, wanted));
        return extraNow.state === 'ok' ? [...open, extraNow.project] : open;
    }, [data.projects, wanted, extraNow.state, extraNow.project]);

    // chosen once per visit: picking a project elsewhere on the page must not move the tab under the person's hands
    const defaultRef = useRef(null);
    let project = null;
    let pending = provider === undefined || (!!provider && !data.projects);
    let failed = provider && !data.projects ? data.error : '';
    if (provider && data.projects) {
        if (wanted !== null && listed) project = listed;
        else if (extraNow.state === 'ok') project = extraNow.project;
        else if (extraNow.state === 'loading') pending = true;
        else if (extraNow.state === 'error') { pending = true; failed = extraNow.error; }
        else {
            project = tabs.find((p) => same(p.id, defaultRef.current)) || defaultProject(tabs, recent);
            defaultRef.current = project ? project.id : null;
        }
    }

    const makeSelection = (chosen, ready) => {
        const available = provider !== null;
        const isTemplate = !!chosen && !!chosen.is_template;
        const isArchived = !!chosen && !!chosen.archived;
        const canWrite = !!chosen && chosen.can_write === true;
        const selection = {
            ready, available, error: failed || '',
            projectId: chosen ? chosen.id : null, project: chosen,
            isTemplate, isArchived, canWrite,
            canCreate: false, reason: null,
            hasWritableProject: status.hasWritableProject, locked: status.locked,
            refresh
        };
        selection.reason = projectTaskReason(selection, 'selected');
        selection.canCreate = !selection.reason;
        return selection;
    };
    // ready only once the lock is known too: nothing is enabled and then locked a moment later
    const ready = !pending && !status.loading;
    const selection = makeSelection(ready ? project : null, ready);

    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const selectionRef = useRef(selection);
    selectionRef.current = selection;
    const keyOf = (s) => [s.projectId, s.canCreate, s.isTemplate, s.canWrite, s.isArchived, s.available].join('|');
    const changeKey = ready ? keyOf(selection) : null;
    const reported = useRef(null);
    useEffect(() => {
        if (changeKey === null || reported.current === changeKey) return;
        reported.current = changeKey;
        if (onChangeRef.current) onChangeRef.current(selectionRef.current.projectId, selectionRef.current);
    }, [changeKey]);

    const touchRecent = (id) => setRecent((r) => [id, ...(r || []).filter((x) => !same(x, id))].slice(0, MAX_RECENT));
    const choose = (chosen) => {
        setMenuOpen(false);
        setSaved(chosen.id);
        touchRecent(chosen.id);
        if (value !== undefined && value !== null && value !== '' && !same(value, chosen.id) && onChangeRef.current) {
            const next = makeSelection(chosen, ready);
            reported.current = keyOf(next);
            onChangeRef.current(chosen.id, next);
        }
        if (Date.now() - loadedAt.current >= CLICK_AGE) refresh();
    };

    // The server's answer decides who may create; a browser-only provider (no server one) says it by having create().
    const mayCreate = !!provider && (status.available ? status.canCreateProject : !!provider.create);
    const create = async () => {
        if (!draft.title.trim()) { setCreateError('Enter a title'); return; }
        setBusy(true);
        setCreateError('');
        const body = { title: draft.title.trim(), description: draft.description.trim() };
        try {
            const made = provider.create ? await provider.create(body) : (await api.post('/projects', body)).data;
            resetDraft();
            setCreating(false);
            if (made && made.id !== undefined) {
                const full = { can_write: true, ...made };
                setData((d) => ({ projects: sortProjectTabs([...(d.projects || []).filter((p) => !same(p.id, full.id)), full]), error: d.error }));
                choose(full);
            }
            notifyProjectsChanged();
        } catch (err) {
            setCreateError((err && err.response && err.response.data && (err.response.data.message || err.response.data.error)) || 'Could not create the project.');
        } finally {
            setBusy(false);
        }
    };

    // The Focus pill and the shell name the project shown here.
    const shell = useShell();
    const setShellLabel = shell.setProjectLabel;
    const shownLabel = selection.project ? label(selection.project) : '';
    useEffect(() => {
        setShellLabel(shownLabel);
        return () => setShellLabel('');
    }, [setShellLabel, shownLabel]);

    const menuRef = useRef(null);
    useEffect(() => {
        if (!menuOpen) return undefined;
        const outside = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false); };
        document.addEventListener('mousedown', outside);
        return () => document.removeEventListener('mousedown', outside);
    }, [menuOpen]);

    const content = typeof children === 'function' ? children(selection) : children;
    // One box, never loose elements: the app shell is a flex row, so as the root of a module's standalone page the
    // bar, the banner and the content would otherwise stand side by side.
    const page = { flex: '1 1 auto', minWidth: 0 };
    if (provider === null) {
        return (
            <div style={page}>
                <div role="status" style={{ color: 'var(--ink-muted)', fontSize: '13px', margin: '0 0 10px' }}>Projects are not available here (the module that provides them is not installed).</div>
                {content}
            </div>
        );
    }
    const form = { width: '100%', padding: '6px', boxSizing: 'border-box', marginBottom: '6px' };

    // The picker: one button naming the project shown, with the list under it.
    const pickerText = (() => {
        if (project && ready) return label(project);
        if (!data.projects && !failed) return 'Loading projects...';
        if (data.projects && tabs.length === 0 && !pending) return 'No projects yet';
        return 'Projects';
    })();
    const picker = (
        <div data-testid="project-tabs" ref={menuRef} style={{ position: 'relative', flex: '0 1 auto', minWidth: 0 }}>
            <button type="button" aria-haspopup="true" aria-expanded={menuOpen} aria-label="Project" title={pickerText}
                disabled={!data.projects} onClick={() => setMenuOpen(!menuOpen)}
                style={{ ...barButton, display: 'inline-flex', alignItems: 'center', gap: '6px', maxWidth: '300px', height: '22px', padding: '0 8px', fontStyle: project && project.is_template ? 'italic' : 'normal', fontWeight: 600 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{pickerText}</span>
                {project && ready && <Badges project={project} moduleId={moduleId} />}
                <span aria-hidden="true">▾</span>
            </button>
            {menuOpen && data.projects && (
                <ProjectMenu projects={data.projects} provider={provider} isAdmin={isAdmin} moduleId={moduleId} search={menuSearch} setSearch={setMenuSearch}
                    selectedId={selection.projectId} onPick={choose} onClose={() => setMenuOpen(false)}
                    mayCreate={mayCreate} onNew={() => { setMenuOpen(false); setCreating(true); }} />
            )}
        </div>
    );

    // Where the picker goes: the Dashboard's tab row (one row with the module's tabs), else a 30 px row of its own;
    // nowhere in Focus mode.
    let bar = null;
    if (!shell.focus) {
        if (shell.tabRow) bar = shell.slotEl ? createPortal(picker, shell.slotEl) : null;
        else {
            bar = (
                <div data-testid="project-row" style={{ boxSizing: 'border-box', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minHeight: 'var(--tabrow-height)', padding: '0 8px', backgroundColor: 'var(--surface-alt)', borderBottom: '1px solid var(--line)' }}>
                    {picker}
                </div>
            );
        }
    }

    return (
        <div style={page}>
            {bar}
            <div style={{ minWidth: 0 }}>
                {(failed || data.error) && (
                    <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', padding: '6px 0' }}>
                        {failed || data.error} <button type="button" style={barButton} onClick={() => { setAgain((n) => n + 1); refresh(); }}>Try again</button>
                    </div>
                )}

                {creating && mayCreate && (
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '8px', margin: '8px', backgroundColor: 'var(--surface-alt)', maxWidth: '640px' }}>
                        <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title" aria-label="New project title" style={form} />
                        <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Description (optional)" aria-label="New project description" rows={2} style={form} />
                        {createError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '12px', margin: '0 0 6px' }}>{createError}</div>}
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button type="button" disabled={busy} onClick={create} style={{ ...barButton, backgroundColor: 'var(--brand)', borderColor: 'var(--brand)', color: 'var(--on-chrome)' }}>{busy ? 'Creating...' : 'Create'}</button>
                            <button type="button" style={barButton} onClick={() => { resetDraft(); setCreating(false); setCreateError(''); }}>Cancel</button>
                        </div>
                    </div>
                )}
            </div>
            <ProjectLockedBanner />
            {content}
        </div>
    );
}
