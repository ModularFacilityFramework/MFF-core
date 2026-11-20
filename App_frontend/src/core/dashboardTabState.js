// Which Dashboard tab is showing right now, shared between Dashboard.js (which owns it) and the
// Sidebar (which needs it to highlight only the entry that is really open). Every dashboard-tab
// shortcut in the sidebar has the same path ('/dashboard'), so the URL alone cannot say which one
// is current - Dashboard.js consumes and strips ?tab= straight away.
import { useEffect, useState } from 'react';
import { nsKey } from './config/storageKeys';

let current = null;
const listeners = new Set();

export function setActiveDashboardTab(key) {
  const next = key || null;
  if (next === current) return;
  current = next;
  listeners.forEach((fn) => fn());
}

// Before Dashboard has published anything (first paint), fall back to the remembered tab - the same
// value Dashboard's own initial state reads.
export function getActiveDashboardTab() {
  if (current) return current;
  try { return localStorage.getItem(nsKey('dashboardActiveTab')) || null; } catch (_) { return null; }
}

export function useActiveDashboardTab() {
  const [key, setKey] = useState(getActiveDashboardTab);
  useEffect(() => {
    const sync = () => setKey(getActiveDashboardTab());
    sync();
    listeners.add(sync);
    return () => { listeners.delete(sync); };
  }, []);
  return key;
}

// The tab a ?tab=<key> query asks for, if any (a Sidebar shortcut was just clicked and Dashboard has
// not consumed it yet), else the tab currently shown.
export function effectiveDashboardTab(search, activeTabKey) {
  try {
    const fromUrl = new URLSearchParams(search || '').get('tab');
    if (fromUrl) return fromUrl;
  } catch (_) { /* fall through */ }
  return activeTabKey || null;
}

// Sidebar highlight rule: an entry is blue only when it is the thing actually open.
// - a dashboard-tab shortcut (entry.tabKey): only while that tab is the one shown
// - the plain Dashboard entry: on /dashboard, unless one of the shortcuts is the selected tab
// - any other page (own path): while on that path
export function isNavEntryActive(entry, pathname, activeTabKey, shortcutTabKeys = []) {
  if (pathname !== entry.path) return false;
  if (entry.tabKey) return entry.tabKey === activeTabKey;
  if (entry.path === '/dashboard') return !shortcutTabKeys.includes(activeTabKey);
  return true;
}
