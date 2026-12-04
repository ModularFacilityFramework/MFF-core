// The help side panel: beside the page, not over it, and still there on the next page and after a reload (page state
// "core.help.panel"). coreApi.ui.HelpIcon and HelpTip's "more" open it.
import React from 'react';
import { closeHelp, useModuleLabel, usePanelState, PANEL_KEY } from './helpStore';
import { setPageState } from '../pageState';
import HelpViewer from './HelpViewer';
import { useShell } from '../components/shellContext';
import styles from './help.module.css';

export default function HelpPanel({ overlay }) {
  const [panel] = usePanelState();
  const labelOf = useModuleLabel();
  const shell = useShell();
  if (!panel.open || !panel.module) return null;
  const home = panel.home || panel.module;
  return (
    <aside className={`${styles.panel} ${shell.focus ? styles.panelFocus : ''} ${overlay ? styles.overlay : ''}`} aria-label="Help" data-testid="help-panel"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeHelp(); } }}>
      <header className={styles.panelHead}>
        <strong>Help — {labelOf(panel.module)}</strong>
        <button type="button" className={styles.close} onClick={closeHelp} aria-label="Close help" title="Close help">×</button>
      </header>
      <HelpViewer compact home={home} view={panel}
        onView={(next) => setPageState(PANEL_KEY, { ...next, open: true, home })} />
    </aside>
  );
}
