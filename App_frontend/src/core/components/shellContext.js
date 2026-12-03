// What the app shell (Layout.js) shares with what it frames:
//   focus        Focus mode is on: the header, the tab row and the menu are hidden (see focusMode.js).
//   viewer       the page shown is a viewer (no padding around it).
//   tabRow       the Dashboard's tab row exists: its right end is a slot (`slotEl`) where the project picker of the
//                module's ProjectTabs goes, so the module's tabs and the project share ONE 30 px row.
//   projectLabel the project ProjectTabs shows now (the Focus pill names it).
import React, { createContext, useContext, useMemo, useState } from 'react';

const none = { focus: false, viewer: false, tabRow: false, slotEl: null, projectLabel: '', setProjectLabel: () => {} };
const ShellContext = createContext(none);

export const useShell = () => useContext(ShellContext);

// Layout wraps the routed page in this: Focus + viewer + the project the page shows (reported by ProjectTabs).
export function ShellProvider({ focus, viewer, children }) {
    const [projectLabel, setProjectLabel] = useState('');
    const value = useMemo(() => ({ ...none, focus: !!focus, viewer: !!viewer, projectLabel, setProjectLabel }), [focus, viewer, projectLabel]);
    return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

// Dashboard wraps its tab content in this once its tab row has rendered, so ProjectTabs knows to use the row's slot.
export function TabRowProvider({ slotEl, children }) {
    const parent = useShell();
    const value = useMemo(() => ({ ...parent, tabRow: true, slotEl }), [parent, slotEl]);
    return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export default ShellContext;
