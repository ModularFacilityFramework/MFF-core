// What core's project components share (ProjectTabs, ProjectLockedBanner, ProjectPicker, the approval step): where
// projects come from, the signed-in person's project status, and the "projects changed" signal.
//
// coreApi.useProjectStatus() -> {
//   loading, error,
//   available            a module provides projects
//   hasWritableProject   true | false | null (null: cannot be told - nothing is locked)
//   locked               true only when it is KNOWN they have no project to work in
//   canCreateProject, canRequest, pendingRequest, isApprover, requestLink, canOpenOwner, moduleId, refresh()
// }
import { useCallback, useEffect, useState } from 'react';
import api from './api/client';
import { useAuth } from './context/AuthContext';
import { getProjectsProvider, subscribeProjectsProvider } from './projectsProvider';
import { fetchServerProvider } from './serverProjectsProvider';

export const PROJECTS_CHANGED = 'app:projects:changed';
const FOCUS_AGE = 30000;

/** Call after anything that changes who can see or write which project (a new project, a share, an approval). */
export function notifyProjectsChanged() {
    window.dispatchEvent(new Event(PROJECTS_CHANGED));
}

/** Runs `refresh` on the "projects changed" signal, and when the window is focused again after a while. */
export function useProjectsRefresh(refresh) {
    useEffect(() => {
        let last = Date.now();
        const changed = () => { last = Date.now(); refresh(); };
        const focused = () => { if (Date.now() - last >= FOCUS_AGE) changed(); };
        window.addEventListener(PROJECTS_CHANGED, changed);
        window.addEventListener('focus', focused);
        return () => {
            window.removeEventListener(PROJECTS_CHANGED, changed);
            window.removeEventListener('focus', focused);
        };
    }, [refresh]);
}

// undefined = still asking core; null = there is none. Core's own provider (/api/projects) comes first: it works for
// every signed-in user, whereas the owner module's browser provider calls that module's routes and so fails for a user
// without access to that module. The latter is used when the server has none (an older owner module).
// `again` (a number) asks the server once more, after a failure.
export function useProjectsProvider(again = 0) {
    const [, bump] = useState(0);
    const [server, setServer] = useState(undefined);
    useEffect(() => subscribeProjectsProvider(() => bump((n) => n + 1)), []);
    useEffect(() => {
        let cancelled = false;
        fetchServerProvider().then((p) => { if (!cancelled) setServer(p); });
        return () => { cancelled = true; };
    }, [again]);
    if (server === undefined) return undefined;
    return server || getProjectsProvider();
}

// One shared answer of GET /api/projects/status per signed-in user, so that a page with tabs, a banner and several
// tasks asks once.
let store = { userId: null, data: undefined, error: '', inflight: null, again: false };
const listeners = new Set();
const publish = () => listeners.forEach((fn) => fn());

async function fetchStatus(userId) {
    try {
        const res = await api.get('/projects/status');
        if (store.userId !== userId) return;
        store.data = res && res.data && typeof res.data.available === 'boolean' ? res.data : null;
        store.error = '';
    } catch (err) {
        if (store.userId !== userId) return;
        // 404: a backend without the endpoint. Anything else keeps what was known.
        if (err && err.response && err.response.status === 404) store.data = null;
        else if (store.data === undefined) store.data = null;
        store.error = 'Could not check your projects.';
    }
}

function loadStatus(userId) {
    if (store.userId !== userId) store = { userId, data: undefined, error: '', inflight: null, again: false };
    const current = store;
    // asked while already asking: ask once more afterwards (the answer on its way may be older than the change)
    if (current.inflight) { current.again = true; return current.inflight; }
    current.inflight = (async () => {
        do {
            current.again = false;
            await fetchStatus(userId);
        } while (current.again && store === current);
        current.inflight = null;
        if (store === current) publish();
    })();
    return current.inflight;
}

export function __resetProjectStatusForTests() {
    store = { userId: null, data: undefined, error: '', inflight: null, again: false };
}

export function useProjectStatus() {
    const { userData } = useAuth();
    const userId = (userData && ((userData.user && userData.user.id) || userData.id)) || null;
    const [, force] = useState(0);
    useEffect(() => {
        const sync = () => force((n) => n + 1);
        listeners.add(sync);
        return () => { listeners.delete(sync); };
    }, []);
    const refresh = useCallback(() => (userId ? loadStatus(userId) : Promise.resolve()), [userId]);
    useEffect(() => { refresh(); }, [refresh]);
    useProjectsRefresh(refresh);

    const known = store.userId === userId && store.data !== undefined;
    const data = (known && store.data) || {};
    const has = typeof data.has_writable_project === 'boolean' ? data.has_writable_project : null;
    return {
        loading: !known,
        error: known ? store.error : '',
        available: data.available === true,
        moduleId: data.module_id || null,
        hasWritableProject: has,
        locked: data.available === true && has === false,
        canCreateProject: data.can_create === true,
        canRequest: data.can_request === true,
        pendingRequest: data.pending_request || null,
        isApprover: data.is_approver === true,
        requestLink: data.request_link || null,
        canOpenOwner: data.can_open_owner === true,
        refresh
    };
}

// Why a project task is not available for this selection (null = it is). `need`:
//   'selected' (default)  it adds to the selected project: that must be one the person can write to
//   'any'                 it only needs the person to have a project
export function projectTaskReason(selection, need = 'selected') {
    if (!selection || !selection.ready) return 'Loading projects...';
    if (selection.locked) return 'You need a project first';
    if (need === 'any') return null;
    if (!selection.available) return 'Projects are not available here';
    if (!selection.project) return 'Choose a project';
    if (selection.isTemplate) return 'Project template only holds older work - choose another project';
    if (selection.isArchived) return 'This project is archived';
    if (!selection.canWrite) return 'Read-only for you: you need write access';
    return null;
}
