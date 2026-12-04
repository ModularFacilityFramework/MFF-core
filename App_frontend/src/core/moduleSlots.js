// Extension point for module dashboard tabs. A module's own frontend entry file
// calls registerDashboardTab() for its side effect, imported once from App.js the
// same way a module's backend routes are require()'d once from core/index.js —
// core itself never imports a specific module by name.
//
// Dashboard.js renders one tab per registered entry whose moduleId is present in
// the /api/modules response, so a tab only appears when its module is actually
// installed and active.
const dashboardTabs = [];

// `position` is optional, WordPress add_menu_page()-style: lower sorts first, core's
// own built-in tabs publish 5/10/15 (see Dashboard.js) so modules have gaps to target
// instead of guessing. Omitted position sorts after every positioned tab, in
// registration order - matches the old append-only behavior for modules that don't
// care where they land.
//
// `sidebarEntry` is optional (default false): when true, Sidebar.js also renders a
// direct left-hand button for this exact tab, navigating to `/dashboard?tab=<key>` -
// the same URL Dashboard.js reads on mount to select this tab, tab bar and all. This
// is NOT a second route/component - unlike registerMenuPage, there is nothing new to
// mount; the button is just a shortcut into Dashboard's own existing tab bar.
// `pageKey` is optional: one of the keys the module itself declared in its own
// module.manifest.json "pages" list (see moduleAccessService.js / docs/MFF-Core_module-
// access.md). When set, this tab/sidebar entry is only ever shown to a user the admin has
// actually granted that page to - see isPageAllowed() below for why this has to live here
// rather than in the module's own register(coreApi) call: register() runs once at app
// startup, before login, so a module has no way to know yet which pages this user can see.
// `icon` is optional: one short text (a symbol or emoji) for this module's left-menu entry; without it the entry shows
// the first letter of its label.
// `focus` is optional (default false): the page can go into Focus mode (header, tab row and menu hidden; button, F key,
// Esc). `viewer` is optional (default false): the page is a viewer (Moorhen, CCP4i2, cryoSPARC) - no padding around it,
// and Focus is on too. Both are read from the tab/page that is open (focusMode.js). Feature test: coreApi.focusMode.
export function registerDashboardTab(moduleId, { key, label, component, position, sidebarEntry, pageKey, icon, focus, viewer, hostsParts }) {
  if (!moduleId || !key || !label || !component) {
    throw new Error('registerDashboardTab requires moduleId, key, label, and component');
  }
  if (position !== undefined && typeof position !== 'number') {
    throw new Error('registerDashboardTab position must be a number if provided');
  }
  if (icon !== undefined && typeof icon !== 'string') {
    throw new Error('registerDashboardTab icon must be a short text if provided');
  }
  dashboardTabs.push({ moduleId, key, label, component, position, sidebarEntry: !!sidebarEntry, pageKey, icon, focus: !!focus, viewer: !!viewer, hostsParts: !!hostsParts });
}

export function getDashboardTabs() {
  return dashboardTabs;
}

// Dashboard tabs and sidebar entries are listed alphabetically by the label the user sees (case-insensitive,
// accents and digits handled by localeCompare), not by registration order or `position`. Returns a new array.
// A leading emoji/symbol is ignored so '🏠 Dashboard' sorts under D, like its text.
const sortKey = (label) => String(label || '').replace(/^[^\p{L}\p{N}]+/u, '');
export function sortByLabel(entries) {
  return [...entries].sort((a, b) => sortKey(a.label).localeCompare(sortKey(b.label), undefined, { sensitivity: 'base', numeric: true }));
}

// Shared by Dashboard.js/Sidebar.js/App.js: a tab/menu-page entry with no pageKey is
// always allowed (today's existing behavior, unchanged). One with a pageKey is allowed
// only when the module's own per-user `pages` array (from GET /api/modules -
// moduleAccessService.js's allowedPagesFor) actually contains it; `pages: null` means the
// caller is logged out (no restriction check possible yet - same "unrestricted" meaning
// moduleAccessService.js already gives it elsewhere).
export function isPageAllowed(mod, pageKey) {
  if (!pageKey) return true;
  if (!mod) return false;
  if (!Array.isArray(mod.pages)) return true;
  return mod.pages.includes(pageKey);
}

// Extension point for modules with a page of their own address, reached via the
// left-hand menu. It is always drawn by the Dashboard, under the tab row: see twinTab() below for when it is one with a
// registerDashboardTab entry (it then shows that tab's page, whatever component it was registered with). Registered the same way — a module's own entry file calls this once, no
// module is ever imported by name here. App.js renders one <Route path> per entry
// whose moduleId is present in the /api/modules response.
const menuPages = [];

// `fullscreen` is no longer a way out of the shell (the tab row always stays): it now means `viewer` - no padding, and
// Focus mode (button or F key) hides the header, the menu and the tabs.
// `pageKey` - see registerDashboardTab's comment above; same meaning here.
// `onSelect` is optional: Sidebar.js calls it (no arguments) inside the click on this page's menu button, before
// navigating - so window.open() in it still counts as the user's own action - on every click, also when the page is
// already open. Only a click calls it: not a reload, a typed address or back/forward. If it fails, the page still opens.
// `underModule` is optional: the id of another module whose menu entry this page's button sits under, indented. The
// module is then listed there and nowhere at top level (no Dashboard tab of its own). No dependency, no access rule.
// See nestMenuEntries() and menuEntries().
// `icon`, `focus`, `viewer` - see registerDashboardTab's comment above; same meaning here.
// `hostsParts` (either function): of a parent module's entries, the one that shows its parts (moduleParts.js).
export function registerMenuPage(moduleId, { key, label, path, component, fullscreen, pageKey, onSelect, underModule, icon, focus, viewer, hostsParts }) {
  if (!moduleId || !key || !label || !path || !component) {
    throw new Error('registerMenuPage requires moduleId, key, label, path, and component');
  }
  if (icon !== undefined && typeof icon !== 'string') {
    throw new Error('registerMenuPage icon must be a short text if provided');
  }
  if (onSelect !== undefined && typeof onSelect !== 'function') {
    throw new Error('registerMenuPage onSelect must be a function if provided');
  }
  if (underModule !== undefined && (typeof underModule !== 'string' || !underModule)) {
    throw new Error('registerMenuPage underModule must be a module id if provided');
  }
  menuPages.push({ moduleId, key, label, path, component, pageKey, onSelect, underModule, icon, focus: !!(focus || fullscreen), viewer: !!(viewer || fullscreen), hostsParts: !!hostsParts });
}

export function getMenuPages() {
  return menuPages;
}

// The sidebar's order: `entries` are the buttons this user sees, already sorted. One with `underModule` follows that
// module's (first) button, marked `child`. When the user sees no such button - module not installed, no access, or no
// menu entry of its own - it stays where the sort put it, as an ordinary entry. One level only: a module that asks to
// sit under another never has others under it. A module that does sit under another loses its dashboard-tab shortcuts
// (entries with `tabKey`): it is listed under that module and nowhere else.
export function nestMenuEntries(entries) {
  const asks = (e) => !!e.underModule && e.underModule !== e.moduleId;
  const asking = new Set(entries.filter(asks).map((e) => e.moduleId));
  const hosts = entries.filter((e) => !e.underModule && !asking.has(e.moduleId));
  const hostOf = (e) => (asks(e) ? hosts.find((h) => h.moduleId === e.underModule) : undefined);
  const under = new Set(entries.filter(hostOf).map((e) => e.moduleId));
  const kept = entries.filter((e) => !(e.tabKey && under.has(e.moduleId)));
  return kept.filter((e) => !hostOf(e)).flatMap((top) => [
    top,
    ...kept.filter((e) => hostOf(e) === top).map((e) => ({ ...e, child: true }))
  ]);
}

// One page, two ways in: a module's dashboard tab and its menu page of the same name are the SAME page. The left menu
// and the tab row both show it, under the tab row, with that tab selected (Dashboard.js). A menu page with no such tab
// gets a tab of its own in the row while it is open.
const sameName = (a, b) => sortKey(a).trim().toLowerCase() === sortKey(b).trim().toLowerCase();

// The row key of an open menu page that has no Dashboard tab.
export const pageRowKey = (page) => `page:${page.moduleId}:${page.key}`;

// The dashboard tab (of `tabs`) that is the same page as this menu page, so a module cannot show one thing from its tab
// and another from the left menu. Of the same module: the tab with the same label; else with the same key; else, when
// the module registers exactly one tab and one menu page, that tab - unless the page asks to sit under another module
// or is guarded by another pageKey (then it is a page of its own).
export function twinTab(page, tabs = dashboardTabs) {
  if (!page) return undefined;
  const own = tabs.filter((t) => t.moduleId === page.moduleId);
  const match = own.find((t) => sameName(t.label, page.label)) || own.find((t) => t.key === page.key);
  if (match) return match;
  const only = (list) => list.filter((e) => e.moduleId === page.moduleId).length === 1;
  if (page.underModule || !only(dashboardTabs) || !only(menuPages)) return undefined;
  return own.find((t) => (t.pageKey || '') === (page.pageKey || ''));
}

export const twinPages = (tab) => menuPages.filter((p) => twinTab(p, [tab]) === tab);

// What the one page shows: the tab's component, unless only the menu page was registered with `hostsParts`.
export function tabComponent(tab) {
  const hosting = !tab.hostsParts && twinPages(tab).find((p) => p.hostsParts);
  return hosting ? hosting.component : tab.component;
}

// The module menu page at this address, if any.
export function shellPageAt(pathname, pages = menuPages) {
  return pages.find((p) => p.path === pathname);
}

// What this user's left menu lists after "Dashboard": the modules' dashboard-tab shortcuts and menu pages they may see,
// alphabetical, nested. Sidebar.js draws it and Dashboard.js reads from it which modules sit under another one.
// `without` (a Set or Map of module ids): modules left out here because they are listed another way (parts of a parent
// module, moduleParts.js).
export function menuEntries(activeModules, without = new Set()) {
  const seen = ({ moduleId, pageKey }) => {
    if (without.has(moduleId)) return false;
    const mod = activeModules.find((m) => m.id === moduleId);
    return !!mod && isPageAllowed(mod, pageKey);
  };
  const tabs = dashboardTabs.filter(seen);
  const pages = menuPages.filter(seen);
  // a tab shortcut and a menu page that are the same page are one entry (the menu page's, under the tab's name), and so
  // are two menu pages that are the same tab
  const listed = new Set(pages.map((p) => twinTab(p, tabs)).filter(Boolean));
  const taken = new Set();
  const once = pages.filter((p) => {
    const twin = twinTab(p, tabs);
    if (!twin || p.underModule) return true;
    return taken.has(twin) ? false : !!taken.add(twin);
  });
  // rowKey: the tab selected in the row while this entry's page is open (Sidebar.js highlights by it)
  const entries = nestMenuEntries(sortByLabel([
    ...tabs.filter((t) => t.sidebarEntry && !listed.has(t)).map((t) => ({
      key: `dashboard-tab-${t.key}`, tabKey: t.key, rowKey: t.key, label: t.label, path: '/dashboard', to: `/dashboard?tab=${encodeURIComponent(t.key)}`, moduleId: t.moduleId, icon: t.icon
    })),
    ...once.map((p) => {
      const twin = twinTab(p, tabs);
      return {
        key: p.key, label: twin && !p.underModule ? twin.label : p.label, path: p.path, to: p.path, moduleId: p.moduleId,
        onSelect: p.onSelect, underModule: p.underModule, icon: p.icon || (twin && twin.icon),
        rowKey: twin ? twin.key : pageRowKey(p), ownKey: pageRowKey(p)
      };
    })
  ]));
  // a module listed under another one has no Dashboard tab, so its pages are never one with a tab
  const under = new Set(entries.filter((e) => e.child).map((e) => e.moduleId));
  return entries.map((e) => (e.ownKey && under.has(e.moduleId) ? { ...e, rowKey: e.ownKey } : e));
}

// The modules that sit under another one for this user -> the path of the page listed there. Such a module has no
// Dashboard tab: this page is how it is reached.
export function nestedModulePaths(activeModules, without) {
  const paths = new Map();
  menuEntries(activeModules, without).filter((e) => e.child && !paths.has(e.moduleId)).forEach((e) => paths.set(e.moduleId, e.path));
  return paths;
}
