// The help side panel: docked beside the app, which is made narrower for it (helpDock.js), and still there on the next
// page and after a reload (page state "core.help.panel"; its width, dragged at its left edge, "core.help.panelWidth").
// coreApi.ui.HelpIcon and HelpTip's "More" open it at one section; "Open the full documentation" leads to the whole of
// it - the Help & documentation page (module `help`), or all of this module's help here when there is no such page.
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useInRouterContext } from 'react-router-dom';
import { closeHelp, useModuleLabel, usePanelState, PANEL_KEY } from './helpStore';
import { setPageState } from '../pageState';
import { usePageState } from '../hooks/usePageState';
import { getModules, onModulesChanged } from '../config/modules';
import { getMenuPages, isPageAllowed } from '../moduleSlots';
import HelpViewer from './HelpViewer';
import HelpSection from './HelpSection';
import { DEFAULT_WIDTH, MIN_WIDTH, dock, fitWidth, maxWidth, undock } from './helpDock';
import styles from './help.module.css';

const WIDTH_KEY = 'core.help.panelWidth';
const STEP = 24;
const READER = { module: 'help', path: '/help' };

/** The address of this help on the Help & documentation page. */
export const documentationPath = ({ module, page, anchor }) =>
  `${READER.path}?doc=${encodeURIComponent(module)}${page ? `/${encodeURIComponent(page)}` : ''}${anchor ? `#${encodeURIComponent(anchor)}` : ''}`;

// true when this person has that page: the module `help` is theirs and it has registered a page at /help
function useDocumentationPage() {
  const [there, setThere] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => Promise.resolve()
      .then(() => getModules())
      .then((list) => {
        const mod = (Array.isArray(list) ? list : []).find((m) => m.id === READER.module);
        if (live) setThere(!!mod && getMenuPages().some((p) => p.moduleId === READER.module && p.path === READER.path && isPageAllowed(mod, p.pageKey)));
      })
      .catch(() => {});
    load();
    const off = typeof onModulesChanged === 'function' ? onModulesChanged(load) : undefined;
    return () => { live = false; if (off) off(); };
  }, []);
  return there;
}

function useViewportWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const read = () => setWidth(window.innerWidth);
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, []);
  return width;
}

export default function HelpPanel() {
  const [panel] = usePanelState();
  return panel.open && panel.module ? <Docked panel={panel} /> : null;
}

function Docked({ panel }) {
  const labelOf = useModuleLabel();
  const inRouter = useInRouterContext();
  const reader = useDocumentationPage();
  const viewport = useViewportWidth();
  const [saved, setSaved] = usePageState(WIDTH_KEY, DEFAULT_WIDTH, (v) => typeof v === 'number' && v > 0);
  const [dragged, setDragged] = useState(null);     // the width while the edge is being dragged
  const width = fitWidth(dragged === null ? saved : dragged, viewport);
  const home = panel.home || panel.module;

  useLayoutEffect(() => { dock(width); }, [width]);
  useLayoutEffect(() => undock, []);
  // a viewer that measured the window measures again once the room it has changes
  const settled = dragged === null ? width : null;
  useEffect(() => {
    if (settled === null) return undefined;
    const again = () => window.dispatchEvent(new Event('resize'));
    const t = setTimeout(again, 0);
    return () => { clearTimeout(t); setTimeout(again, 0); };
  }, [settled]);

  const grab = (e) => {
    if (e.button > 0) return;
    e.preventDefault();
    if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId);
    setDragged(width);
  };
  const drag = (e) => { if (dragged !== null) setDragged(fitWidth(window.innerWidth - e.clientX, viewport)); };
  const drop = () => {
    if (dragged === null) return;
    setSaved(width);
    setDragged(null);
  };
  const nudge = (e) => {
    const by = { ArrowLeft: STEP, ArrowRight: -STEP }[e.key];
    if (!by) return;
    e.preventDefault();
    setSaved(fitWidth(width + by, viewport));
  };

  const show = (next, whole) => setPageState(PANEL_KEY, { ...next, open: true, whole, home });
  const full = documentationPath(panel);

  return createPortal(
    <aside className={`mff-help-panel ${styles.panel}`} aria-label="Help" data-testid="help-panel"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeHelp(); } }}>
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div className={`${styles.resize} ${dragged === null ? '' : styles.resizing}`} role="separator" aria-orientation="vertical"
        aria-label="Resize the help panel" aria-valuenow={width} aria-valuemin={Math.min(MIN_WIDTH, maxWidth(viewport))} aria-valuemax={maxWidth(viewport)}
        tabIndex={0} title="Drag to resize" onPointerDown={grab} onPointerMove={drag} onPointerUp={drop} onLostPointerCapture={drop} onKeyDown={nudge} />
      <header className={styles.panelHead}>
        <strong>Help — {labelOf(panel.module)}</strong>
        <button type="button" className={styles.close} onClick={closeHelp} aria-label="Close help" title="Close help">×</button>
      </header>
      {panel.whole ? (
        <HelpViewer compact home={home} view={panel} onView={(next) => show(next, true)} />
      ) : (
        <>
          <HelpSection module={panel.module} page={panel.page} anchor={panel.anchor}
            go={(next) => show({ module: next.module, page: next.page, anchor: next.anchor || '', at: Date.now() }, false)} />
          <footer className={styles.panelFoot}>
            {reader && inRouter
              ? <Link to={full} className={styles.link}>Open the full documentation</Link>
              : (
                <button type="button" className={styles.link}
                  onClick={() => show({ module: panel.module, page: panel.page, anchor: panel.anchor, at: Date.now() }, true)}>
                  Open the full documentation
                </button>
              )}
          </footer>
        </>
      )}
    </aside>,
    document.body
  );
}
