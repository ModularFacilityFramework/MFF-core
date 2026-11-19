// Fetches the active module list from the backend's module registry (GET /api/modules).
// Mirrors the caching pattern in ./appConfig.js.
//
// A FAILED fetch is never an empty list. A timeout, a network error, a 5xx while the backend restarts (30-60 s
// after a module Install/Update) or a non-array answer (a proxy's HTML error page) means "the list is unknown":
//   - the last good list is kept and returned (it is only dropped when who is logged in changes, see
//     resetModules - the list is per user);
//   - with no last good list, getModules() REJECTS, so a caller can never mistake "could not ask" for "none installed";
//   - getModulesStatus().unreachable is true until a fetch succeeds, and a background retry (2 s, doubling to 30 s)
//     keeps asking; when the backend is back, subscribers are told (onModulesChanged) so every holder of the list
//     refreshes by itself. useModulesStatus() exposes the flag to a component ("Can't reach the server - retrying...").
// An empty array from the backend is a real answer: nothing installed (or nothing this user may use).
//
// The list is per user: the request carries the access token (via the shared axios
// client), and the backend then drops every module that user has not been granted
// (Setup -> Preferences -> Modules -> Access). Because of that, the cache must be thrown away
// whenever who is logged in changes - resetModules() does that and tells every
// holder of the list (App.js routes, Layout sidebar) to re-fetch.
import api from '../api/client';

const MODULES_CHANGED_EVENT = 'app:modules:changed';
const MODULES_STATUS_EVENT = 'app:modules:status';
export const RETRY_MIN_MS = 2000;
export const RETRY_MAX_MS = 30000;

let modulesCache = null;     // the last good list (null: never loaded for this user)
let modulesPromise = null;
// Bumped by resetModules() so an in-flight request started before a login/logout can
// recognize itself as stale once it finally resolves - see getModules()'s comment below.
let modulesEpoch = 0;
let unreachable = false;
let retryTimer = null;
let retryDelay = RETRY_MIN_MS;

const emit = (name) => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(name)); };

function setUnreachable(value) {
  if (unreachable === value) return;
  unreachable = value;
  emit(MODULES_STATUS_EVENT);
}

async function fetchModules(epoch) {
  const res = await api.get('/modules', { timeout: 5000 });
  if (!Array.isArray(res.data)) throw new Error('Unexpected answer from /modules (not a list)');
  if (epoch === modulesEpoch) {
    modulesCache = res.data;
    retryDelay = RETRY_MIN_MS;
    setUnreachable(false);
  }
  return res.data;
}

function scheduleRetry(epoch) {
  if (retryTimer || epoch !== modulesEpoch) return;
  retryTimer = setTimeout(async () => {
    retryTimer = null;
    if (epoch !== modulesEpoch) return;
    try {
      await fetchModules(epoch);
      emit(MODULES_CHANGED_EVENT);   // back: every subscriber re-reads (cache hit)
    } catch (err) {
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
      scheduleRetry(epoch);
    }
  }, retryDelay);
}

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
  // its result would otherwise overwrite the cache, clobbering the correct per-user
  // result with the stale logged-out one. Capturing this call's epoch and only writing
  // the cache if nothing has reset since closes that race.
  const epoch = modulesEpoch;
  modulesPromise = fetchModules(epoch)
    .catch(err => {
      console.error('Could not fetch modules from the backend (keeping the last list, retrying):', err.message);
      if (epoch === modulesEpoch) {
        setUnreachable(true);
        scheduleRetry(epoch);
        if (modulesCache) return modulesCache;
      }
      throw err;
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
  clearTimeout(retryTimer);
  retryTimer = null;
  retryDelay = RETRY_MIN_MS;
  setUnreachable(false);
  emit(MODULES_CHANGED_EVENT);
}

// True while the last fetch failed and no fetch has succeeded since (a retry is running).
export function getModulesStatus() {
  return { unreachable };
}

export function onModulesStatusChanged(callback) {
  window.addEventListener(MODULES_STATUS_EVENT, callback);
  return () => window.removeEventListener(MODULES_STATUS_EVENT, callback);
}

// Subscribe to resetModules(). Returns the unsubscribe function.
export function onModulesChanged(callback) {
  window.addEventListener(MODULES_CHANGED_EVENT, callback);
  return () => window.removeEventListener(MODULES_CHANGED_EVENT, callback);
}

const modulesApi = { getModules, getModulesSync, getModulesStatus, resetModules, onModulesChanged, onModulesStatusChanged };
export default modulesApi;
