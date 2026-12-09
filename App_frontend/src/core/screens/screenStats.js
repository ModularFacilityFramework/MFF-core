// Timings of what a person does on a program's screen, for the server's stats log (services/screenStatsService.js).
//
// An "action" starts when a person triggers steps on a screen (a click, a key, a changed value). From then on, every
// request the screen makes and every picture it starts to load belongs to that action, until it has all finished and
// has been quiet for `settleMs`, or `maxOpenMs` has passed, or the person starts another action. An action that made no
// request and loaded no picture is not recorded. All times are ms from the click:
//   steps:  { kind: 'step' | 'read', name, sentMs (the request was sent), replyMs (its answer arrived), ok, bytes,
//             coreMs, nucleoMs, screenMs (from the answer's Server-Timing) }
//   images: { drawnMs (the picture was drawn: img onload), ok, bytes, cached, coreMs, nucleoMs }
// Nothing else is kept: no addresses, tokens, paths, arguments or answers. Finished actions are sent in one small
// batch every `flushMs`, when the page is hidden, or when the screen closes; a batch that cannot be sent is dropped.
const MAX_QUEUE = 200;

/** "core;dur=12.3, nucleo;dur=9" (the Server-Timing header, or its entries) -> { coreMs, nucleoMs, screenMs }. */
export function readServerTiming(value) {
  const out = {};
  const list = Array.isArray(value) ? value.map((e) => `${e.name};dur=${e.duration}`) : String(value || '').split(',');
  list.forEach((part) => {
    const m = /^\s*(core|nucleo|screen)\s*;\s*dur=([0-9.]+)/i.exec(part);
    if (m) out[`${m[1].toLowerCase()}Ms`] = Number(m[2]);
  });
  return out;
}

export function createScreenStats({
  module, app, send, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout,
  settleMs = 1500, maxOpenMs = 30000, flushMs = 10000
}) {
  const queue = [];
  let current = null;
  let flushTimer = null;

  const round = (n) => Math.round(n * 10) / 10;

  function close(action, reason) {
    if (!action || action.closed) return;
    action.closed = true;
    if (action.settle) clearTimer(action.settle);
    if (action.limit) clearTimer(action.limit);
    if (current === action) current = null;
    // what is still on its way is not counted as done
    action.pending.forEach((row) => { row.ok = false; row.unfinished = true; });
    if (!action.steps.length && !action.images.length) return;
    queue.push({
      module, app, screen: action.screen, action: action.name, event: action.event, closedBy: reason,
      totalMs: round(now() - action.t0),
      steps: action.steps.map(({ unfinished, ...row }) => row),
      images: action.images.map(({ unfinished, ...row }) => row)
    });
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
    schedule();
  }

  function quiet(action) {
    if (action.closed) return;
    if (action.settle) clearTimer(action.settle);
    if (action.pending.size === 0) action.settle = setTimer(() => close(action, 'settled'), settleMs);
  }

  function schedule() {
    if (flushTimer || !queue.length) return;
    flushTimer = setTimer(() => { flushTimer = null; flush(); }, flushMs);
  }

  function flush(options = {}) {
    if (flushTimer) { clearTimer(flushTimer); flushTimer = null; }
    if (!queue.length) return;
    const entries = queue.splice(0, queue.length);
    try {
      const done = send(entries, options);
      if (done && typeof done.catch === 'function') done.catch(() => {});
    } catch (_) { /* measuring must never break the screen */ }
  }

  /** A person did something on `screen`. name: the first quick request its steps make (or the event); event: "clicked"... */
  function start(screen, name, event) {
    if (current) close(current, 'next action');
    const action = { screen, name: name || event || 'action', event: event || '', t0: now(), steps: [], images: [], pending: new Set(), settle: null, limit: null, closed: false };
    action.limit = setTimer(() => close(action, 'time limit'), maxOpenMs);
    current = action;
    return action;
  }

  /** A request is about to be sent. Returns finish({ ok, bytes, serverTiming }). null when no action is open. */
  function request(kind, name) {
    const action = current;
    if (!action || action.closed) return null;
    const row = { kind, name: String(name || ''), sentMs: round(now() - action.t0), ok: true };
    action.steps.push(row);
    action.pending.add(row);
    if (action.settle) { clearTimer(action.settle); action.settle = null; }
    return ({ ok = true, bytes, serverTiming } = {}) => {
      if (!action.pending.has(row)) return;
      action.pending.delete(row);
      row.replyMs = round(now() - action.t0);
      row.ok = ok !== false;
      if (Number.isFinite(bytes)) row.bytes = bytes;
      Object.assign(row, readServerTiming(serverTiming));
      quiet(action);
    };
  }

  /** A picture starts to load. Returns finish({ ok, bytes, cached, serverTiming }). null when no action is open. */
  function image() {
    const action = current;
    if (!action || action.closed) return null;
    const row = { ok: true };
    action.images.push(row);
    action.pending.add(row);
    if (action.settle) { clearTimer(action.settle); action.settle = null; }
    return ({ ok = true, bytes, cached, serverTiming } = {}) => {
      if (!action.pending.has(row)) return;
      action.pending.delete(row);
      row.drawnMs = round(now() - action.t0);
      row.ok = ok !== false;
      if (Number.isFinite(bytes)) row.bytes = bytes;
      if (typeof cached === 'boolean') row.cached = cached;
      Object.assign(row, readServerTiming(serverTiming));
      quiet(action);
    };
  }

  /** The screen is closing or hidden: what is open is closed, and everything is sent. */
  function finish(options) {
    if (current) close(current, 'closed');
    flush(options);
  }

  return { start, request, image, flush, finish, pending: () => queue.length };
}

export default createScreenStats;
