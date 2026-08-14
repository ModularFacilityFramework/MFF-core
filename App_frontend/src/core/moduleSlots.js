// Extension point for module dashboard tabs. A module's own frontend entry file
// calls registerDashboardTab() for its side effect, imported once from App.js the
// same way a module's backend routes are require()'d once from core/index.js —
// core itself never imports a specific module by name.
//
// Dashboard.js renders one tab per registered entry whose moduleId is present in
// the /api/modules response, so a tab only appears when its module is actually
// installed and active.
const dashboardTabs = [];

export function registerDashboardTab(moduleId, { key, label, component }) {
  if (!moduleId || !key || !label || !component) {
    throw new Error('registerDashboardTab requires moduleId, key, label, and component');
  }
  dashboardTabs.push({ moduleId, key, label, component });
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

export function registerMenuPage(moduleId, { key, label, path, component }) {
  if (!moduleId || !key || !label || !path || !component) {
    throw new Error('registerMenuPage requires moduleId, key, label, path, and component');
  }
  menuPages.push({ moduleId, key, label, path, component });
}

export function getMenuPages() {
  return menuPages;
}
