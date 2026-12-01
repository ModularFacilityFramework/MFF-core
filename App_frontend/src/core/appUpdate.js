// A page left open reloads itself after an update (core update, module Install/Update/Remove, Update all): its code is
// old and may call routes that no longer exist.
//
// How it knows: GET <api>/app-version (App_backend services/appVersionService.js), asked every minute, when the page
// is looked at again, when the network comes back, and when a request finds a route gone (404). The page is old when
// the server's build has other entry files than this page loaded, or the version has changed since the page started.
//
// Before reloading it waits until: the same new version has been seen twice, 10 seconds apart (an update still being
// finished has time to restart the backend); the server says no update is running; the web server really hands out the
// new index.html; nothing holds the reload (holdReload), no change is being sent, and nobody has typed for 30 seconds.
// Then modules get to save (onBeforeReload) and page state still waiting is sent. While it waits, a notice with
// "Reload now" is shown (components/UpdateNotice.js). It never reloads twice for the same version: if the page is
// still old after reloading, the notice stays and the person decides.
//
// Off in a development server (there is no built main file to compare).
import { getBaseURL, writesInFlight, ROUTE_GONE_EVENT } from './api/client';
import { flushPageState, hasPendingPageState } from './pageState';

export const TIMES = {
  firstCheck: 3000, every: 60000, confirm: 10000, whileWaiting: 5000, typingIdle: 30000,
  routeGoneGap: 10000, beforeReload: 15000
};
const MAX_STATE_TRIES = 3;            // page state that cannot be sent stays in the browser: do not wait for ever
const MAX_RELOADS = 3;                // automatic reloads in RELOAD_WINDOW, whatever the versions say
const RELOAD_WINDOW = 10 * 60 * 1000;
const GUARD_KEY = 'mff.updateReload';
const ENTRY = /static\/(?:js|css)\/main\.[A-Za-z0-9_.-]+\.(?:js|css)$/;

// The entry files this page loaded, as 'static/js/main.<hash>.js'.
export function loadedEntryFiles(doc = document) {
  return Array.from(doc.querySelectorAll('script[src], link[rel="stylesheet"][href]'))
    .map((el) => String(el.getAttribute('src') || el.getAttribute('href') || '').split(/[?#]/)[0])
    .map((url) => (url.match(ENTRY) || [''])[0])
    .filter(Boolean);
}

const fileOf = (p) => (String(p).match(ENTRY) || [''])[0];
const sameFiles = (a, b) => {
  const left = Array.from(new Set(a.map(fileOf))).sort();
  const right = Array.from(new Set(b.map(fileOf))).sort();
  return left.length === right.length && left.every((v, i) => v === right[i]);
};

export function createUpdateWatcher({
  ownFiles, askVersion, readIndexHtml, writes = () => 0, flush = async () => {}, pendingState = () => false,
  reload, storage, now = () => Date.now()
}) {
  const holds = new Map();               // token -> reason
  const savers = new Set();
  const listeners = new Set();
  let first = null;                      // the version this page started with
  let candidate = null;                  // { version, assets, since }
  let notice = null;                     // { manual, reason } while a reload is wanted but not happening
  let lastTyped = -Infinity;
  let stateTries = 0;
  let running = null;

  const announce = (next) => {
    if (JSON.stringify(next) === JSON.stringify(notice)) return;
    notice = next;
    listeners.forEach((fn) => { try { fn(notice); } catch (_) { /* a listener must not stop the others */ } });
  };
  const readGuard = () => {
    try { const g = JSON.parse(storage.getItem(GUARD_KEY) || 'null'); return g && Array.isArray(g.times) ? g : { version: null, times: [] }; } catch (_) { return { version: null, times: [] }; }
  };

  function blocker() {
    if (holds.size) return `Waiting: ${Array.from(holds.values()).pop()}.`;
    if (writes() > 0) return 'Waiting for something still being sent or downloaded.';
    // also just after switching to another tab: the person may be coming back to what they were typing
    if (now() - lastTyped < TIMES.typingIdle) return 'Waiting until you stop typing.';
    return null;
  }

  async function saveEverything() {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), TIMES.beforeReload); });
    try {
      await Promise.race([Promise.all(Array.from(savers).map(async (fn) => fn())), late]);
    } finally {
      clearTimeout(timer);
    }
    await flush();
  }

  function doReload(version) {
    const guard = readGuard();
    const times = guard.times.filter((t) => now() - t < RELOAD_WINDOW).concat(now());
    try { storage.setItem(GUARD_KEY, JSON.stringify({ version, times })); } catch (_) { return false; }
    reload();
    return true;
  }

  async function step() {
    let answer;
    try { answer = await askVersion(); } catch (_) { candidate = null; return; }   // server restarting or away
    if (!answer || !answer.version || !Array.isArray(answer.assets)) { candidate = null; return; }
    const outdated = !sameFiles(answer.assets, ownFiles) || (first !== null && answer.version !== first);
    if (!outdated) {
      if (first === null && !answer.updating) first = answer.version;
      candidate = null;
      announce(null);
      return;
    }
    if (answer.updating) { candidate = null; return; }
    if (!candidate || candidate.version !== answer.version) {
      candidate = { version: answer.version, assets: answer.assets, since: now() };
      return;
    }
    if (now() - candidate.since < TIMES.confirm) return;

    // only a reload that would really give the new page
    let html = '';
    try { html = await readIndexHtml(); } catch (_) { return; }
    if (!answer.assets.every((a) => html.includes(fileOf(a)))) return;

    const guard = readGuard();
    const recent = guard.times.filter((t) => now() - t < RELOAD_WINDOW).length;
    let storable = true;
    try { storage.setItem(`${GUARD_KEY}.probe`, '1'); storage.removeItem(`${GUARD_KEY}.probe`); } catch (_) { storable = false; }
    // without storage a reload loop could not be seen, so the person decides
    if (guard.version === answer.version || recent >= MAX_RELOADS || !storable) { announce({ manual: true, reason: '' }); return; }

    let waiting = blocker();
    if (waiting) { announce({ manual: false, reason: waiting }); return; }
    try { await saveEverything(); } catch (_) { announce({ manual: false, reason: 'Waiting: a page could not save its work yet.' }); return; }
    if (pendingState() && stateTries < MAX_STATE_TRIES) {
      stateTries += 1;
      announce({ manual: false, reason: 'Waiting for your page settings and drafts to be saved.' });
      return;
    }
    waiting = blocker();                 // something may have started while saving
    if (waiting) { announce({ manual: false, reason: waiting }); return; }
    if (!doReload(answer.version)) announce({ manual: true, reason: '' });
  }

  return {
    /** One look at the server, and the reload if it is time. Never two at once. */
    check() {
      if (!running) running = step().catch(() => {}).finally(() => { running = null; });
      return running;
    },
    /** How soon to look again. */
    nextDelay() {
      if (!candidate || (notice && notice.manual)) return TIMES.every;
      return notice ? TIMES.whileWaiting : TIMES.confirm;
    },
    typed() { lastTyped = now(); },
    holdReload(reason = 'something on this page is not finished') {
      const token = Symbol('hold');
      holds.set(token, String(reason).slice(0, 200));
      return () => { holds.delete(token); };
    },
    onBeforeReload(fn) {
      if (typeof fn !== 'function') return () => {};
      savers.add(fn);
      return () => { savers.delete(fn); };
    },
    subscribe(fn) { listeners.add(fn); fn(notice); return () => { listeners.delete(fn); }; },
    /** The person's own "Reload now": saves first, waits for nothing else. */
    async reloadNow() {
      try { await saveEverything(); } catch (_) { /* they asked for it */ }
      if (!doReload(candidate ? candidate.version : null)) reload();
    }
  };
}

const watcher = createUpdateWatcher({
  ownFiles: typeof document !== 'undefined' ? loadedEntryFiles() : [],
  askVersion: async () => {
    const res = await fetch(`${getBaseURL()}/app-version`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  readIndexHtml: async () => {
    const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
    const res = await fetch(`${base}/index.html?update-check=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.text();
  },
  writes: writesInFlight,
  flush: flushPageState,
  pendingState: hasPendingPageState,
  reload: () => window.location.reload(),
  storage: {
    getItem: (k) => window.sessionStorage.getItem(k),
    setItem: (k, v) => window.sessionStorage.setItem(k, v),
    removeItem: (k) => window.sessionStorage.removeItem(k)
  }
});

/** Keep this page from reloading by itself until the returned function is called. `reason` is shown to the person. */
export const holdReload = (reason) => watcher.holdReload(reason);
/** `fn` (may return a promise) runs before an automatic reload; if it fails, the reload is put off. */
export const onBeforeReload = (fn) => watcher.onBeforeReload(fn);
export const subscribeUpdateNotice = (fn) => watcher.subscribe(fn);
export const reloadNow = () => watcher.reloadNow();
export const checkForUpdate = () => watcher.check();

/** Start watching. Returns a function that stops. Does nothing for a development server. */
export function startUpdateWatcher() {
  if (loadedEntryFiles().length === 0) return () => {};
  let timer = null;
  let stopped = false;
  let lastGone = 0;
  const run = async () => {
    clearTimeout(timer);
    await watcher.check();
    if (!stopped) { clearTimeout(timer); timer = setTimeout(run, watcher.nextDelay()); }
  };
  const editable = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
  const onTyped = (e) => { if (editable(e.target)) watcher.typed(); };
  const onSeen = () => { if (document.visibilityState === 'visible') run(); };
  const onGone = () => { if (Date.now() - lastGone > TIMES.routeGoneGap) { lastGone = Date.now(); run(); } };
  ['input', 'change', 'keydown'].forEach((name) => document.addEventListener(name, onTyped, true));
  document.addEventListener('visibilitychange', onSeen);
  window.addEventListener('focus', onSeen);
  window.addEventListener('online', onSeen);
  window.addEventListener(ROUTE_GONE_EVENT, onGone);
  timer = setTimeout(run, TIMES.firstCheck);
  return () => {
    stopped = true;
    clearTimeout(timer);
    ['input', 'change', 'keydown'].forEach((name) => document.removeEventListener(name, onTyped, true));
    document.removeEventListener('visibilitychange', onSeen);
    window.removeEventListener('focus', onSeen);
    window.removeEventListener('online', onSeen);
    window.removeEventListener(ROUTE_GONE_EVENT, onGone);
  };
}
