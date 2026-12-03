// The registries of generated screens:
//  - custom widgets: a promoted Qt class (or a binding's "custom") is drawn by the React component registered under its
//    name. coreApi.screens.registerWidget(moduleId, 'PlateMapView', Component). A name nobody registered is a labelled
//    box on the page, never a blank screen (render.js).
//  - client actions: what a binding step {"client": "<name>"} may run in the browser. Only these names run; a binding
//    cannot run anything else here. coreApi.screens.registerAction(moduleId, 'name', fn).
const widgets = new Map();        // class name -> { moduleId, Component }
const actions = new Map();        // action name -> { moduleId, run }
const listeners = new Set();

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const notify = () => listeners.forEach((fn) => { try { fn(); } catch (_) { /* a listener must not break the others */ } });
export const subscribeRegistry = (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/**
 * Component props (the contract, contract: 1): { node, props, value, setValue, disabled, send, image, theme, objectName }.
 * `props` are the binding's props, evaluated. `send(name, args)` asks a quick request the screen's bindings offer (the
 * binding must name it). A widget never reaches Nucleo itself. The module that owns the program wins over a built-in of
 * the same name; two modules with one name: the first stays and the clash is logged.
 */
export function registerWidget(moduleId, className, Component, options = {}) {
  if (typeof moduleId !== 'string' || !NAME.test(className) || (typeof Component !== 'function' && typeof Component !== 'object')) {
    // eslint-disable-next-line no-console
    console.error(`screens.registerWidget: needs a module id, a class name and a component (got ${moduleId}, ${className})`);
    return false;
  }
  const existing = widgets.get(className);
  if (existing && existing.moduleId !== moduleId && existing.moduleId !== 'core') {
    // eslint-disable-next-line no-console
    console.error(`screens.registerWidget: ${className} is already registered by module '${existing.moduleId}'; '${moduleId}' is ignored`);
    return false;
  }
  widgets.set(className, { moduleId, Component, contract: options.contract || 1 });
  notify();
  return true;
}

export const getWidget = (className) => (widgets.get(className) || {}).Component || null;

export function registerAction(moduleId, name, run) {
  if (typeof moduleId !== 'string' || !NAME.test(name) || typeof run !== 'function') {
    // eslint-disable-next-line no-console
    console.error(`screens.registerAction: needs a module id, a name and a function (got ${moduleId}, ${name})`);
    return false;
  }
  const existing = actions.get(name);
  if (existing && existing.moduleId !== moduleId) {
    // eslint-disable-next-line no-console
    console.error(`screens.registerAction: ${name} is already registered by module '${existing.moduleId}'; '${moduleId}' is ignored`);
    return false;
  }
  actions.set(name, { moduleId, run });
  return true;
}

export const getAction = (name) => (actions.get(name) || {}).run || null;

/** For the tests. */
export function clearRegistry() { widgets.clear(); actions.clear(); }
