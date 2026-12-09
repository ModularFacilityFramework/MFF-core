import { createScreenStats, readServerTiming } from './screenStats';
import { ScreenSession } from './session';

// A clock and timers the test moves by hand.
function world() {
  let t = 1000;
  const timers = new Map();
  let nextId = 1;
  const sent = [];
  const setTimer = (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: t + ms }); return id; };
  const clearTimer = (id) => { timers.delete(id); };
  const advance = (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      t = due[1].at; timers.delete(due[0]); due[1].fn();
    }
    t = end;
  };
  const stats = createScreenStats({ module: 'crystaleye', app: 'crystaleye', send: (entries, options) => { sent.push({ entries, options }); }, now: () => t, setTimer, clearTimer });
  return { stats, sent, advance, now: () => t };
}

describe('readServerTiming', () => {
  test('reads core, nucleo and screen from the header or the browser\'s entries', () => {
    expect(readServerTiming('core;dur=12.5, nucleo;dur=9, screen;dur=3')).toEqual({ coreMs: 12.5, nucleoMs: 9, screenMs: 3 });
    expect(readServerTiming([{ name: 'core', duration: 4 }, { name: 'cdn', duration: 1 }])).toEqual({ coreMs: 4 });
    expect(readServerTiming(undefined)).toEqual({});
    expect(readServerTiming('garbage')).toEqual({});
  });
});

describe('an action and what it causes', () => {
  test('a click, its request, a read it triggers and the picture drawn: ms from the click, sent in one batch', () => {
    const w = world();
    w.stats.start('main', 'well.open', 'clicked');
    w.advance(5);
    const step = w.stats.request('step', 'well.open');
    w.advance(200);
    step({ ok: true, bytes: 1800, serverTiming: 'core;dur=190.1, nucleo;dur=170.9' });
    w.advance(10);
    const read = w.stats.request('read', 'well.image');
    w.advance(40);
    read({ ok: true, bytes: 900, serverTiming: 'core;dur=30, nucleo;dur=20, screen;dur=5' });
    const picture = w.stats.image();
    w.advance(500);
    picture({ ok: true, bytes: 204800, cached: false, serverTiming: [{ name: 'core', duration: 410 }, { name: 'nucleo', duration: 380 }] });
    expect(w.stats.pending()).toBe(0);                  // still open: waiting to see whether anything else follows
    w.advance(1500);                                    // quiet: the action ends
    expect(w.stats.pending()).toBe(1);
    w.advance(10000);                                   // and is sent with the next batch
    expect(w.sent).toHaveLength(1);
    const [entry] = w.sent[0].entries;
    expect(entry).toMatchObject({ module: 'crystaleye', app: 'crystaleye', screen: 'main', action: 'well.open', event: 'clicked' });
    expect(entry.steps).toEqual([
      { kind: 'step', name: 'well.open', sentMs: 5, replyMs: 205, ok: true, bytes: 1800, coreMs: 190.1, nucleoMs: 170.9 },
      { kind: 'read', name: 'well.image', sentMs: 215, replyMs: 255, ok: true, bytes: 900, coreMs: 30, nucleoMs: 20, screenMs: 5 }
    ]);
    expect(entry.images).toEqual([{ ok: true, drawnMs: 755, bytes: 204800, cached: false, coreMs: 410, nucleoMs: 380 }]);
    expect(entry.totalMs).toBe(755 + 1500);
  });

  test('an action that made no request and loaded no picture is not recorded', () => {
    const w = world();
    w.stats.start('main', 'toggle', 'toggled');
    w.advance(5000);
    w.stats.finish();
    expect(w.sent).toEqual([]);
  });

  test('requests and pictures with no action open (the screen\'s own first reads) are not counted', () => {
    const w = world();
    expect(w.stats.request('read', 'plates.list')).toBeNull();
    expect(w.stats.image()).toBeNull();
  });

  test('the next action closes the previous one; what was still on its way is marked not ok', () => {
    const w = world();
    w.stats.start('main', 'a', 'clicked');
    w.stats.request('step', 'a');            // never answers
    w.advance(100);
    w.stats.start('main', 'b', 'clicked');
    const b = w.stats.request('step', 'b');
    w.advance(20);
    b({ ok: true });
    w.stats.finish();
    const entries = w.sent[0].entries;
    expect(entries.map((e) => e.action)).toEqual(['a', 'b']);
    expect(entries[0].steps[0]).toMatchObject({ name: 'a', ok: false });
    expect(entries[0].steps[0].replyMs).toBeUndefined();
    expect(entries[1].steps[0]).toMatchObject({ name: 'b', replyMs: 20, ok: true });
  });

  test('an action with something stuck ends at the time limit and is still recorded', () => {
    const w = world();
    w.stats.start('main', 'slow', 'clicked');
    w.stats.request('step', 'slow');
    w.advance(30000);
    expect(w.stats.pending()).toBe(1);
  });

  test('closing the screen or hiding the page sends what is held at once, as keepalive when asked', () => {
    const w = world();
    w.stats.start('main', 'a', 'clicked');
    w.stats.request('step', 'a')({ ok: true });
    w.stats.finish({ keepalive: true });
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0].options).toEqual({ keepalive: true });
    w.stats.finish();
    expect(w.sent).toHaveLength(1);                       // nothing more to send
  });

  test('a failing send never reaches the screen', () => {
    let t = 0;
    const stats = createScreenStats({ module: 'm', app: 'a', send: () => { throw new Error('offline'); }, now: () => t });
    stats.start('main', 'a', 'clicked');
    stats.request('step', 'a')({ ok: true });
    expect(() => stats.finish()).not.toThrow();
    t += 1;
    const rejecting = createScreenStats({ module: 'm', app: 'a', send: () => Promise.reject(new Error('offline')), now: () => t });
    rejecting.start('main', 'a', 'clicked');
    rejecting.request('step', 'a')({ ok: true });
    expect(() => rejecting.finish()).not.toThrow();
  });

  test('nothing but names and numbers is in what is sent: no address, token or arguments', () => {
    const w = world();
    w.stats.start('main', 'well.open', 'clicked');
    w.stats.request('step', 'well.open')({ ok: true, bytes: 5, serverTiming: 'core;dur=1', url: 'http://x?token=SECRET', args: { path: '/a' } });
    w.stats.finish();
    expect(JSON.stringify(w.sent)).not.toMatch(/SECRET|http|\/a/);
  });
});

describe('through a screen session', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  test('a click that asks the program is timed, with the size and Server-Timing the client reports; reads it causes belong to it', async () => {
    const w = world();
    const client = {
      getScreen: async () => ({ ok: true, description: { screen: 'main', format: 1 }, bindings: { reads: { wells: { quick: 'plate.wells', args: {} } } }, hash: 'h' }),
      quick: jest.fn(async (m, a, req) => {
        if (req.onMeta) req.onMeta({ bytes: 321, serverTiming: 'core;dur=50, nucleo;dur=40' });
        return { ok: true, result: {} };
      })
    };
    const session = new ScreenSession({ module: 'crystaleye', app: 'crystaleye', top: 'main', client, stats: w.stats });
    await session.loadScreen('main');
    await flush();
    expect(w.stats.pending()).toBe(0);                    // the first reads of a screen are not a person's action
    await session.runSteps('main', [{ quick: 'well.open', args: {} }], { event: 'clicked' });
    await session.runRead('main', 'wells', { quick: 'plate.wells' }, {}, undefined);
    w.advance(2000);
    session.dispose();
    const [entry] = w.sent[0].entries;
    expect(entry).toMatchObject({ screen: 'main', action: 'well.open', event: 'clicked' });
    expect(entry.steps.map((s) => [s.kind, s.name, s.bytes, s.coreMs, s.nucleoMs])).toEqual([['step', 'well.open', 321, 50, 40], ['read', 'plate.wells', 321, 50, 40]]);
  });

  test('a session without stats behaves as before', async () => {
    const client = { getScreen: async () => ({ ok: true, description: { screen: 'main', format: 1 }, bindings: {}, hash: 'h' }), quick: jest.fn(async () => ({ ok: true, result: 1 })) };
    const session = new ScreenSession({ module: 'm', app: 'a', top: 'main', client });
    await session.loadScreen('main');
    await session.runSteps('main', [{ quick: 'x', args: {} }], { event: 'clicked' });
    expect(client.quick).toHaveBeenCalledTimes(1);
    expect(client.quick.mock.calls[0][2].onMeta).toBeUndefined();
  });
});
