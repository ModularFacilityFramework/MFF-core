// The "Help" tab core adds to every module that has help.
//   HelpTabButton   the tab itself, the last one of the row
//   HelpTabView     the module's help in place of the page
//   HelpTabbedPage  a menu page (which has no tab row of its own) with help: the 30 px row [page | Help]
//   useHelpModule   whose help that is: the open part's, inside a parent module's page
// The page under it stays mounted while the help shows, so nothing typed in it is lost.
import React, { useState } from 'react';
import { usePageState } from '../hooks/usePageState';
import { useActivePart } from '../activePart';
import ShellContext, { useShell } from '../components/shellContext';
import { refreshHelp, useHelpIndex } from './helpStore';
import HelpViewer from './HelpViewer';
import layout from '../styles/AppLayout.module.css';
import styles from './help.module.css';

// Modules whose whole page is help: they get no Help tab of their own. HelpIcon, HelpTip and the panel still work.
const NO_HELP_TAB = ['help'];

const isView = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** { module, hasHelp, entryKey } for the page of `moduleId` shown now. */
export function useHelpModule(moduleId) {
  const part = useActivePart();
  const index = useHelpIndex();
  const mine = part && part.parentId === moduleId ? part.part : null;
  const module = mine ? mine.moduleId : moduleId;
  return { module, hasHelp: index.includes(module) && !NO_HELP_TAB.includes(module), entryKey: mine ? mine.entryKey : null };
}

export function HelpTabButton({ on, onClick }) {
  return (
    <button type="button" role="tab" aria-selected={on} className={`${layout.tab} ${on ? layout.tabActive : ''} ${styles.helpTab}`}
      onClick={() => { refreshHelp(); onClick(); }}>
      <span aria-hidden="true" className={styles.helpTabMark}>?</span>Help
    </button>
  );
}

/** pages: the page names to open first, best first (the tab's own key). */
export function HelpTabView({ module, pages }) {
  const shell = useShell();
  const [view, setView] = usePageState(`core.help.view:${module}`, null, isView);
  return (
    <div className={`${styles.tabView} ${shell.focus ? styles.tabViewFocus : ''}`}>
      <HelpViewer home={module} view={view || { module, page: '' }} onView={setView} fallbacks={pages} fill />
    </div>
  );
}

export function HelpTabbedPage({ moduleId, pageKey, label, children }) {
  const parent = useShell();
  const [slotEl, setSlotEl] = useState(null);
  const { module, hasHelp, entryKey } = useHelpModule(moduleId);
  const [open, setOpen] = usePageState(`core.help.page:${moduleId}:${pageKey}`, false, (v) => typeof v === 'boolean');
  const showing = hasHelp && open;
  // the same tree with or without help: the page is never remounted when the help list arrives
  const shell = React.useMemo(() => (hasHelp ? { ...parent, tabRow: true, slotEl } : parent), [parent, hasHelp, slotEl]);
  return (
    <div className={styles.pageFrame}>
      {hasHelp ? (
        <div className={`${layout.tabRow} ${parent.focus ? layout.hidden : ''}`} data-testid="page-tab-row">
          <div className={layout.tabs} role="tablist" aria-label={label}>
            <button type="button" role="tab" aria-selected={!showing} className={`${layout.tab} ${showing ? '' : layout.tabActive}`}
              onClick={() => setOpen(false)}>{label}</button>
            <HelpTabButton on={showing} onClick={() => setOpen(true)} />
          </div>
          <div className={layout.tabRowSlot} ref={setSlotEl} />
        </div>
      ) : null}
      <ShellContext.Provider value={shell}>
        <div className={`${styles.pageHolder} ${parent.viewer ? styles.pageHolderViewer : ''} ${showing ? layout.hidden : ''}`}>
          {children}
        </div>
      </ShellContext.Provider>
      {showing && <HelpTabView module={module} pages={[entryKey, pageKey]} />}
    </div>
  );
}
