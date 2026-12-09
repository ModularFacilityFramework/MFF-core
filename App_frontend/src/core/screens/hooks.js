// Hooks the screen widgets share.
import { createContext, useCallback, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { evalCondition, evalValue } from './expressions';

/** What a node needs from its screen: { session, screenId, bindings, description, names, it, host } */
export const ScreenContext = createContext(null);
export const useScreen = () => useContext(ScreenContext);

/** The session's snapshot; the component draws again whenever it changes. */
export function useSnapshot(session) {
  return useSyncExternalStore(session.subscribe, session.getSnapshot);
}

/** "&Open…" -> "Open…": the mnemonic marker is not shown. */
// eslint-disable-next-line no-control-regex
export const plainText = (text) => String(text === undefined || text === null ? '' : text).replace(/&&/g, '\u0000').replace(/&/g, '').replace(/\u0000/g, '&');

/** The binding of a widget, evaluated for one scope: what a widget needs to know to draw. */
export function readBinding(binding, scope) {
  return {
    enabled: evalCondition(binding.enabled, scope),
    visible: evalCondition(binding.visible, scope),
    checked: binding.checked === undefined ? undefined : evalCondition(binding.checked, scope, false),
    role: roleOf(binding.role, scope)
  };
}

const ROLES = ['danger', 'warn', 'ok', 'muted', 'accent'];
/** {"danger": "<expression>"} -> "danger" when the expression holds. The first role that holds wins. */
export function roleOf(role, scope) {
  if (!role) return null;
  if (typeof role === 'string') return ROLES.includes(role) ? role : null;
  for (const name of ROLES) {
    if (role[name] !== undefined && evalCondition(role[name], scope, false)) return name;
  }
  return null;
}

/** A keyboard key for a widget's main event ("0".."9", "Escape", "F5", "Ctrl+O"). Keys are ignored while a text field has focus. */
export function useKeyBinding(session, key, run, enabled = true) {
  const latest = useRef({ run, enabled });
  latest.current = { run, enabled };
  useEffect(() => {
    if (key === undefined || key === null || key === '') return undefined;
    return session.registerKey(String(key), () => latest.current.enabled, () => latest.current.run());
  }, [session, key]);
}

/** A stable callback that always calls the latest function. */
export function useLatest(fn) {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args) => ref.current(...args), []);
}

/** The value of an input widget: from its variable when it has one, else its own saved/default value. */
export function useInputValue(ctx, node, binding, fallback) {
  const { session, screenId } = ctx;
  const snap = useSnapshot(session);
  const own = (snap.widgets[screenId] || {})[node.name];
  const varName = binding.var;
  const stored = varName ? snap.vars[varName] : own;
  const persist = binding.persist !== false && binding.local !== false;

  // First draw: the value this user kept, else the .ui's own value
  useEffect(() => {
    if (own !== undefined) return;
    const kept = persist ? session.savedWidget(screenId, node.name) : undefined;
    const start = kept !== undefined ? kept : fallback;
    if (start !== undefined) {
      session.setWidget(screenId, node.name, start, { persist: false });
      if (persist && kept !== undefined) session.markPersistable(screenId, node.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, screenId, node.name]);

  const value = stored !== undefined ? stored : (own !== undefined ? own : fallback);
  const setValue = useCallback((next) => {
    session.setWidget(screenId, node.name, next, { persist });
    if (varName) session.setVar(varName, next);
  }, [session, screenId, node.name, varName, persist]);
  return [value, setValue];
}

/** Runs the steps a binding lists under an event ("clicked", "changed", ...). */
export function useEvent(ctx, binding, event) {
  const { session, screenId, names, it } = ctx;
  return useLatest((extra = {}) => {
    const steps = binding.on && binding.on[event];
    if (!steps) return Promise.resolve({ ok: true });
    return session.runSteps(screenId, steps, { names: { ...(names || {}), ...extra }, it, event });
  });
}

export const evalProp = (value, scope) => evalValue(value, scope);
