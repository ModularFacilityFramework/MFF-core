// One project picker for every module (coreApi.ui.ProjectPicker). The projects come from the provider the owner module
// registered (projectsProvider.js); this component only knows list / get / create.
//
//   <coreApi.ui.ProjectPicker mode="single" rememberAs="abcfold.run.project" requireWrite onChange={(id, project) => ...} />
//   <coreApi.ui.ProjectPicker mode="multi"  rememberAs="finance.invoices.projects" onChange={(ids, projects) => ...} />
//
// Where the projects come from: core's /api/projects when the owner module registered a server provider, else the
// provider it registered in the browser (projectsProvider.js).
//
// Props
//   mode           'single' (pick one, default) | 'multi' (a set, shown as chips)
//   rememberAs     page-state key (moduleId.page.what): the last selection is remembered per user and, after a reload,
//                  re-checked against the provider (a project that is gone, archived or no longer writable is dropped
//                  quietly) and reported through onChange. Without it the picker is controlled through `value`.
//   value          id (single) / array of ids (multi) - controls the selection when given
//   onChange       (id | ids, project | projects) => void
//   requireWrite   the picker is used to ADD something to a project: read-only projects are greyed out with the reason
//   includeArchived  also list archived projects (default false)
// Tabs: My projects / Shared with me / All (All only for administrators and developers). The most recently used
// projects come first in each list (remembered per user across every module). Each row: number, title, owner, read or
// write badge. "+ New project" appears when the provider can create.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useRoles } from '../hooks/useRoles';
import { usePageState } from '../hooks/usePageState';
import { getProjectsProvider, subscribeProjectsProvider } from '../projectsProvider';
import { fetchServerProvider } from '../serverProjectsProvider';

const RECENT_KEY = 'core.projectPicker.recent';
const MAX_RECENT = 12;
const TABS = [['mine', 'My projects'], ['shared', 'Shared with me'], ['all', 'All']];
export const READ_ONLY_REASON = 'Read-only for you: you need write access to use it here';

const badge = (project) => ({
    display: 'inline-block', padding: '1px 8px', borderRadius: '10px', fontSize: '11px', color: 'white',
    backgroundColor: project.can_write ? '#28a745' : '#6c757d'
});

// recent ids first (most recent first), then the rest in the order given
export function sortByRecent(projects, recent) {
    const rank = new Map((recent || []).map((id, i) => [String(id), i]));
    return [...projects].sort((a, b) => {
        const ra = rank.has(String(a.id)) ? rank.get(String(a.id)) : Infinity;
        const rb = rank.has(String(b.id)) ? rank.get(String(b.id)) : Infinity;
        return ra === rb ? 0 : ra - rb;
    });
}

// undefined = still asking core; null = there is none. Core's own provider (/api/projects) comes first: it works for
// every signed-in user, whereas the owner module's browser provider calls that module's routes and so fails for a user
// without access to that module. The latter is used when the server has none (an older owner module).
function useProvider() {
    const [, bump] = useState(0);
    const [server, setServer] = useState(undefined);
    useEffect(() => subscribeProjectsProvider(() => bump((n) => n + 1)), []);
    useEffect(() => {
        let cancelled = false;
        fetchServerProvider().then((p) => { if (!cancelled) setServer(p); });
        return () => { cancelled = true; };
    }, []);
    if (server === undefined) return undefined;
    return server || getProjectsProvider();
}

export default function ProjectPicker({ mode = 'single', rememberAs, value, onChange, requireWrite = false, includeArchived = false }) {
    const provider = useProvider();
    const multi = mode === 'multi';
    const { userData } = useAuth();
    const { hasAnyRole } = useRoles(userData);
    const isAdmin = hasAnyRole(['administrator', 'developer']);
    const tabs = TABS.filter(([k]) => k !== 'all' || isAdmin);
    const stateBase = rememberAs || 'core.projectPicker';

    const [tab, setTab] = usePageState(`${stateBase}.tab`, 'mine', tabs.map(([k]) => k));
    const [search, setSearch] = usePageState(`${stateBase}.search`, '');
    const [saved, setSaved] = usePageState(rememberAs || 'core.projectPicker.unused', multi ? [] : null);
    const [recent, setRecent] = usePageState(RECENT_KEY, []);
    const [creating, setCreating] = usePageState(`${stateBase}.creating`, false);
    const [draft, setDraft, resetDraft] = usePageState(`${stateBase}.newDraft`, { title: '', description: '' });

    const selection = value !== undefined ? value : (rememberAs ? saved : (multi ? [] : null));
    const selectedIds = multi ? (Array.isArray(selection) ? selection : []) : (selection == null || selection === '' ? [] : [selection]);

    const [projects, setProjects] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [chosen, setChosen] = useState({});   // id -> project, for the chips (they can be outside the current list)
    const [createError, setCreateError] = useState('');
    const [busyCreate, setBusyCreate] = useState(false);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const tabRef = useRef(tab);       // the tab open NOW, for an answer that arrives after the user switched
    tabRef.current = tab;

    // the list, for the current tab and search (debounced; a slow answer never overwrites a newer one)
    const seq = useRef(0);
    useEffect(() => {
        if (!provider) return undefined;
        const mine = ++seq.current;
        const timer = setTimeout(async () => {
            setLoading(true);
            try {
                const list = await provider.list({ scope: tab, search: search.trim(), includeArchived });
                if (mine !== seq.current) return;
                setProjects(Array.isArray(list) ? list : []);
                setError('');
            } catch (err) {
                if (mine !== seq.current) return;
                setProjects([]);
                setError((err && err.response && err.response.status) ? `Could not load projects (server answered ${err.response.status}).` : 'Could not load projects.');
            } finally {
                if (mine === seq.current) setLoading(false);
            }
        }, search ? 250 : 0);
        return () => clearTimeout(timer);
    }, [provider, tab, search, includeArchived]);

    // the chips: details of every selected project (from the list when present, else asked once; gone/unreadable ones drop out)
    useEffect(() => {
        if (!provider) return;
        let cancelled = false;
        selectedIds.forEach(async (id) => {
            if (chosen[id]) return;
            const inList = projects.find((p) => String(p.id) === String(id));
            if (inList) { setChosen((c) => ({ ...c, [id]: inList })); return; }
            try {
                const p = await provider.get(id);
                if (cancelled) return;
                if (p && (!requireWrite || p.can_write !== false) && !(p.archived && !includeArchived)) setChosen((c) => ({ ...c, [id]: p }));
                else dropSelected(id);
            } catch (err) {
                // Only "no such project for you" drops it; a failed request (server restarting, network) keeps it.
                const status = err && err.response && err.response.status;
                if (!cancelled && (status === 404 || status === 403)) dropSelected(id);
            }
        });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [provider, selectedIds.join(','), projects]);

    // a remembered selection is reported to the parent once (it cannot know it otherwise)
    const reported = useRef(false);
    useEffect(() => {
        if (reported.current || !rememberAs || value !== undefined) return;
        reported.current = true;
        if (selectedIds.length && onChangeRef.current) onChangeRef.current(multi ? selectedIds : selectedIds[0], null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function commit(nextIds, projectOrList) {
        if (rememberAs) setSaved(multi ? nextIds : (nextIds[0] ?? null));
        if (onChangeRef.current) onChangeRef.current(multi ? nextIds : (nextIds[0] ?? null), projectOrList);
    }
    function dropSelected(id) {
        const next = selectedIds.filter((x) => String(x) !== String(id));
        if (next.length !== selectedIds.length) commit(next, multi ? next.map((i) => chosen[i]).filter(Boolean) : null);
    }
    const touchRecent = (id) => setRecent((r) => [id, ...(r || []).filter((x) => String(x) !== String(id))].slice(0, MAX_RECENT));

    const pick = (project) => {
        if (requireWrite && !project.can_write) return;
        touchRecent(project.id);
        setChosen((c) => ({ ...c, [project.id]: project }));
        if (multi) {
            const has = selectedIds.some((x) => String(x) === String(project.id));
            const next = has ? selectedIds.filter((x) => String(x) !== String(project.id)) : [...selectedIds, project.id];
            commit(next, next.map((i) => (String(i) === String(project.id) ? project : chosen[i])).filter(Boolean));
        } else {
            commit([project.id], project);
        }
    };
    const remove = (id) => {
        const next = selectedIds.filter((x) => String(x) !== String(id));
        commit(next, multi ? next.map((i) => chosen[i]).filter(Boolean) : null);
    };

    const create = async () => {
        if (!draft.title.trim()) { setCreateError('Enter a title'); return; }
        setBusyCreate(true);
        setCreateError('');
        try {
            const p = await provider.create({ title: draft.title.trim(), description: draft.description.trim() });
            resetDraft();
            setCreating(false);
            if (p && p.id !== undefined) {
                // A new project is the creator's own: it is never "shared with me", so show it under My projects.
                if (tabRef.current === 'shared') { setTab('mine'); setProjects([p]); }
                else setProjects((list) => [p, ...list.filter((x) => String(x.id) !== String(p.id))]);
                pick({ can_write: true, ...p });
            }
        } catch (err) {
            setCreateError((err && err.response && err.response.data && (err.response.data.message || err.response.data.error)) || 'Could not create the project.');
        } finally {
            setBusyCreate(false);
        }
    };

    const rows = useMemo(() => sortByRecent(projects, recent), [projects, recent]);
    const box = { border: '1px solid #ced4da', borderRadius: '6px', padding: '10px', backgroundColor: 'white', maxWidth: '720px' };

    if (provider === undefined) {
        return <div role="status" style={{ ...box, color: '#6c757d', fontSize: '13px' }}>Loading projects...</div>;
    }
    if (!provider) {
        return <div role="status" style={{ ...box, color: '#6c757d', fontSize: '13px' }}>Projects are not available here (the module that provides them is not installed).</div>;
    }

    return (
        <div style={box} data-testid="project-picker">
            {selectedIds.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '8px' }} aria-label="Chosen projects">
                    {selectedIds.map((id) => {
                        const p = chosen[id];
                        return (
                            <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '14px', backgroundColor: '#e7f1ff', color: '#0b4a8f', fontSize: '12px' }}>
                                {p ? `${p.number || p.id} ${p.title}` : `Project ${id}`}
                                <button type="button" onClick={() => remove(id)} aria-label={`Remove ${p ? p.title : id}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#0b4a8f', fontSize: '14px', lineHeight: 1 }}>×</button>
                            </span>
                        );
                    })}
                </div>
            )}

            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap' }}>
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search number or title" aria-label="Search projects" style={{ flex: 1, minWidth: '160px', padding: '6px' }} />
                {provider.create && (
                    <button type="button" onClick={() => setCreating(!creating)} style={{ padding: '6px 12px', backgroundColor: '#0066cc', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>+ New project</button>
                )}
            </div>

            {creating && provider.create && (
                <div style={{ border: '1px solid #dee2e6', borderRadius: '4px', padding: '8px', marginBottom: '8px', backgroundColor: '#f8f9fa' }}>
                    <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Title" aria-label="New project title" style={{ width: '100%', padding: '6px', marginBottom: '6px', boxSizing: 'border-box' }} />
                    <textarea value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Description (optional)" aria-label="New project description" rows={2} style={{ width: '100%', padding: '6px', boxSizing: 'border-box' }} />
                    {createError && <div style={{ color: '#dc3545', fontSize: '12px', margin: '4px 0' }}>{createError}</div>}
                    <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                        <button type="button" disabled={busyCreate} onClick={create} style={{ padding: '5px 12px', backgroundColor: '#28a745', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>{busyCreate ? 'Creating...' : 'Create'}</button>
                        <button type="button" onClick={() => { resetDraft(); setCreating(false); setCreateError(''); }} style={{ padding: '5px 12px', border: '1px solid #ced4da', backgroundColor: 'white', borderRadius: '4px', cursor: 'pointer' }}>Cancel</button>
                    </div>
                </div>
            )}

            <div role="tablist" style={{ display: 'flex', borderBottom: '1px solid #dee2e6', marginBottom: '6px' }}>
                {tabs.map(([k, label]) => (
                    <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                        style={{ padding: '6px 14px', border: 'none', background: tab === k ? '#fff' : 'transparent', fontWeight: tab === k ? 'bold' : 'normal', borderBottom: tab === k ? '2px solid #0066cc' : '2px solid transparent', cursor: 'pointer' }}>{label}</button>
                ))}
            </div>

            {error && <div role="alert" style={{ color: '#dc3545', fontSize: '13px', padding: '6px 0' }}>{error}</div>}
            {loading && <div style={{ color: '#6c757d', fontSize: '12px', padding: '4px 0' }}>Loading...</div>}
            {!loading && !error && rows.length === 0 && <div style={{ color: '#6c757d', fontSize: '13px', padding: '8px 0' }}>{search ? 'No project matches.' : 'No projects here yet.'}</div>}

            <ul style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '260px', overflow: 'auto' }}>
                {rows.map((p) => {
                    const disabled = requireWrite && !p.can_write;
                    const isSel = selectedIds.some((x) => String(x) === String(p.id));
                    return (
                        <li key={p.id}>
                            <button type="button" disabled={disabled} aria-pressed={isSel} onClick={() => pick(p)}
                                title={disabled ? READ_ONLY_REASON : undefined}
                                style={{ display: 'flex', width: '100%', alignItems: 'center', gap: '10px', padding: '6px 8px', textAlign: 'left', border: 'none', borderBottom: '1px solid #f1f3f5', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, backgroundColor: isSel ? '#e7f1ff' : 'transparent' }}>
                                <span style={{ width: '70px', color: '#6c757d', fontSize: '12px' }}>{p.number || p.id}</span>
                                <span style={{ flex: 1 }}>{p.title}{p.archived ? ' (archived)' : ''}</span>
                                <span style={{ color: '#6c757d', fontSize: '12px' }}>{p.owner_label}</span>
                                <span style={badge(p)}>{p.can_write ? 'write' : 'read'}</span>
                                {disabled && <span style={{ color: '#6c757d', fontSize: '11px' }}>{READ_ONLY_REASON}</span>}
                            </button>
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}
