// Fetches the active module list from the backend's module registry (GET /api/modules).
// Mirrors the caching pattern in ./appConfig.js. Returns [] on any failure or when
// no modules are installed — core must render correctly either way.
//
// The list is per user: the request carries the access token (via the shared axios
// client), and the backend then drops every module that user has not been granted
// (Setup -> Preferences -> Modules -> Access). Because of that, the cache must be thrown away
// whenever who is logged in changes - resetModules() does that and tells every
// holder of the list (App.js routes, Layout sidebar) to re-fetch.
import api from '../api/client';

const MODULES_CHANGED_EVENT = 'app:modules:changed';

let modulesCache = null;
let modulesPromise = null;
// Bumped by resetModules() so an in-flight request started before a login/logout can
// recognize itself as stale once it finally resolves - see getModules()'s comment below.
let modulesEpoch = 0;

export async function getModules(forceRefresh = false) {
  if (modulesCache && !forceRefresh) return modulesCache;
  if (modulesPromise) return modulesPromise;

  // A real race, not hypothetical: App.js/Layout.js both call this unconditionally on
  // mount, before login (no access token yet, so the backend's response is the
  // logged-out/unrestricted shape). A predetermined-mode tester's QR link navigates
  // straight to /login, which mounts the whole app fresh - that first unauthenticated
  // fetch starts, then auth.login() succeeds moments later and calls resetModules(),
  // which starts a second, authenticated fetch. If the FIRST (unauthenticated) request
  // is slower - a QR scan over flaky mobile data, say - and resolves after the second,
  // its .then() below would otherwise unconditionally overwrite the cache, clobbering
  // the correct per-user result with the stale logged-out one. Capturing this call's
  // epoch and only writing the cache if nothing has reset since closes that race.
  const epoch = modulesEpoch;
  modulesPromise = api.get('/modules', { timeout: 5000 })
    .then(res => {
      const data = Array.isArray(res.data) ? res.data : [];
      if (epoch === modulesEpoch) modulesCache = data;
      return data;
    })
    .catch(err => {
      console.error('Failed to fetch modules from backend, assuming none installed:', err.message);
      return [];
    })
    .finally(() => {
      if (epoch === modulesEpoch) modulesPromise = null;
    });

  return modulesPromise;
}

export function getModulesSync() {
  return modulesCache || [];
}

// Call on login and logout: the next getModules() fetches the new user's list, and
// subscribers (see onModulesChanged) are told to do so now.
export function resetModules() {
  modulesEpoch++;
  modulesCache = null;
  modulesPromise = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(MODULES_CHANGED_EVENT));
}

// Subscribe to resetModules(). Returns the unsubscribe function.
export function onModulesChanged(callback) {
  window.addEventListener(MODULES_CHANGED_EVENT, callback);
  return () => window.removeEventListener(MODULES_CHANGED_EVENT, callback);
}

const modulesApi = { getModules, getModulesSync, resetModules, onModulesChanged };
export default modulesApi;
