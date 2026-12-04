// Focus mode: a viewer module (Moorhen, CCP4i2, cryoSPARC) can hide every bar - header, tab row, menu - and keep only a
// 3 px brand line and a small floating pill that brings them back. A module turns it on for its page with the
// `focus: true` (or `viewer: true`, which also removes the padding) option of registerDashboardTab / registerMenuPage.
//
import { twinTab } from './moduleSlots';
//
// Pure rules here (tested without a browser); Layout.js draws the button, the line and the pill.

// The F key toggles Focus only when the person is not typing: no modifier key, and the focus is not in a field.
export function isTypingTarget(el) {
    if (!el || !el.tagName) return false;
    const tag = String(el.tagName).toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    return !!el.isContentEditable || (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true');
}

// What a key press does: 'toggle' (F), 'exit' (Esc while Focus is on), or null.
export function focusKeyAction(event, { focusable, focused }) {
    if (!event || event.defaultPrevented) return null;
    if (event.key === 'Escape') return focused ? 'exit' : null;
    if ((event.key === 'f' || event.key === 'F') && focusable && !event.ctrlKey && !event.metaKey && !event.altKey && !isTypingTarget(event.target)) {
        return 'toggle';
    }
    return null;
}

// The page that is open, from the module slots: { moduleId, label, focus, viewer } or null for a core page.
// `tabKey` is the Dashboard tab shown (dashboardTabState.js), `pathname` the router's path.
export function currentPageOptions({ pathname, tabKey, dashboardTabs, menuPages, activeModules }) {
    const labelOf = (moduleId) => {
        const mod = (activeModules || []).find((m) => m.id === moduleId);
        return (mod && mod.label) || moduleId;
    };
    const wrap = (entry) => ({
        moduleId: entry.moduleId, label: labelOf(entry.moduleId) || entry.label,
        focus: !!(entry.focus || entry.viewer), viewer: !!entry.viewer
    });
    // a tab and a menu page that are the same page have the same options, whichever way it was opened
    const both = (entry, others) => wrap({
        ...entry, focus: entry.focus || others.some((o) => o.focus), viewer: entry.viewer || others.some((o) => o.viewer)
    });
    if (pathname === '/dashboard') {
        const tab = (dashboardTabs || []).find((t) => t.key === tabKey);
        return tab ? both(tab, (menuPages || []).filter((p) => twinTab(p, [tab]) === tab)) : null;
    }
    const page = (menuPages || []).find((p) => p.path === pathname);
    if (!page) return null;
    const tab = twinTab(page, dashboardTabs || []);
    return both(page, tab ? [tab] : []);
}
