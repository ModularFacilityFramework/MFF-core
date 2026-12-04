// Parts: a module whose manifest says "parent": "<id>" (crystaleye in mx) is shown INSIDE its parent's page. The parent
// needs no code. GET /api/modules gives each module its `parent` and, being per user, only the modules this user has.
//
// The rules (pure; components/HostWithParts.js draws them):
//  - a part is hosted only when the user has both modules and the parent has a page to host it; otherwise it is an
//    ordinary module with its own tab / menu entry, so access to a part never depends on access to its parent;
//  - the parent's hosting page is its entry registered with `hostsParts: true` (on a menu page that is one with a
//    dashboard tab, moduleSlots.js twinTab, that is the tab); else its first dashboard tab; else its first menu page. That page gets a row of sub-tabs: the parent's own content, then one per page or tab of its parts;
//  - a part's tab and menu page that are the same page (moduleSlots.js twinTab) are one sub-tab, showing what the part
//    shows on its own; other entries with the same label are one sub-tab too.
import { getDashboardTabs, getMenuPages, isPageAllowed, menuEntries, sortByLabel, twinTab, twinPages, tabComponent } from './moduleSlots';

export const partKey = (entry) => `${entry.moduleId}:${entry.key}`;

const visibleEntries = (activeModules) => {
  const moduleOf = new Map((activeModules || []).map((m) => [m.id, m]));
  const seen = (e) => moduleOf.has(e.moduleId) && isPageAllowed(moduleOf.get(e.moduleId), e.pageKey);
  return {
    moduleOf,
    tabs: getDashboardTabs().filter(seen),
    pages: getMenuPages().filter(seen)
  };
};

const hostOf = (moduleId, tabs, pages) => {
  const ownTabs = tabs.filter((t) => t.moduleId === moduleId);
  const ownPages = pages.filter((p) => p.moduleId === moduleId);
  const page = ownPages.find((p) => p.hostsParts);
  const tab = ownTabs.find((t) => t.hostsParts) || twinTab(page, ownTabs);
  if (tab || (!page && ownTabs.length)) {
    const entry = tab || ownTabs[0];
    return { kind: 'tab', key: entry.key, path: '/dashboard', to: `/dashboard?tab=${encodeURIComponent(entry.key)}`, entry };
  }
  if (page || ownPages.length) {
    const entry = page || ownPages[0];
    return { kind: 'page', key: entry.key, path: entry.path, to: entry.path, entry };
  }
  return null;
};

/**
 * { hosts: Map(parentId -> { parentId, label, host, parts: [{ key, moduleId, label, component, focus, viewer }] }),
 *   hosted: Map(childId -> parentId) }
 */
export function partsLayout(activeModules) {
  const hosts = new Map();
  const hosted = new Map();
  if (!(activeModules || []).some((m) => m.parent)) return { hosts, hosted };     // no module here is a part
  const { moduleOf, tabs, pages } = visibleEntries(activeModules);
  (activeModules || []).forEach((child) => {
    const parent = child.parent && moduleOf.get(child.parent);
    if (!parent || parent.parent) return;                 // one level only
    const host = hostOf(parent.id, tabs, pages);
    if (!host) return;
    const labels = new Set();
    const childTabs = tabs.filter((t) => t.moduleId === child.id);
    const paired = new Set();
    // a page that is one with a tab keeps its own key and address, and shows the tab's page
    const childPages = pages.filter((p) => p.moduleId === child.id).map((p) => {
      const twin = twinTab(p, childTabs);
      if (!twin) return p;
      if (paired.has(twin)) return null;
      paired.add(twin);
      const all = [twin, ...twinPages(twin)];
      return {
        ...p, label: twin.label, component: tabComponent(twin), twinKey: partKey(twin), sidebarEntry: twin.sidebarEntry,
        focus: all.some((e) => e.focus), viewer: all.some((e) => e.viewer)
      };
    }).filter(Boolean);
    const own = [...childPages, ...childTabs.filter((t) => !paired.has(t))]
      .filter((e) => (labels.has(e.label) ? false : labels.add(e.label)));
    if (!own.length) return;
    const found = hosts.get(parent.id) || { parentId: parent.id, label: parent.label || parent.id, host, parts: [] };
    own.forEach((e) => found.parts.push({
      key: partKey(e), twinKey: e.twinKey, moduleId: child.id, entryKey: e.key, path: e.path, label: e.label, component: e.component,
      focus: !!(e.focus || e.viewer), viewer: !!e.viewer, icon: e.icon, onSelect: e.onSelect, inMenu: e.path !== undefined || !!e.sidebarEntry
    }));
    hosts.set(parent.id, found);
    hosted.set(child.id, parent.id);
  });
  hosts.forEach((h) => { h.parts = sortByLabel(h.parts); });
  return { hosts, hosted };
}

/** Where a link to a hosted part goes: the parent's hosting page with ?part=. */
export function partLocation(host, key) {
  return `${host.to}${host.to.includes('?') ? '&' : '?'}part=${encodeURIComponent(key)}`;
}

/**
 * For an old address of a part (its own menu page path, or its dashboard tab key): where it is now, or null.
 * { parentId, host, part }
 */
export function findPart(activeModules, { path, tabKey }) {
  const { hosts, hosted } = partsLayout(activeModules);
  const wanted = path !== undefined
    ? getMenuPages().find((p) => p.path === path)
    : getDashboardTabs().find((t) => t.key === tabKey);
  if (!wanted || !hosted.has(wanted.moduleId)) return null;
  const found = hosts.get(hosted.get(wanted.moduleId));
  const part = found.parts.find((p) => p.key === partKey(wanted))
    || found.parts.find((p) => p.twinKey === partKey(wanted))
    || found.parts.find((p) => p.moduleId === wanted.moduleId && p.label === wanted.label)
    || found.parts.find((p) => p.moduleId === wanted.moduleId);
  return { parentId: found.parentId, host: found.host, part };
}

/**
 * The left menu after "Dashboard": the modules' own entries (moduleSlots.js menuEntries), with a hosted part's pages
 * indented under its parent's entry and opening there. A parent with no menu entry shows no entries for its parts (they
 * are inside its page).
 */
export function sidebarEntries(activeModules) {
  const { hosts, hosted } = partsLayout(activeModules);
  const out = menuEntries(activeModules, hosted);
  hosts.forEach(({ parentId, host, parts }) => {
    let at = out.findIndex((e) => e.moduleId === parentId && (host.kind === 'tab' ? e.rowKey === host.key : e.path === host.path));
    if (at < 0) at = out.findIndex((e) => e.moduleId === parentId);
    if (at < 0) return;
    out.splice(at + 1, 0, ...parts.filter((p) => p.inMenu).map((p) => ({
      key: `part-${p.key}`, label: p.label, moduleId: p.moduleId, icon: p.icon, onSelect: p.onSelect, child: true,
      partKey: p.key, parentId, path: host.path, tabKey: host.kind === 'tab' ? host.key : undefined, to: partLocation(host, p.key)
    })));
  });
  return out;
}
