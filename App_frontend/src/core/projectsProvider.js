// The one place where "projects" come from for core's shared project picker (components/ProjectPicker.js). A module that
// owns projects (the Science module) registers a provider through coreApi.registerProjectsProvider(provider); every
// other module reaches projects only through coreApi.ui.ProjectPicker, never by importing the owner.
//
//   provider = {
//     list({ scope, search, includeArchived }) -> Promise<Project[]>   scope: 'mine' | 'shared' | 'all'
//     get(id)                                  -> Promise<Project|null>
//     create({ title, description })           -> Promise<Project>      (optional: without it "+ New project" is hidden)
//   }
//   Project = { id, number, title, owner_label, access, can_write, can_manage, archived, item_count, updated_at }
//
// Registered once at startup by the owner; the picker reads it when it renders and again if it changes.
let provider = null;
const listeners = new Set();

function valid(p) {
    return !!p && typeof p.list === 'function' && typeof p.get === 'function' && (p.create === undefined || typeof p.create === 'function');
}

/** Returns an unregister function. A second registration replaces the first (the owner module is the only caller). */
export function registerProjectsProvider(next) {
    if (!valid(next)) throw new Error('registerProjectsProvider: provider needs list(), get() and optionally create()');
    provider = next;
    listeners.forEach((fn) => { try { fn(); } catch (_) { /* a listener must never break registration */ } });
    return () => {
        if (provider === next) { provider = null; listeners.forEach((fn) => { try { fn(); } catch (_) { /* ignore */ } }); }
    };
}

export function getProjectsProvider() { return provider; }
export function subscribeProjectsProvider(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function __resetProjectsProviderForTests() { provider = null; listeners.clear(); }
