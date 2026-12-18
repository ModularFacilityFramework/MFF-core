// The "Help" tab core adds to every module that has help.
//   HelpTabButton   the tab itself, the last one of the row
//   HelpTabView     the module's help in place of the page
//   useHelpModule   whose help that is: the open part's, inside a parent module's page
// The page under it stays mounted while the help shows, so nothing typed in it is lost.
import React from 'react';
import { usePageState } from '../hooks/usePageState';
import { useActivePart } from '../activePart';
import { useShell } from '../components/shellContext';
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
    <button type="button" role="tab" aria-selected={on} className={`mff-tab ${layout.tab} ${on ? layout.tabActive : ''} ${styles.helpTab}`}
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
