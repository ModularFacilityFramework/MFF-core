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
// mount; the button is just a shortcut into Dashboard's own existing tab bar. A
// module that wants a sidebar entry without living inside Dashboard's tab bar still
// wants registerMenuPage, not this.
export function registerDashboardTab(moduleId, { key, label, component, position, sidebarEntry }) {
  if (!moduleId || !key || !label || !component) {
    throw new Error('registerDashboardTab requires moduleId, key, label, and component');
  }
  if (position !== undefined && typeof position !== 'number') {
    throw new Error('registerDashboardTab position must be a number if provided');
  }
  dashboardTabs.push({ moduleId, key, label, component, position, sidebarEntry: !!sidebarEntry });
}

export function getDashboardTabs() {
  return dashboardTabs;
}

// Extension point for modules with their own standalone page, reached via the
// left-hand menu instead of being embedded as a Dashboard tab (registerDashboardTab
// above). Registered the same way — a module's own entry file calls this once, no
// module is ever imported by name here. App.js renders one <Route path> per entry
// whose moduleId is present in the /api/modules response.
const menuPages = [];

// `fullscreen` is optional, default false: a page opts out of the app's
// persistent shell (header + sidebar) only if it explicitly sets this true -
// e.g. a module that genuinely needs a full-screen view with no chrome.
// Every other page (the default) renders nested inside the shell, which
// never unmounts between routes - see App.js/Layout.js.
export function registerMenuPage(moduleId, { key, label, path, component, fullscreen }) {
  if (!moduleId || !key || !label || !path || !component) {
    throw new Error('registerMenuPage requires moduleId, key, label, path, and component');
  }
  menuPages.push({ moduleId, key, label, path, component, fullscreen: !!fullscreen });
}

export function getMenuPages() {
  return menuPages;
}
