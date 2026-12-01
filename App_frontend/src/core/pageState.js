// Per-user page state: the selected tab, filters, selected item, open sections, unsaved form drafts - whatever a page
// should still have when the user leaves and comes back, reloads, logs out and in, or opens another browser.
// Store (this file) + hook (hooks/usePageState.js). Modules get the hook as coreApi.usePageState.
//
//  - Instant: values live in memory and in localStorage (per user id), so the first render already has them.
//  - Durable: every change is saved to the server (core_page_state) a moment later, and when the user is
//    hidden/left (pagehide). The server copy is what survives logout and other browsers; it is loaded once after
//    login / app start and wins over the browser copy for keys the user has not changed in this session.
//  - Silent: a failed save or load never shows an error; the browser copy keeps working.
//  - Real user only: a developer's "view as" preview never reads or writes the previewed person's state.
import api, { getBaseURL } from './api/client';
import { ACCESS_TOKEN_KEY, USER_DATA_KEY, nsKey } from './config/storageKeys';

const SAVE_DELAY_MS = 500;

let userId = null;                       // real logged-in user the store currently belongs to
const mem = new Map();                   // key -> value for that user (undefined = known to be empty)
const touched = new Set();               // keys changed in this session: a late server load must not overwrite them
const pending = new Map();               // key -> 'set' | 'delete' waiting to be sent
const timers = new Map();
const listeners = new Set();             // fn(changedKey | null)
let serverLoaded = false;

const lsKey = (key) => nsKey(`pageState:${userId}:${key}`);
const sameJson = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; } };
const notify = (key) => listeners.forEach((fn) => { try { fn(key); } catch (_) { /* a listener must not break the others */ } });

function userIdFromStorage() {
  try { const u = JSON.parse(localStorage.getItem(USER_DATA_KEY) || 'null'); return u && u.user && u.user.id != null ? u.user.id : null; } catch (_) { return null; }
}
function currentUserId() { return userId != null ? userId : userIdFromStorage(); }

export function subscribePageState(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** The saved value, or undefined when nothing is saved (or no user yet). */
export function getPageState(key) {
  if (userId == null) { const id = userIdFromStorage(); if (id != null) setPageStateUser(id, { quiet: true }); }
  if (userId == null) return mem.get(key);   // nobody logged in: values only live in memory for this page view
  if (mem.has(key)) return mem.get(key);
  let value;
  try {
    const raw = localStorage.getItem(lsKey(key));
    if (raw != null) value = JSON.parse(raw).v;
  } catch (_) { value = undefined; }
  mem.set(key, value);
  return value;
}

function schedule(key) {
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => { flushKey(key); }, SAVE_DELAY_MS));
}

async function flushKey(key) {
  const op = pending.get(key);
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (!op || userId == null) return;
  try {
    if (op === 'delete') await api.delete(`/page-state/${encodeURIComponent(key)}`, { __realToken: true });
    else await api.put(`/page-state/${encodeURIComponent(key)}`, { value: mem.get(key) }, { __realToken: true });
    if (pending.get(key) === op) pending.delete(key);
  } catch (_) { /* silent: the browser copy stays; it is sent again at the next change */ }
}

/** Send everything waiting now (before logout). */
export async function flushPageState() {
  await Promise.all(Array.from(pending.keys()).map(flushKey));
}

/** Is anything still not saved on the server? (asked before the page reloads itself after an update) */
export const hasPendingPageState = () => pending.size > 0;

// The page is being left or hidden: send what is waiting even though the debounce has not fired.
function flushOnLeave() {
  if (userId == null || pending.size === 0) return;
  const token = localStorage.getItem(ACCESS_TOKEN_KEY);
  if (!token || typeof fetch !== 'function') return;
  pending.forEach((op, key) => {
    try {
      fetch(`${getBaseURL()}/page-state/${encodeURIComponent(key)}`, {
        method: op === 'delete' ? 'DELETE' : 'PUT', keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: op === 'delete' ? undefined : JSON.stringify({ value: mem.get(key) })
      }).catch(() => {});
    } catch (_) { /* silent */ }
  });
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushOnLeave);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushOnLeave(); });
}

/** Save a value for the current user (instant; server copy follows). Setting the value already saved does nothing. */
export function setPageState(key, value) {
  if (userId == null) setPageStateUser(userIdFromStorage(), { quiet: true });
  const cur = getPageState(key);
  if (cur !== undefined && sameJson(cur, value)) return;
  if (value === undefined) return resetPageState(key);
  mem.set(key, value);
  if (userId == null) { notify(key); return; }   // nobody logged in: kept in memory only, never saved
  try { localStorage.setItem(lsKey(key), JSON.stringify({ v: value })); } catch (_) { /* storage full / blocked: memory + server still work */ }
  touched.add(key);
  pending.set(key, 'set');
  schedule(key);
  notify(key);
}

/** Forget the saved value (back to the page's default). */
export function resetPageState(key) {
  if (userId == null) setPageStateUser(userIdFromStorage(), { quiet: true });
  if (getPageState(key) === undefined && !pending.has(key)) return;
  mem.set(key, undefined);
  if (userId == null) { notify(key); return; }
  try { localStorage.removeItem(lsKey(key)); } catch (_) { /* silent */ }
  touched.add(key);
  pending.set(key, 'delete');
  schedule(key);
  notify(key);
}

async function loadFromServer(forUser) {
  try {
    const res = await api.get('/page-state', { __realToken: true });
    if (userId !== forUser) return;                 // the user changed while this was loading
    const state = (res && res.data && res.data.state) || {};
    Object.keys(state).forEach((key) => {
      if (touched.has(key)) return;                 // changed here since: the local value is newer
      if (mem.has(key) && sameJson(mem.get(key), state[key])) return;
      let local;
      try { const raw = localStorage.getItem(lsKey(key)); local = raw != null ? JSON.parse(raw).v : undefined; } catch (_) { local = undefined; }
      mem.set(key, state[key]);
      try { localStorage.setItem(lsKey(key), JSON.stringify({ v: state[key] })); } catch (_) { /* silent */ }
      if (!sameJson(local, state[key])) notify(key);
    });
    serverLoaded = true;
  } catch (_) { /* silent: the browser copy is used */ }
}

/**
 * Tell the store who the real logged-in user is (AuthProvider calls this; null = logged out). Another user gets a
 * clean slate; the previous user's state stays in the browser and on the server for when they come back.
 */
export function setPageStateUser(id, { quiet = false } = {}) {
  const next = id == null ? null : id;
  if (next === userId) return;
  userId = next;
  mem.clear(); touched.clear(); pending.clear(); timers.forEach((t) => clearTimeout(t)); timers.clear();
  serverLoaded = false;
  if (!quiet) notify(null);
  if (next != null) loadFromServer(next);
}

export function isPageStateServerLoaded() { return serverLoaded; }
export function pageStateUserId() { return currentUserId(); }

// For tests only
export function __resetPageStateForTests() {
  userId = null; mem.clear(); touched.clear(); pending.clear(); timers.forEach((t) => clearTimeout(t)); timers.clear(); serverLoaded = false;
}
