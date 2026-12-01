// The self-reload after an update (appUpdate.js): when it reloads, and everything that puts it off.
import api, { writesInFlight, ROUTE_GONE_EVENT } from './api/client';
import { createUpdateWatcher, loadedEntryFiles, TIMES } from './appUpdate';

const OLD = ['static/js/main.old11111.js', 'static/css/main.old11111.css'];
const NEW = ['static/css/main.new22222.css', 'static/js/main.new22222.js'];
const html = (files) => files.map((f) => `<script src="/MFF/${f}"></script>`).join('');

function rig(overrides = {}) {
  const state = {
    time: 100000, server: { version: 'v1', assets: OLD, updating: false }, served: null, writes: 0,
    pending: false, reloads: 0, flushed: 0, store: new Map(), notices: [], asks: 0
  };
  const deps = {
    ownFiles: OLD,
    askVersion: async () => { state.asks += 1; if (state.server instanceof Error) throw state.server; return state.server; },
    readIndexHtml: async () => html(state.served || state.server.assets),
    writes: () => state.writes,
    flush: async () => { state.flushed += 1; },
    pendingState: () => state.pending,
    reload: () => { state.reloads += 1; },
    storage: { getItem: (k) => (state.store.has(k) ? state.store.get(k) : null), setItem: (k, v) => state.store.set(k, v), removeItem: (k) => state.store.delete(k) },
    now: () => state.time,
    ...overrides
  };
  const watcher = createUpdateWatcher(deps);
  watcher.subscribe((n) => state.notices.push(n));
  const later = async (ms = TIMES.confirm) => { state.time += ms; await watcher.check(); };
  const update = (version = 'v2', assets = NEW) => { state.server = { version, assets, updating: false }; };
  const notice = () => state.notices[state.notices.length - 1];
  return { state, watcher, later, update, notice, deps };
}

test('nothing happens while nothing changes, a restart included', async () => {
  const { state, later, notice } = rig();
  await later();
  state.server = new Error('restarting');
  await later();
  state.server = { version: 'v1', assets: OLD, updating: false };
  await later(); await later();
  expect(state.reloads).toBe(0);
  expect(notice()).toBeNull();
});

test('a new build reloads once it has been seen twice, 10 seconds apart, after saving', async () => {
  const order = [];
  const r = rig({ flush: async () => { order.push('flush'); }, reload: () => { order.push('reload'); } });
  r.watcher.onBeforeReload(async () => { order.push('module saves'); });
  await r.later();
  r.update();
  await r.later();
  expect(order).toEqual([]);
  expect(r.watcher.nextDelay()).toBe(TIMES.confirm);
  await r.later(TIMES.confirm - 1);
  expect(order).toEqual([]);
  await r.later(1);
  expect(order).toEqual(['module saves', 'flush', 'reload']);
});

test('a page that was already old at its first question reloads', async () => {
  const { state, later, update } = rig();
  update();
  await later(); await later();
  expect(state.reloads).toBe(1);
});

test('the same files but a new version (a backend-only core update) reloads too', async () => {
  const { state, later, update } = rig();
  await later();
  update('v2', OLD);
  await later(); await later();
  expect(state.reloads).toBe(1);
});

test('not while an update is running, nor across the restart: the wait starts again', async () => {
  const { state, later, update } = rig();
  await later();
  update();
  state.server.updating = true;
  await later(); await later(); await later();
  expect(state.reloads).toBe(0);
  state.server.updating = false;
  await later();                                  // seen once
  state.server = new Error('the backend is restarting');
  await later();
  update('v3');                                   // back, and now what it says is different again
  await later();
  expect(state.reloads).toBe(0);
  await later();
  expect(state.reloads).toBe(1);
});

test('no complete build, or a web server still handing out another page: no reload', async () => {
  const { state, later, update } = rig();
  await later();
  state.server = { version: null, assets: null, updating: false };
  await later(); await later();
  update();
  state.served = OLD;                             // a copy or a cache in front still gives the old index.html
  await later(); await later(); await later();
  expect(state.reloads).toBe(0);
  state.served = null;
  await later();
  expect(state.reloads).toBe(1);
});

test.each([
  ['a hold', (r) => { const release = r.watcher.holdReload('files are chosen but not uploaded'); return release; }, /files are chosen/],
  ['a change being sent', (r) => { r.state.writes = 1; return () => { r.state.writes = 0; }; }, /being sent/],
  ['page state not saved yet', (r) => { r.state.pending = true; return () => { r.state.pending = false; }; }, /drafts/],
  ['a page that cannot save', (r) => { const off = r.watcher.onBeforeReload(async () => { throw new Error('no'); }); return off; }, /could not save/]
])('%s puts the reload off, says why, and lets it happen afterwards', async (_name, block, why) => {
  const r = rig();
  await r.later();
  const end = block(r);
  r.update();
  await r.later(); await r.later();
  expect(r.state.reloads).toBe(0);
  expect(r.notice()).toEqual({ manual: false, reason: expect.stringMatching(why) });
  expect(r.watcher.nextDelay()).toBe(TIMES.whileWaiting);
  end();
  await r.later();
  expect(r.state.reloads).toBe(1);
});

test('typing puts it off until 30 seconds without a key', async () => {
  const r = rig();
  await r.later();
  r.update();
  await r.later();
  r.watcher.typed();
  await r.later(TIMES.typingIdle - 1);
  expect(r.state.reloads).toBe(0);
  expect(r.notice().reason).toMatch(/typing/);
  await r.later(1);
  expect(r.state.reloads).toBe(1);
});

test('page state that can never be sent does not stop the reload for ever', async () => {
  const r = rig();
  await r.later();
  r.state.pending = true;
  r.update();
  await r.later();
  for (let i = 0; i < 3; i += 1) await r.later();
  expect(r.state.reloads).toBe(0);
  await r.later();
  expect(r.state.reloads).toBe(1);
});

test('a hold taken while the page was saving is respected', async () => {
  const r = rig();
  r.watcher.onBeforeReload(() => { r.watcher.holdReload('an upload has just started'); });
  await r.later();
  r.update();
  await r.later(); await r.later();
  expect(r.state.reloads).toBe(0);
});

test('never twice for the same version: a page still old after reloading asks the person', async () => {
  const first = rig();
  first.update();
  await first.later(); await first.later();
  expect(first.state.reloads).toBe(1);
  // the page after that reload, same tab (same storage), still holding the old files
  const again = rig({ storage: first.deps.storage });
  again.update();
  await again.later(); await again.later(); await again.later();
  expect(again.state.reloads).toBe(0);
  expect(again.notice()).toEqual({ manual: true, reason: '' });
  expect(again.watcher.nextDelay()).toBe(TIMES.every);
  await again.watcher.reloadNow();
  expect(again.state.reloads).toBe(1);
});

test('at most 3 automatic reloads in 10 minutes, and none when a loop could not be seen', async () => {
  const store = rig().deps.storage;
  let total = 0;
  for (let i = 0; i < 5; i += 1) {
    const r = rig({ storage: store });
    r.update(`v${i + 2}`);
    await r.later(); await r.later();
    total += r.state.reloads;
  }
  expect(total).toBe(3);
  const blocked = rig({ storage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => {} } });
  blocked.update();
  await blocked.later(); await blocked.later();
  expect(blocked.state.reloads).toBe(0);
  expect(blocked.notice().manual).toBe(true);
});

test('"Reload now" saves first and does not wait for holds', async () => {
  const r = rig();
  r.watcher.holdReload('x');
  r.update();
  await r.later(); await r.later();
  await r.watcher.reloadNow();
  expect(r.state.flushed).toBe(1);
  expect(r.state.reloads).toBe(1);
});

test('the entry files a page loaded are read from its tags; a development server has none', () => {
  const doc = document.implementation.createHTMLDocument('x');
  doc.head.innerHTML = '<link rel="stylesheet" href="/MFF/static/css/main.aaa.css"><link rel="icon" href="/favicon.ico">'
    + '<script src="/MFF/static/js/main.bbb.js"></script><script src="/MFF/static/js/453.ccc.chunk.js"></script>';
  expect(loadedEntryFiles(doc).sort()).toEqual(['static/css/main.aaa.css', 'static/js/main.bbb.js']);
  doc.head.innerHTML = '<script src="/static/js/bundle.js"></script>';
  expect(loadedEntryFiles(doc)).toEqual([]);
});

describe('what core\'s own requests tell the watcher', () => {
  const original = api.defaults.adapter;
  afterEach(() => { api.defaults.adapter = original; });
  const answer = (status) => async (config) => {
    const response = { data: {}, status, statusText: '', headers: {}, config };
    if (status >= 400) { const err = new Error(`HTTP ${status}`); err.config = config; err.response = response; throw err; }
    return response;
  };

  test('changes and downloads are counted while they are being sent, and only then', async () => {
    const during = [];
    api.defaults.adapter = async (config) => { during.push(writesInFlight()); return answer(200)(config); };
    await api.get('/a');
    await api.post('/b', {});
    await api.delete('/c');
    await api.get('/d', { responseType: 'blob' });
    expect(during).toEqual([0, 1, 1, 1]);
    expect(writesInFlight()).toBe(0);
  });

  test('a failed or cancelled request is not left counted', async () => {
    api.defaults.adapter = answer(500);
    await expect(api.post('/b', {})).rejects.toThrow();
    api.defaults.adapter = answer(403);
    await expect(api.put('/b', {})).rejects.toThrow();
    api.defaults.adapter = answer(200);
    const stop = new AbortController();
    stop.abort();
    await expect(api.post('/b', {}, { signal: stop.signal })).rejects.toBeTruthy();
    expect(writesInFlight()).toBe(0);
  });

  test('a route that is gone is announced', async () => {
    const heard = jest.fn();
    window.addEventListener(ROUTE_GONE_EVENT, heard);
    api.defaults.adapter = answer(404);
    await expect(api.get('/old-route')).rejects.toThrow();
    api.defaults.adapter = answer(400);
    await expect(api.get('/bad')).rejects.toThrow();
    window.removeEventListener(ROUTE_GONE_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
