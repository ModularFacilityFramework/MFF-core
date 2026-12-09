// The state and the behaviour of one open screen (a top-level screen and everything it includes): page variables,
// reads, widget values, and the steps a binding runs. Plain JavaScript with no React, so it is tested alone.
//
//  - vars are shared by a top-level screen and every screen it includes; widget values and reads belong to one screen;
//  - a read runs again when the variables it uses change, when an event names it, or on {"refresh": ...}; an answer
//    that arrives after a newer request of the same read was made is dropped;
//  - steps that write run one at a time, in click order (a queue per open screen);
//  - what to keep per user (vars with "persist", inputs) goes to `store` as one object, { v: {vars}, w: {screen.widget} };
//  - the browser is never trusted: every step is a request core checks against the served bindings.
import { evalCondition, evalExpr, evalValue } from './expressions';

const IDLE = Object.freeze({ status: 'idle', value: undefined, error: null });
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameJson = (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return false; } };

const readsOf = (bindings) => (bindings && isObject(bindings.reads) ? bindings.reads : {});

// The arguments of a request. A name the binding gives is always sent: one that does not resolve is null, because core
// refuses a request whose argument names are not the binding's.
function argsOf(args, scope) {
  const out = evalValue(args || {}, scope);
  Object.keys(out).forEach((k) => { if (out[k] === undefined) out[k] = null; });
  return out;
}

// The variables a request's arguments take as a whole, at any depth.
function varsIn(value, out = []) {
  if (typeof value === 'string') {
    const m = /^(?:\$|vars\.)([A-Za-z0-9_]+)$/.exec(value.trim());
    if (m) out.push(m[1]);
  } else if (value && typeof value === 'object') Object.values(value).forEach((v) => varsIn(v, out));
  return out;
}

// What a read or a step gives: the "result" of the program's answer {ok, message, errors, result, events}.
export function valueOfAnswer(answer) {
  return isObject(answer) ? answer.result : undefined;
}

export class ScreenSession {
  /**
   * @param {object} o
   * @param {string} o.module the module that shows the screens
   * @param {string} o.app the program
   * @param {string} o.top the top-level screen's name (the key of its saved state)
   * @param {object} o.client { getScreen, quick } (screensClient)
   * @param {object} [o.store] { get(): object|undefined, set(object) }: what is kept per user
   * @param {function} [o.confirm] (text) => Promise<boolean>
   * @param {function} [o.onClientAction] (action, step, ctx) => Promise|any for the actions only the host can do (openScreen...)
   */
  constructor({ module, app, top, client, store = null, confirm = null, onClientAction = null, pollMs = 0, stats = null }) {
    this.module = module;
    this.app = app;
    this.stats = stats;                  // screenStats.js: timings of what a person does (optional)
    this.top = top;
    this.client = client;
    this.store = store;
    this.confirmFn = confirm;
    this.onClientAction = onClientAction;
    this.listeners = new Set();
    this.screens = new Map();            // screen name -> { status, description, bindings, notice, message }
    this.persistedVars = new Set();
    this.dirty = new Set();              // edit_var drafts with edits not yet saved
    this.players = new Map();            // "running" var -> the timer of a play
    this.persistable = new Set();
    this.keys = new Set();
    this.queue = Promise.resolve();
    this.sequence = new Map();           // "screen/read" -> latest request number
    this.lastSignature = new Map();      // "screen/read" -> what the read was last asked with
    this.timers = new Map();
    this.pollMs = pollMs;
    this.disposed = false;
    this.syncPending = false;
    this.saved = (store && store.get()) || {};
    this.snapshot = {
      vars: {}, widgets: {}, reads: {}, errors: {}, message: null, state: {}, lease: {}, version: 0, busy: 0
    };
  }

  // ── store ─────────────────────────────────────────────────────────────
  subscribe = (fn) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getSnapshot = () => this.snapshot;

  update(patch) {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch, version: this.snapshot.version + 1 };
    this.listeners.forEach((fn) => { try { fn(); } catch (_) { /* one listener must not break the others */ } });
  }

  dispose() {
    this.disposed = true;
    if (this.stats) this.stats.finish();
    this.timers.forEach((t) => clearInterval(t));
    this.timers.clear();
    this.players.forEach((t) => clearInterval(t));
    this.players.clear();
  }

  /** After dispose(): a page that is drawn again (React may run an effect twice) goes on with the same session. */
  start() { this.disposed = false; }

  // ── what is kept per user ────────────────────────────────────────────
  persist() {
    if (!this.store) return;
    const v = {};
    this.persistedVars.forEach((name) => { if (this.snapshot.vars[name] !== undefined) v[name] = this.snapshot.vars[name]; });
    const w = { ...(this.saved.w || {}) };
    Object.keys(this.snapshot.widgets).forEach((screen) => {
      Object.keys(this.snapshot.widgets[screen]).forEach((name) => {
        const key = `${screen}.${name}`;
        if (this.persistable.has(key)) w[key] = this.snapshot.widgets[screen][name];
      });
    });
    const d = [...this.dirty].filter((name) => this.persistedVars.has(name));
    const next = d.length ? { v, w, d } : { v, w };
    if (sameJson(next, this.saved)) return;
    this.saved = next;
    try { this.store.set(next); } catch (_) { /* a failed save is silent; the page keeps working */ }
  }

  markPersistable(screen, name) { this.persistable.add(`${screen}.${name}`); }

  savedWidget(screen, name) { return (this.saved.w || {})[`${screen}.${name}`]; }

  /** A picture or PDF of a file root the screen names, as a URL for <img> / <object>. */
  fileUrl(screen, image, options = {}) {
    // a picture whose path has not arrived yet (its read is still on the way) has no address
    if (!image || typeof image !== 'object' || !image.root || !image.path || !this.client.fileUrl) return '';
    return this.client.fileUrl(this.module, this.app, { screen, top: this.topOf(screen), root: image.root, path: image.path, max: options.max });
  }

  /** The window that includes a screen, or undefined when the screen is a window itself. */
  topOf(screen) {
    const top = (this.screens.get(screen) || {}).window;
    return top && top !== screen ? top : undefined;
  }

  /** One quick request of a screen, made in the name of its window. */
  quick(screen, { name, args, project }, kind = 'step') {
    const finish = this.stats ? this.stats.request(kind, name) : null;
    if (!finish) return this.client.quick(this.module, this.app, { screen, top: this.topOf(screen), name, args, project });
    let meta = {};
    return this.client.quick(this.module, this.app, { screen, top: this.topOf(screen), name, args, project, onMeta: (m) => { meta = m || {}; } })
      .then((answer) => { finish({ ok: !!answer && answer.ok !== false, ...meta }); return answer; },
        (err) => { finish({ ok: false }); throw err; });
  }

  // ── keyboard ─────────────────────────────────────────────────────────
  /** A key ("0", "Escape", "F5", "Ctrl+O") that runs something while the screen is open. Returns the way to forget it. */
  registerKey(spec, enabled, run) {
    const parts = String(spec).split('+').map((p) => p.trim());
    const key = parts.pop();
    const entry = {
      key: key.length === 1 ? key.toLowerCase() : key,
      ctrl: parts.some((p) => /^ctrl$/i.test(p)), shift: parts.some((p) => /^shift$/i.test(p)), alt: parts.some((p) => /^alt$/i.test(p)),
      enabled, run
    };
    this.keys.add(entry);
    return () => { this.keys.delete(entry); };
  }

  /** A keydown: true when a binding took it. Plain keys are ignored while a text field has focus. */
  handleKey(event) {
    const target = event.target;
    const typing = !!target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
    const key = event.key && event.key.length === 1 ? event.key.toLowerCase() : event.key;
    const ctrl = !!(event.ctrlKey || event.metaKey);
    for (const entry of this.keys) {
      if (entry.key !== key || entry.ctrl !== ctrl || entry.alt !== !!event.altKey) continue;
      if (!/^F\d+$/.test(entry.key) && entry.key.length === 1 && entry.shift !== !!event.shiftKey && entry.shift) continue;
      if (typing && !entry.ctrl && entry.key !== 'Escape') continue;
      if (!entry.enabled()) continue;
      entry.run();
      return true;
    }
    return false;
  }

  // ── screens ──────────────────────────────────────────────────────────
  /** Loads a screen (once). Included and opened screens come through here too. */
  async loadScreen(name, within = name) {
    const have = this.screens.get(name);
    if (have && (have.status === 'ready' || have.status === 'loading')) return have;
    const shownIn = within || name;           // the window: the including screen's own window for an included one
    this.screens.set(name, { status: 'loading', window: shownIn });
    this.update({});
    const answer = await this.client.getScreen(this.module, this.app, name, shownIn !== name ? shownIn : undefined);
    if (this.disposed) return null;
    if (!answer || answer.ok === false || !answer.description) {
      const entry = { window: shownIn, status: 'error', message: (answer && answer.message) || 'The screen could not be loaded', httpStatus: answer && answer.status };
      this.screens.set(name, entry);
      this.update({});
      return entry;
    }
    const bindings = answer.bindings || {};
    const entry = {
      window: shownIn,
      status: answer.notice ? 'unsupported' : 'ready', description: answer.description, bindings, notice: answer.notice || null,
      formats: answer.formats || null, hash: answer.hash || null, program: answer.program || (answer.description && answer.description.program) || null
    };
    this.screens.set(name, entry);
    if (entry.status === 'ready') this.register(name, bindings);
    this.update({});
    return entry;
  }

  /** The variables a screen declares start from their default, or from what this user kept. */
  register(name, bindings) {
    const vars = { ...this.snapshot.vars };
    const declared = isObject(bindings.vars) ? bindings.vars : {};
    Object.keys(declared).forEach((v) => {
      const spec = isObject(declared[v]) ? declared[v] : { default: declared[v] };
      if (spec.persist) this.persistedVars.add(v);
      if (vars[v] === undefined) {
        const kept = spec.persist && this.saved.v ? this.saved.v[v] : undefined;
        vars[v] = kept !== undefined ? kept : (spec.default === undefined ? null : spec.default);
        if (kept !== undefined && kept !== null && Array.isArray(this.saved.d) && this.saved.d.includes(v)) this.dirty.add(v);
      }
    });
    const widgets = { ...this.snapshot.widgets, [name]: { ...(this.snapshot.widgets[name] || {}) } };
    const reads = { ...this.snapshot.reads, [name]: {} };
    Object.keys(readsOf(bindings)).forEach((r) => { reads[name][r] = IDLE; });
    this.update({ vars, widgets, reads });
    this.scheduleSync();
    this.startPolling(name, bindings);
  }

  startPolling(screen, bindings) {
    const reads = readsOf(bindings);
    Object.keys(reads).forEach((r) => {
      const poll = reads[r].refresh && Number(reads[r].refresh.poll_s);
      if (!poll || poll <= 0) return;
      const key = `${screen}/${r}`;
      if (this.timers.has(key)) return;
      this.timers.set(key, setInterval(() => {
        if (typeof document !== 'undefined' && document.hidden) return;
        this.refresh(screen, r);
      }, Math.max(2, poll) * 1000));
    });
  }

  // ── scope ────────────────────────────────────────────────────────────
  readValues(screen) {
    const out = {};
    const reads = this.snapshot.reads[screen] || {};
    Object.keys(reads).forEach((r) => { out[r] = reads[r].value; });
    return out;
  }

  scopeFor(screen, extra = {}) {
    return {
      vars: this.snapshot.vars,
      reads: this.readValues(screen),
      state: this.snapshot.state,
      lease: this.snapshot.lease,
      program: (this.screens.get(screen) || {}).program || {},        // program.name, program.version
      widgets: this.snapshot.widgets[screen] || {},
      names: extra.names || {},
      it: extra.it
    };
  }

  // ── variables and widget values ──────────────────────────────────────
  setVar(name, value) {
    if (value === null && this.dirty.delete(name) && sameJson(this.snapshot.vars[name], null)) this.persist();
    if (sameJson(this.snapshot.vars[name], value)) return;
    this.update({ vars: { ...this.snapshot.vars, [name]: value } });
    if (this.persistedVars.has(name)) this.persist();
    this.scheduleSync();
  }

  /** An edit the user made to a draft ("edit_var"): kept until it is saved or thrown away. */
  editVar(name, value) { this.dirty.add(name); this.setVar(name, value); }
  isDirty(name) { return this.dirty.has(name); }

  /** A true / false var flips; with a value, that value is put into a list var or taken out of it (`on` forces which). */
  toggleVar(name, value, on) {
    const current = this.snapshot.vars[name];
    if (value === undefined) { this.setVar(name, on === undefined ? !current : on); return; }
    const list = Array.isArray(current) ? current : [];
    const has = list.some((v) => String(v) === String(value));
    const want = on === undefined ? !has : on;
    if (want !== has) this.setVar(name, want ? [...list, value] : list.filter((v) => String(v) !== String(value)));
    else if (!Array.isArray(current)) this.setVar(name, list);
  }

  setWidget(screen, name, value, { persist = false } = {}) {
    const cur = this.snapshot.widgets[screen] || {};
    if (sameJson(cur[name], value)) return;
    const errors = this.snapshot.errors[screen] && this.snapshot.errors[screen][name]
      ? { ...this.snapshot.errors, [screen]: { ...this.snapshot.errors[screen], [name]: undefined } } : this.snapshot.errors;
    this.update({ widgets: { ...this.snapshot.widgets, [screen]: { ...cur, [name]: value } }, errors });
    if (persist) { this.persistable.add(`${screen}.${name}`); this.persist(); }
    this.scheduleSync();
  }

  setState(state) { this.update({ state: state || {} }); this.scheduleSync(); }
  setLease(lease) { this.update({ lease: lease || {} }); }
  setMessage(text, kind = 'error', from = null) { this.update({ message: text ? { text: String(text), kind, from, at: Date.now() } : null }); }

  // ── reads ────────────────────────────────────────────────────────────
  scheduleSync() {
    if (this.syncPending || this.disposed) return;
    this.syncPending = true;
    Promise.resolve().then(() => { this.syncPending = false; this.syncReads(); });
  }

  syncReads() {
    this.screens.forEach((entry, screen) => {
      if (entry.status !== 'ready') return;
      const reads = readsOf(entry.bindings);
      Object.keys(reads).forEach((name) => {
        const spec = reads[name];
        const key = `${screen}/${name}`;
        const scope = this.scopeFor(screen);
        delete scope.reads[name];                 // a read never asks again because of its own answer
        if (!evalCondition(spec.when, scope)) {
          if (this.lastSignature.get(key) !== null && this.lastSignature.get(key) !== undefined) {
            this.lastSignature.set(key, null);
            this.sequence.set(key, (this.sequence.get(key) || 0) + 1);
            this.setRead(screen, name, IDLE);
            this.scheduleSync();                  // reads that use this one's answer
          }
          return;
        }
        const args = argsOf(spec.args, scope);
        const project = spec.project !== undefined ? evalValue(spec.project, scope) : undefined;
        const signature = JSON.stringify([args, project]);
        if (this.lastSignature.get(key) === signature) return;
        this.lastSignature.set(key, signature);
        this.runRead(screen, name, spec, args, project);
      });
    });
  }

  setRead(screen, name, value) {
    const reads = { ...this.snapshot.reads, [screen]: { ...(this.snapshot.reads[screen] || {}), [name]: value } };
    this.update({ reads });
  }

  async runRead(screen, name, spec, args, project) {
    const key = `${screen}/${name}`;
    const mine = (this.sequence.get(key) || 0) + 1;
    this.sequence.set(key, mine);
    const previous = (this.snapshot.reads[screen] || {})[name] || IDLE;
    this.setRead(screen, name, { status: 'loading', value: previous.value, error: null });
    const answer = await this.quick(screen, { name: spec.quick, args, project: project || undefined }, 'read');
    if (this.disposed || this.sequence.get(key) !== mine) return;   // a newer request was made: this answer is old
    if (!answer || answer.ok === false) {
      const error = (answer && answer.message) || 'The request failed';
      this.setRead(screen, name, { status: 'error', value: undefined, error });
      this.setMessage(error, 'error', key);                 // a read that failed is said, not shown as "no data"
      this.scheduleSync();
      return;
    }
    if (this.snapshot.message && this.snapshot.message.from === key) this.setMessage(null);
    this.setRead(screen, name, { status: 'ready', value: valueOfAnswer(answer), error: null });
    if (Array.isArray(answer.events)) this.handleEvents(answer.events);
    this.scheduleSync();                                    // a read may use another read's answer
  }

  /** Ask a read again now ("*" is every read of the screen). */
  refresh(screen, name) {
    const entry = this.screens.get(screen);
    if (!entry || entry.status !== 'ready') return;
    const reads = readsOf(entry.bindings);
    const names = name === '*' ? Object.keys(reads) : [name];
    names.forEach((n) => { if (reads[n]) this.lastSignature.delete(`${screen}/${n}`); });
    this.scheduleSync();
  }

  /** The program says something changed: the reads that name the event are asked again. */
  handleEvents(events) {
    const names = new Set((events || []).map((e) => (typeof e === 'string' ? e : (e && e.type) || '')).filter(Boolean));
    if (!names.size) return;
    this.screens.forEach((entry, screen) => {
      if (entry.status !== 'ready') return;
      const reads = readsOf(entry.bindings);
      Object.keys(reads).forEach((r) => {
        const listed = reads[r].refresh && Array.isArray(reads[r].refresh.events) ? reads[r].refresh.events : [];
        if (listed.some((n) => names.has(n))) this.lastSignature.delete(`${screen}/${r}`);
      });
    });
    this.scheduleSync();
  }

  /** The event stream was reset or lost: everything is read again. */
  refreshAll() {
    this.screens.forEach((entry, screen) => { if (entry.status === 'ready') this.refresh(screen, '*'); });
  }

  // ── steps ────────────────────────────────────────────────────────────
  /**
   * Runs a list of steps for a widget or action of one screen. Resolves to { ok }. A list with a step that writes goes
   * through the queue, so lists run one at a time in click order.
   */
  runSteps(screen, steps, extra = {}) {
    const list = Array.isArray(steps) ? steps : [];
    // a person's action starts here: the stats log times what it asks for and what is drawn after it
    if (this.stats) {
      const first = list.find((s) => s && typeof s.quick === 'string');
      this.stats.start(screen, first ? first.quick : (extra.event || ''), extra.event || '');
    }
    const writes = list.some((s) => s && ((s.quick !== undefined && s.writes === true) || s.submit !== undefined || s.command !== undefined));
    if (!writes) return this.executeSteps(screen, list, extra);
    const run = this.queue.then(() => this.executeSteps(screen, list, extra));
    this.queue = run.catch(() => {});
    return run;
  }

  async executeSteps(screen, list, extra) {
    this.update({ busy: this.snapshot.busy + 1 });
    let last = null;
    try {
      for (const step of list) {
        if (this.disposed) return { ok: false };
        const outcome = await this.runStep(screen, step, extra, last);
        if (outcome && outcome.stop) return { ok: false };
        if (outcome && outcome.answer) last = outcome.answer;
      }
      return { ok: true, last };
    } finally {
      this.update({ busy: Math.max(0, this.snapshot.busy - 1) });
    }
  }

  async runStep(screen, step, extra, last) {
    if (!isObject(step)) return null;
    const scope = this.scopeFor(screen, extra);
    if (step.quick !== undefined) return this.stepQuick(screen, step, scope);
    if (step.set !== undefined) return this.stepSet(step, scope, last);
    if (step.client === 'play') return this.stepPlay(screen, step, extra);
    if (step.client === 'stop') { this.stopPlay(step.running); return null; }
    if (step.step !== undefined) return this.stepMove(step, scope);
    if (step.toggle !== undefined) {
      this.toggleVar(step.toggle, step.value === undefined ? undefined : evalValue(step.value, scope));
      return null;
    }
    if (step.refresh !== undefined) { this.refresh(screen, step.refresh); return null; }
    if (step.confirm !== undefined) {
      const text = evalValue(step.confirm, scope);
      const ok = this.confirmFn ? await this.confirmFn(String(text)) : true;
      return ok ? null : { stop: true };
    }
    if (step.client !== undefined) return this.stepClient(screen, step, scope, extra);
    if (step.submit !== undefined || step.command !== undefined) {
      this.setMessage('This step (a job or an instrument command) is not available in this version of MFF.', 'error');
      return { stop: true };
    }
    return null;
  }

  async stepQuick(screen, step, scope) {
    const args = argsOf(step.args, scope);
    // the drafts this write sends: clean once it is accepted, unless they were edited again meanwhile
    const sent = step.writes === true ? varsIn(step.args).filter((name) => this.dirty.has(name)).map((name) => [name, this.snapshot.vars[name]]) : [];
    const project = step.project !== undefined ? evalValue(step.project, scope) : undefined;
    const answer = await this.quick(screen, { name: step.quick, args, project: project || undefined });
    if (this.disposed) return { stop: true };
    if (!answer || answer.ok === false) {
      const errors = isObject(answer && answer.errors) ? answer.errors : {};
      this.update({ errors: { ...this.snapshot.errors, [screen]: errors } });
      this.setMessage((answer && answer.message) || 'The request failed', 'error');
      if (answer && Array.isArray(answer.events)) this.handleEvents(answer.events);
      return { stop: true, answer };
    }
    sent.forEach(([name, value]) => { if (this.snapshot.vars[name] === value) this.dirty.delete(name); });
    if (sent.length) this.persist();
    if (this.snapshot.message && this.snapshot.message.kind === 'error') this.setMessage(null);
    if (this.snapshot.errors[screen] && Object.keys(this.snapshot.errors[screen]).length) this.update({ errors: { ...this.snapshot.errors, [screen]: {} } });
    if (answer.message) this.setMessage(answer.message, 'info');
    if (Array.isArray(answer.events)) this.handleEvents(answer.events);
    return { answer };
  }

  stepSet(step, scope, last) {
    let value;
    if (step.from !== undefined) {
      const text = String(step.from);
      value = text.startsWith('result') ? evalExpr(`vars.${'__r'}${text.slice('result'.length)}`, { vars: { __r: last ? valueOfAnswer(last) : undefined } }) : evalValue(step.from, scope);
    } else value = evalValue(step.value, scope);
    this.setVar(step.set, value === undefined ? null : value);
    return null;
  }

  stepMove(step, scope) {
    const list = evalValue(step.in, scope);
    if (!Array.isArray(list) || !list.length) return null;
    const key = step.key;
    const field = (item) => (key && isObject(item) ? item[key] : item);
    const current = this.snapshot.vars[step.step];
    const at = list.findIndex((item) => String(field(item)) === String(current));
    const by = Number(step.by) || 1;
    let next = at < 0 ? (by > 0 ? 0 : list.length - 1) : at + by;
    if (next < 0) next = step.wrap ? list.length - 1 : 0;
    if (next >= list.length) next = step.wrap ? 0 : list.length - 1;
    this.setVar(step.step, field(list[next]));
    return null;
  }

  /**
   * {"client": "play", "step": var, "in": list, "key": field, "every_ms": 800, "running": var}: the var moves through
   * the list on a timer while "running" is true; the step does not set it (a button toggles it first, so that a second
   * click stops). At the last item it stops and clears "running" ("wrap": true goes round); started on the last item,
   * it begins again at the first.
   */
  stepPlay(screen, step, extra) {
    const { running } = step;
    if (!running || !step.step) return null;
    this.stopPlay(running, false);
    const list = () => {
      const found = evalValue(step.in, this.scopeFor(screen, extra));
      return Array.isArray(found) ? found : [];
    };
    const field = (item) => (step.key && isObject(item) ? item[step.key] : item);
    const at = (items) => items.findIndex((item) => String(field(item)) === String(this.snapshot.vars[step.step]));
    if (!this.snapshot.vars[running]) return null;
    const first = list();
    if (!first.length) { this.setVar(running, false); return null; }
    if (!step.wrap && at(first) === first.length - 1) this.setVar(step.step, field(first[0]));
    const timer = setInterval(() => {
      if (!this.snapshot.vars[running]) { this.stopPlay(running, false); return; }
      const items = list();
      const next = at(items) + 1;
      if (!items.length || (next >= items.length && !step.wrap)) { this.stopPlay(running); return; }
      this.setVar(step.step, field(items[next % items.length]));
    }, Math.max(100, Number(step.every_ms) || 800));
    this.players.set(running, timer);
    return null;
  }

  /** Stops the play that "running" names, or every play. */
  stopPlay(running, tell = true) {
    const names = running ? [running] : [...this.players.keys()];
    names.forEach((name) => {
      if (this.players.has(name)) clearInterval(this.players.get(name));
      this.players.delete(name);
      if (tell) this.setVar(name, false);
    });
  }

  async stepClient(screen, step, scope, extra) {
    if (!this.onClientAction) return null;
    const result = await this.onClientAction(step.client, evalValue(step, scope), { screen, scope, extra, session: this });
    return result === false ? { stop: true } : null;
  }

  /** Helper for a widget: the expression, evaluated for this screen. */
  evaluate(screen, text, extra) { return evalExpr(text, this.scopeFor(screen, extra)); }
}

export default ScreenSession;
