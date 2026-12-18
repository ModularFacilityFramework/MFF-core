// coreApi.ui.ScreenHost: draws a program's generated screen (from its Qt .ui) in the MFF theme and wires it to the program
// through core's backend.
//
//   registerDashboardTab('crystaleye', { key: 'screens', label: 'CrystalEye', viewer: true, focus: true,
//       component: () => <coreApi.ui.ScreenHost module="crystaleye" app="crystaleye" screen="main" /> });
//
// module: the module that shows it (its manifest lists the screens in "nucleoScreens"); app: the program; screen: the
// top-level screen. It fills the area it is given (use it in a `viewer` tab). What the user chose in it is kept per
// user (page state "screens.<app>.<screen>"). Design: docs/MFF-Core_screens.md.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getPageState, setPageState } from '../pageState';
import theme from '../theme';
import { ScreenSession } from './session';
import screensClient from './screensClient';
import { createScreenStats } from './screenStats';
import { ScreenProblem, ScreenView } from './render';
import { plainText, useSnapshot } from './hooks';
import styles from './screens.module.css';

const FALLBACK_POLL_S = 15;

function Dialog({ title, onClose, children, footer }) {
  return (
    <div className={styles.overlay} role="presentation">
      <div className={styles.dialog} role="dialog" aria-modal="true" aria-label={title}>
        <div className={styles.dialogHead}><span>{plainText(title)}</span>{onClose ? <button type="button" className={styles.close} aria-label="Close" onClick={onClose}>×</button> : null}</div>
        <div className={styles.dialogBody}>{children}</div>
        {footer ? <div className={styles.dialogFoot}>{footer}</div> : null}
      </div>
    </div>
  );
}

export default function ScreenHost({ module, app, screen, client = screensClient, className }) {
  const moduleId = module || app;
  const [asked, setAsked] = useState(null);       // { text, resolve } while a confirm dialog is open
  const [dialogs, setDialogs] = useState([]);     // screens opened "as dialog"
  const [subtabs, setSubtabs] = useState([]);     // screens opened as sub-tabs
  const [active, setActive] = useState(screen);
  const hostRef = useRef(null);

  const session = useMemo(() => {
    const key = `screens.${app}.${screen}`;
    const store = { get: () => getPageState(key), set: (value) => setPageState(key, value) };
    const confirm = (text) => new Promise((resolve) => setAsked({ text, resolve }));
    // the timings of what a person does here go to the server's stats log (only with a client that can send them)
    const stats = typeof client.sendStats === 'function' ? createScreenStats({ module: moduleId, app, send: (entries, options) => client.sendStats(entries, options) }) : null;
    const s = new ScreenSession({ module: moduleId, app, top: screen, client, store, confirm, stats });
    return s;
  }, [moduleId, app, screen, client]);

  // The actions only the host can do. There are no others: a module adds none.
  useEffect(() => {
    session.onClientAction = async (name, step, ctx) => {
      if (name === 'openScreen') {
        if (!step.screen) return false;
        await session.loadScreen(step.screen);
        if (step.as === 'dialog') setDialogs((list) => [...list, step.screen]);
        else { setSubtabs((list) => (list.includes(step.screen) ? list : [...list, step.screen])); setActive(step.screen); }
        return true;
      }
      if (name === 'closeScreen') {
        const closing = step.screen || ctx.screen;
        setDialogs((list) => (list.includes(closing) ? list.filter((s) => s !== closing) : list));
        setSubtabs((list) => list.filter((s) => s !== closing));
        setActive((now) => (now === closing ? screen : now));
        return true;
      }
      if (name === 'copy') {
        try { await navigator.clipboard.writeText(String(step.text !== undefined ? step.text : '')); return true; } catch (_) { session.setMessage('Copy failed: the browser did not allow it'); return false; }
      }
      session.setMessage(`This screen asks for an action (${name}) that this MFF does not have.`);
      return false;
    };
  }, [session, screen]);

  useEffect(() => { session.start(); session.loadScreen(screen); return () => session.dispose(); }, [session, screen]);

  // Hidden or closing page: the timings still held are sent now
  useEffect(() => {
    if (!session.stats) return undefined;
    const onHide = () => { if (document.visibilityState === 'hidden') session.stats.finish({ keepalive: true }); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [session]);

  // Keys: one listener for the page; the session decides which binding takes it
  useEffect(() => {
    const onKey = (event) => { if (session.handleKey(event)) event.preventDefault(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session]);

  // Events from the program: one connection for this open screen. Without it, the reads that name events poll.
  const snap = useSnapshot(session);
  const top = session.screens.get(screen);
  const wantsEvents = !!top && top.status === 'ready' && Object.values((top.bindings && top.bindings.reads) || {}).some((r) => r && r.refresh && Array.isArray(r.refresh.events) && r.refresh.events.length);
  useEffect(() => {
    if (!wantsEvents) return undefined;
    let poll = null;
    const startPolling = () => {
      if (poll) return;
      poll = setInterval(() => { if (!document.hidden) session.refreshAll(); }, FALLBACK_POLL_S * 1000);
    };
    const close = client.openEvents(moduleId, app, screen, (message) => {
      if (message.type === 'events') session.handleEvents(message.events);
      else if (message.type === 'reset') session.refreshAll();
      else if (message.type === 'unavailable') startPolling();
    });
    return () => { close(); if (poll) clearInterval(poll); };
  }, [wantsEvents, session, client, moduleId, app, screen]);

  const answer = useCallback((value) => { if (asked) { asked.resolve(value); setAsked(null); } }, [asked]);
  void snap;

  const hostInfo = { theme };
  const entryOf = (name) => session.screens.get(name);
  const shown = entryOf(active) || top;

  let body;
  if (!top || top.status === 'loading') body = <div className={styles.note}>Loading…</div>;
  else if (top.status !== 'ready') body = <ScreenProblem entry={top} name={screen} />;
  else if (!shown || shown.status !== 'ready') body = shown ? <ScreenProblem entry={shown} name={active} /> : <div className={styles.note}>Loading…</div>;
  else body = <ScreenView session={session} screenId={active} entry={shown} app={app} host={hostInfo} />;

  return (
    <div ref={hostRef} className={[styles.host, className].filter(Boolean).join(' ')} data-testid="screen-host" data-app={app} data-screen={screen}
      style={{ flex: '1 1 0', minHeight: 0 }}>
      {subtabs.length ? (
        <div className={styles.hostTabs} role="tablist">
          {[screen, ...subtabs].map((name) => (
            <button key={name} type="button" role="tab" aria-selected={name === active} className={['mff-tab', styles.tab, name === active ? styles.tabOn : ''].join(' ')} onClick={() => setActive(name)}>
              {plainText((entryOf(name) && entryOf(name).description && entryOf(name).description.title) || name)}
            </button>
          ))}
        </div>
      ) : null}
      {body}
      {dialogs.map((name, index) => {
        const entry = entryOf(name);
        return (
          <Dialog key={`${name}-${index}`} title={(entry && entry.description && entry.description.title) || name}
            onClose={() => setDialogs((list) => list.filter((_, i) => i !== index))}>
            {entry && entry.status === 'ready' ? <ScreenView session={session} screenId={name} entry={entry} app={app} host={hostInfo} /> : <div className={styles.note}>Loading…</div>}
          </Dialog>
        );
      })}
      {asked ? (
        <Dialog title="Confirm" onClose={() => answer(false)} footer={(
          <>
            <button type="button" className={styles.button} onClick={() => answer(false)}>Cancel</button>
            <button type="button" className={[styles.button, styles.buttonOn].join(' ')} onClick={() => answer(true)}>OK</button>
          </>
        )}>
          {asked.text}
        </Dialog>
      ) : null}
    </div>
  );
}

export { ScreenHost };
