// User help in the browser: what the server has (GET /user-help, see services/helpService.js) and the side panel's
// state. Staff-only text depends on who asks, so everything read is thrown away when who is signed in changes.
import { useEffect, useReducer, useState } from 'react';
import api from '../api/client';
import { onModulesChanged, onModulesReset, getModules } from '../config/modules';
import { getPageState, setPageState } from '../pageState';
import { usePageState } from '../hooks/usePageState';

const KEEP_MS = 5 * 60 * 1000;
export const PANEL_KEY = 'core.help.panel';

let cache = new Map();            // url -> { at, data, promise }
const listeners = new Set();
let wired = false;
const emit = () => listeners.forEach((fn) => fn());

export function clearHelpCache() { cache = new Map(); emit(); }
// asked again next time it is shown (the Help tab does this, so an updated text is not held back)
export function refreshHelp() { cache.forEach((entry) => { entry.at = 0; }); emit(); }

function wire() {
  if (wired) return;
  wired = true;
  try {
    if (typeof onModulesReset === 'function') onModulesReset(clearHelpCache);
    if (typeof onModulesChanged === 'function') onModulesChanged(refreshHelp);
  } catch (_) { /* no module list here */ }
}

// The answer, or null when there is no help at that address (or it cannot be read just now). Never rejects.
function read(url) {
  const held = cache.get(url);
  if (held && (held.promise || Date.now() - held.at < KEEP_MS)) return held.promise || Promise.resolve(held.data);
  const store = cache;
  const entry = { at: held ? held.at : 0, data: held ? held.data : undefined };
  entry.promise = Promise.resolve()
    .then(() => api.get(url))
    .then((res) => (res && res.data) || null, (err) => (err && err.response && err.response.status === 404 ? null : entry.data || null))
    .then((data) => {
      entry.promise = null;
      entry.data = data;
      entry.at = Date.now();
      // an answer to a question asked before somebody else signed in is not theirs
      if (store === cache) emit();
      return store === cache ? data : null;
    });
  cache.set(url, entry);
  return entry.promise;
}

// { data, loading } for one address (null url: nothing to ask)
function useHelpResource(url) {
  const [, force] = useReducer((n) => n + 1, 0);
  useEffect(() => {
    wire();
    const again = () => { if (url) read(url); force(); };
    listeners.add(force);
    window.addEventListener('focus', again);
    return () => { listeners.delete(force); window.removeEventListener('focus', again); };
  }, [url]);
  const held = url ? cache.get(url) : null;
  useEffect(() => { if (url && (!held || (!held.promise && Date.now() - held.at >= KEEP_MS))) read(url); });
  const data = held ? held.data : undefined;
  return { data: data || null, loading: !!url && data === undefined };
}

const enc = encodeURIComponent;
const NONE = [];

/** The ids of the modules (and "core") that have help this person may read. */
export function useHelpIndex() {
  const { data } = useHelpResource('/user-help');
  return (data && Array.isArray(data.modules) && data.modules) || NONE;
}

/** true when the module `help` takes what readers say about a page. */
export function useHelpFeedback() {
  const { data } = useHelpResource('/user-help');
  return !!(data && data.feedback === true);
}

/** { data: { module, pages, tips, staff } | null, loading } */
export function useModuleHelp(moduleId) {
  const index = useHelpResource('/user-help');
  const has = !!(moduleId && index.data && (index.data.modules || []).includes(moduleId));
  const found = useHelpResource(has ? `/user-help/${enc(moduleId)}` : null);
  const data = found.data && Array.isArray(found.data.pages) ? found.data : null;
  return { data, loading: !!moduleId && (index.loading || found.loading) };
}

export function useHelpPage(moduleId, page) {
  return useHelpResource(moduleId && page ? `/user-help/${enc(moduleId)}/page/${enc(page)}` : null);
}

export function useHelpSearch(moduleId, query) {
  const q = (query || '').trim();
  const [asked, setAsked] = useState(q);
  useEffect(() => { const t = setTimeout(() => setAsked(q), 250); return () => clearTimeout(t); }, [q]);
  const { data, loading } = useHelpResource(moduleId && asked ? `/user-help/${enc(moduleId)}/search?q=${enc(asked)}` : null);
  return { results: (data && data.results) || NONE, loading: loading || asked !== q };
}

/** The label a module is shown with. */
export function useModuleLabel() {
  const [labels, setLabels] = useState({});
  useEffect(() => {
    let live = true;
    const load = () => Promise.resolve()
      .then(() => getModules())
      .then((list) => { if (live && Array.isArray(list)) setLabels(Object.fromEntries(list.map((m) => [m.id, m.label || m.id]))); })
      .catch(() => {});
    load();
    const off = typeof onModulesChanged === 'function' ? onModulesChanged(load) : undefined;
    return () => { live = false; if (off) off(); };
  }, []);
  return (id) => (id === 'core' ? 'MFF' : labels[id] || id);
}

// ── the side panel ───────────────────────────────────────────────────────
const isPanel = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const CLOSED = { open: false };

export const usePanelState = () => usePageState(PANEL_KEY, CLOSED, isPanel);

/** Open the help panel, docked beside the page the user is on, at a section of the help (no anchor: the page). */
export function openHelp(moduleId, page, anchor) {
  // `at` makes asking for the same section again scroll back to it
  setPageState(PANEL_KEY, { open: true, module: moduleId, page: String(page || '').toLowerCase(), anchor: anchor || '', at: Date.now() });
}

export function closeHelp() {
  const now = getPageState(PANEL_KEY);
  setPageState(PANEL_KEY, { ...(isPanel(now) ? now : {}), open: false });
}
