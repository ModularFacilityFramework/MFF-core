// Draws a screen description: layouts, containers, includes, repeats, and the window's menu strip and status bar.
// The same organisation as the Qt window (every widget in the same place, in the same order), but in MFF's theme and
// density, adapted to the browser's width: nothing here uses Qt's pixel sizes except a custom widget's minimum.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { evalCondition, evalValue } from './expressions';
import { ScreenContext, plainText, readBinding, useInputValue, useKeyBinding, useSnapshot } from './hooks';
import { getWidget } from './registry';
import { LEAF_CLASSES, Unknown, FieldError, displayValue, formatValue } from './widgets';
import styles from './screens.module.css';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cls = (...names) => names.filter(Boolean).join(' ');
const EXPANDING = ['Expanding', 'MinimumExpanding'];
// A form only writes a size policy that differs from the widget's own; these Qt widgets expand by themselves.
const EXPANDS = /^Q(Table(Widget|View)|Tree(Widget|View)|List(Widget|View)|TextEdit|PlainTextEdit|TextBrowser|ScrollArea|Splitter|TabWidget)$/;
const policyOf = (node) => (node && node.size && node.size.policy) || (node && EXPANDS.test(node.class) ? ['Expanding', 'Expanding'] : []);

// ── finding things in a description ─────────────────────────────────────
// the widgets of a layout, those of the layouts nested in it included
const layoutNodes = (layout, out) => {
  ((layout && layout.items) || []).forEach((i) => { if (i.node) out.push(i.node); else if (i.layout) layoutNodes(i.layout, out); });
  return out;
};

export function childNodes(node) {
  const out = layoutNodes(node.layout, []);
  if (Array.isArray(node.pages)) node.pages.forEach((p) => { if (p.node) out.push(p.node); });
  if (node.split && Array.isArray(node.split.children)) out.push(...node.split.children);
  if (node.child) out.push(node.child);
  return out;
}

export function findNode(node, name) {
  if (!node) return null;
  if (node.name === name) return node;
  for (const child of childNodes(node)) {
    const found = findNode(child, name);
    if (found) return found;
  }
  return null;
}

/** The hidden widgets a binding repeats: they are not drawn where they stand. */
export function templateNames(bindings) {
  const out = new Set();
  const widgets = isObject(bindings && bindings.widgets) ? bindings.widgets : {};
  Object.keys(widgets).forEach((k) => { const r = widgets[k] && widgets[k].repeat; if (r && r.template) out.add(r.template); });
  return out;
}

// ── layout ──────────────────────────────────────────────────────────────
// Qt's margins and spacing (often 9 and 6) are cut to the compact density.
const gap = (spacing) => Math.min(Array.isArray(spacing) ? Number(spacing[0]) || 0 : Number(spacing) || 0, 8);
const pad = (margins) => (Array.isArray(margins) ? margins.map((m) => `${Math.min(Number(m) || 0, 8)}px`).join(' ') : undefined);

// Widgets that scroll their own content, and the containers that give their pages the room there is: these may be
// made lower than what they hold. Anything else keeps its height in a column, as Qt keeps a minimum size.
const SCROLLS = /^(QTableWidget|QTableView|QListWidget|QListView|QTreeWidget|QTreeView|QPlainTextEdit|QTextEdit|QTextBrowser|QScrollArea|QSplitter|QStackedWidget|QTabWidget|QToolBox)$/;
const ITEM_VIEWS = /^Q(Table|List|Tree)(Widget|View)$/;
function mayShrink(node) {
  if (!node) return false;
  if (node.include || SCROLLS.test(node.class) || (!/^Q/.test(node.class || ''))) return true;
  return childNodes(node).some(mayShrink);
}

function itemStyle(kind, node, item, spacer) {
  const size = (node && node.size) || {};
  const policy = (spacer ? [spacer.policy, spacer.policy] : policyOf(node)) || [];
  const stretch = Number(item && item.stretch) || (size.stretch ? Math.max(...size.stretch.map(Number)) : 0);
  const horizontal = kind === 'hbox';
  const along = horizontal ? policy[0] : policy[1];
  const style = { minWidth: 0, minHeight: 0 };
  if (kind === 'hbox' || kind === 'vbox') {
    const grow = stretch > 0 ? stretch : (EXPANDING.includes(along) ? 1 : 0);
    style.flex = `${grow} ${kind === 'vbox' && node && !mayShrink(node) ? 0 : 1} auto`;
    // a table, list or tree gives way in a low window, but not below the few rows its own frame keeps
    if (kind === 'vbox' && node && ITEM_VIEWS.test(node.class)) style.minHeight = 62;
    // across the box a widget fills, unless the form says Fixed
    if (!EXPANDING.includes(horizontal ? policy[1] : policy[0]) && (horizontal ? policy[1] : policy[0]) === 'Fixed') style.alignSelf = 'center';
  }
  if (size.max && size.max[0] > 0 && size.max[0] < 16777215 && size.max[0] < 400) style.maxWidth = size.max[0];
  if (size.max && size.max[1] > 0 && size.max[1] < 16777215 && size.max[1] < 400) style.maxHeight = size.max[1];
  return style;
}

function alignStyle(align) {
  const style = {};
  const text = String(align || '');
  if (/right/i.test(text)) style.justifySelf = 'end';
  else if (/hcenter|center/i.test(text)) style.justifySelf = 'center';
  else if (/left/i.test(text)) style.justifySelf = 'start';
  if (/bottom/i.test(text)) style.alignSelf = 'end';
  else if (/top/i.test(text)) style.alignSelf = 'start';
  else if (/vcenter/i.test(text)) style.alignSelf = 'center';
  return style;
}

function Spacer({ spacer, kind }) {
  const grow = EXPANDING.includes(spacer.policy);
  return <div aria-hidden="true" style={{ flex: grow ? '1 1 0' : '0 0 auto', width: grow ? undefined : (spacer.size && spacer.size[0]) || 0, height: grow ? undefined : (spacer.size && spacer.size[1]) || 0, minWidth: 0, minHeight: 0 }} data-kind={kind} />;
}

// does anything in a nested layout want to grow that way (0 across, 1 down)? Then the layout does, as in Qt.
const wantsRoom = (layout, axis) => ((layout && layout.items) || []).some((i) => {
  if (i.layout) return wantsRoom(i.layout, axis);
  if (i.spacer) return EXPANDING.includes(i.spacer.policy) && (i.spacer.orientation === 'vertical') === (axis === 1);
  return EXPANDING.includes(policyOf(i.node)[axis]);
});

// the style of a layout standing as an item of a box
const nestedStyle = (kind, item) => {
  const grow = Number(item.stretch) || (wantsRoom(item.layout, kind === 'hbox' ? 0 : 1) ? 1 : 0);
  // in a column it keeps its height like a widget does, unless something in it may be made lower
  const shrink = kind === 'vbox' && !layoutNodes(item.layout, []).some(mayShrink) ? 0 : 1;
  return { flex: `${grow} ${shrink} auto`, minWidth: 0, minHeight: 0 };
};

function Layout({ node, layout, style }) {
  const kind = layout.kind;
  const items = layout.items || [];
  if (kind === 'vbox' || kind === 'hbox') {
    return (
      <div className={cls(styles.box, kind === 'hbox' ? styles.hbox : styles.vbox)} style={{ ...style, gap: gap(layout.spacing), padding: pad(layout.margins) }}>
        {items.map((item, index) => {
          if (item.spacer) return <Spacer key={`s${index}`} spacer={item.spacer} kind={kind} />;
          if (item.layout) return <Layout key={`l${index}`} node={node} layout={item.layout} style={nestedStyle(kind, item)} />;
          return item.node ? <Item key={item.node.name + index} node={item.node} style={itemStyle(kind, item.node, item)} /> : null;
        })}
      </div>
    );
  }
  if (kind === 'form') {
    // a form's rows are label | field, in the order the items come; a spanning item takes the whole row
    return (
      <div className={styles.form} style={{ ...style, gap: gap(layout.spacing), padding: pad(layout.margins) }}>
        {items.map((item, index) => {
          const place = { gridColumn: item.role === 'spanning' ? '1 / span 2' : (item.role === 'field' ? 2 : 1), minWidth: 0 };
          if (item.layout) return <Layout key={`l${index}`} node={node} layout={item.layout} style={place} />;
          return item.node ? <Item key={item.node.name + index} node={item.node} style={place} /> : null;
        })}
      </div>
    );
  }
  if (kind === 'grid') {
    const cols = (layout.stretch && layout.stretch.cols) || [];
    const rows = (layout.stretch && layout.stretch.rows) || [];
    const track = (list, count) => Array.from({ length: Math.max(count, list.length, 1) }, (_, i) => (Number(list[i]) > 0 ? `minmax(0, ${Number(list[i])}fr)` : 'auto')).join(' ');
    const maxCol = Math.max(0, ...items.map((i) => (i.col || 0) + (i.col_span || 1)));
    const maxRow = Math.max(0, ...items.map((i) => (i.row || 0) + (i.row_span || 1)));
    return (
      <div className={styles.grid} style={{ ...style, gap: gap(layout.spacing), padding: pad(layout.margins), gridTemplateColumns: track(cols, maxCol), gridTemplateRows: track(rows, maxRow) }}>
        {items.map((item, index) => {
          const place = { gridRow: `${(item.row || 0) + 1} / span ${item.row_span || 1}`, gridColumn: `${(item.col || 0) + 1} / span ${item.col_span || 1}`, minWidth: 0, minHeight: 0, ...alignStyle(item.align) };
          if (item.spacer) return <div key={`s${index}`} style={place} aria-hidden="true" />;
          if (item.layout) return <Layout key={`l${index}`} node={node} layout={item.layout} style={place} />;
          return item.node ? <Item key={item.node.name + index} node={item.node} style={place} /> : null;
        })}
      </div>
    );
  }
  return <div className={styles.box} style={style} data-unknown-layout={kind}>{layoutNodes(layout, []).map((child, i) => <Item key={i} node={child} />)}</div>;
}

// A node in a place: the wrapper that carries the layout style and the object name the tests and the comparison read.
function Item({ node, style }) {
  return <NodeView node={node} style={style} />;
}

// ── containers ──────────────────────────────────────────────────────────
// A page given as its index or as the objectName of its widget; null when there is no such page.
function pageIndex(pages, value) {
  if (value === undefined || value === null || value === '' || typeof value === 'boolean') return null;
  const byName = pages.findIndex((p) => p.node && p.node.name === value);
  if (byName >= 0) return byName;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n < pages.length ? n : null;
}

// Which page shows: the binding's "page", else what the user chose (the "var"), else the .ui's own.
function activePage(pages, binding, scope, chosen, own) {
  const asked = binding.page !== undefined ? pageIndex(pages, evalValue(binding.page, scope)) : null;
  if (asked !== null) return asked;
  const kept = pageIndex(pages, chosen);
  if (kept !== null) return kept;
  return pageIndex(pages, own) || 0;
}

function TabWidget({ ctx, node, binding, scope }) {
  const pages = node.pages || [];
  const own = Number((node.props && node.props.currentIndex) || 0);
  const [chosen, setChosen] = useInputValue(ctx, node, binding, own);
  const changed = useCallbackEvent(ctx, binding, 'changed');
  const active = activePage(pages, binding, scope, chosen, own);
  // a var that holds names keeps getting names; one that holds numbers, numbers
  const keep = (i) => (typeof chosen === 'string' && !/^\d+$/.test(chosen) && pages[i].node ? pages[i].node.name : i);
  return (
    <div className={styles.tabs}>
      <div className={styles.tabBar} role="tablist">
        {pages.map((p, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === active} className={cls('mff-tab', styles.tab, i === active && styles.tabOn)}
            onClick={() => { setChosen(keep(i)); changed({ index: i }); }}>{plainText(p.title)}</button>
        ))}
      </div>
      <div className={styles.tabBody} role="tabpanel">{pages[active] ? <NodeView node={pages[active].node} /> : null}</div>
    </div>
  );
}

function StackedWidget({ ctx, node, binding, scope }) {
  const pages = node.pages || [];
  const own = Number((node.props && node.props.currentIndex) || 0);
  const chosen = binding.shows !== undefined ? displayValue(binding.shows, scope) : (binding.var ? scope.vars[binding.var] : undefined);
  const active = activePage(pages, binding, scope, chosen, own);
  return <div className={styles.stack}>{pages[active] ? <NodeView node={pages[active].node} /> : null}</div>;
}

function ToolBox({ ctx, node, binding }) {
  const pages = node.pages || [];
  const [index, setIndex] = useInputValue(ctx, node, binding, 0);
  const active = Number(index) || 0;
  return (
    <div className={styles.toolbox}>
      {pages.map((p, i) => (
        <div key={i}>
          <button type="button" className={cls(styles.tab, i === active && styles.tabOn)} aria-expanded={i === active} onClick={() => setIndex(i === active ? -1 : i)}>{plainText(p.title)}</button>
          {i === active ? <div className={styles.tabBody}><NodeView node={p.node} /></div> : null}
        </div>
      ))}
    </div>
  );
}

function GroupBox({ ctx, node, binding, scope }) {
  const props = node.props || {};
  const title = binding.shows !== undefined ? formatValue(displayValue(binding.shows, scope), binding.format) : plainText(props.title);
  const checkable = !!props.checkable;
  const [on, setOn] = useInputValue(ctx, node, binding, props.checked !== false);
  const open = !checkable || on;
  return (
    <fieldset className={styles.group} data-open={open}>
      {title || checkable ? (
        <legend>
          {checkable ? <input type="checkbox" checked={!!on} onChange={(e) => setOn(e.target.checked)} aria-label={title} /> : null}
          {title}
        </legend>
      ) : null}
      {open && node.layout ? <Layout node={node} layout={node.layout} /> : null}
    </fieldset>
  );
}

function ScrollArea({ node }) {
  const kids = childNodes(node);
  return <div className={styles.scroll}>{kids.map((k) => <NodeView key={k.name} node={k} />)}</div>;
}

// A splitter: the panes start at the .ui's proportions, the divider moves them, the sizes are kept per user.
const PANE = 300;
function Splitter({ ctx, node, binding }) {
  const split = node.split || { orientation: 'horizontal', sizes: [], children: [] };
  const children = split.children || [];
  const horizontal = !/vertical/i.test(String(split.orientation));
  const start = children.map((_, i) => Number((split.sizes || [])[i]) || 1);
  const [sizes, setSizes] = useInputValue(ctx, node, binding, start);
  const list = Array.isArray(sizes) && sizes.length === children.length ? sizes : start;
  // With no sizes in the form, Qt gives the room to the children that have a stretch; the others keep their own size
  // (their minimum, else PANE px). Once the user drags a divider the measured sizes are kept.
  const stretchOf = (child) => Number(((child.size && child.size.stretch) || [])[horizontal ? 0 : 1]) || 0;
  const auto = !(split.sizes || []).length && list.every((s, i) => s === start[i]) && children.some((c) => stretchOf(c) > 0) && children.some((c) => !stretchOf(c));
  const paneFlex = (child, i) => {
    if (!auto) return `${list[i]} 1 0`;
    if (stretchOf(child)) return `${stretchOf(child)} 1 0`;
    return `0 1 ${Number(((child.size && child.size.min) || [])[horizontal ? 0 : 1]) || PANE}px`;
  };
  const box = useRef(null);
  const drag = useRef(null);
  const onMove = useCallback((e) => {
    const d = drag.current;
    if (!d || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const total = horizontal ? rect.width : rect.height;
    const delta = ((horizontal ? e.clientX : e.clientY) - d.at) / (total || 1) * d.sum;
    const a = Math.max(d.sum * 0.05, d.a + delta);
    const b = Math.max(d.sum * 0.05, d.b - delta);
    setSizes(d.list.map((s, i) => (i === d.index ? a : (i === d.index + 1 ? b : s))));
  }, [horizontal, setSizes]);
  const stop = useCallback(() => { drag.current = null; window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', stop); }, [onMove]);
  useEffect(() => stop, [stop]);
  const begin = (index) => (e) => {
    e.preventDefault();
    const now = auto && box.current ? Array.from(box.current.children).filter((_, i) => i % 2 === 0).map((pane) => pane.getBoundingClientRect()[horizontal ? 'width' : 'height'] || 1) : list;
    drag.current = { index, at: horizontal ? e.clientX : e.clientY, a: now[index], b: now[index + 1], sum: now.reduce((x, y) => x + y, 0), list: now };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', stop);
  };
  return (
    <div ref={box} className={cls(styles.box, horizontal ? styles.hbox : styles.vbox, styles.splitter)}>
      {children.map((child, i) => (
        <React.Fragment key={child.name + i}>
          <div className={styles.pane} style={{ flex: paneFlex(child, i), minWidth: 0, minHeight: 0 }}><NodeView node={child} /></div>
          {i < children.length - 1 ? <div className={horizontal ? styles.dividerV : styles.dividerH} role="separator" aria-orientation={horizontal ? 'vertical' : 'horizontal'} onMouseDown={begin(i)} /> : null}
        </React.Fragment>
      ))}
    </div>
  );
}

function useCallbackEvent(ctx, binding, event) {
  return useCallback((extra = {}) => {
    const steps = binding.on && binding.on[event];
    if (!steps) return Promise.resolve({ ok: true });
    return ctx.session.runSteps(ctx.screenId, steps, { names: { ...(ctx.names || {}), ...extra }, it: ctx.it, event });
  }, [ctx, binding, event]);
}

const CONTAINERS = { QTabWidget: TabWidget, QStackedWidget: StackedWidget, QToolBox: ToolBox, QGroupBox: GroupBox, QScrollArea: ScrollArea, QSplitter: Splitter };
const GENERIC = new Set(['QWidget', 'QFrame', 'QMainWindow', 'QDialog', 'QStackedLayout', 'QDockWidget', 'QAbstractScrollArea']);

// ── a node ──────────────────────────────────────────────────────────────
export function NodeView({ node: drawn, style, names, it }) {
  const parent = React.useContext(ScreenContext);
  const ctx = names || it ? { ...parent, names: { ...(parent.names || {}), ...(names || {}) }, it: it !== undefined ? it : parent.it } : parent;
  const { session, bindings } = ctx;
  useSnapshot(session);
  const binding = (bindings.widgets && bindings.widgets[drawn.name]) || {};
  const scope = session.scopeFor(ctx.screenId, { names: ctx.names, it: ctx.it });
  const flags = readBinding(binding, scope);
  const props = drawn.props || {};
  // a tool tip from data ("tooltip" in the binding) takes the place of the .ui's own, in the widget and around it
  const tip = binding.tooltip !== undefined ? formatValue(displayValue(binding.tooltip, scope)) : (props.toolTip || '');
  const node = binding.tooltip !== undefined ? { ...drawn, props: { ...props, toolTip: tip } } : drawn;
  const inScope = names || it ? <ScreenContext.Provider value={ctx}>{renderBody()}</ScreenContext.Provider> : renderBody();

  function renderBody() {
    if (binding.unsupported) return null;
    if (binding.repeat && binding.repeat.template !== node.name) return <Repeat node={node} binding={binding} scope={scope} />;
    if (node.include) return <IncludedScreen name={node.include} names={ctx.names} />;
    const known = !!(LEAF_CLASSES[node.class] || CONTAINERS[node.class] || GENERIC.has(node.class));
    const customName = binding.custom || (!known && getWidget(node.class) ? node.class : null);
    if (customName || (!known && !node.layout)) {
      const Custom = customName ? getWidget(customName) : null;
      if (Custom) return <CustomWidget Component={Custom} ctx={ctx} node={node} binding={binding} scope={scope} flags={flags} />;
      if (binding.custom) return <Unknown node={{ ...node, class: binding.custom }} />;
    }
    const Container = CONTAINERS[node.class];
    if (Container) return <Container ctx={ctx} node={node} binding={binding} scope={scope} flags={flags} />;
    const Leaf = LEAF_CLASSES[node.class];
    if (Leaf) return <Leaf ctx={ctx} node={node} binding={binding} scope={scope} flags={flags} />;
    if (GENERIC.has(node.class) || node.layout) return node.layout ? <Layout node={node} layout={node.layout} /> : null;
    return <Unknown node={node}>{childNodes(node).map((c) => <NodeView key={c.name} node={c} />)}</Unknown>;
  }

  // A widget that repeats itself ("repeat" with its own name as the template): its copies stand where it stands, each
  // with its own item for "enabled", "visible" and the rest.
  if (binding.repeat && binding.repeat.template === drawn.name && ctx.drawingTemplate !== drawn.name) {
    return (
      <ScreenContext.Provider value={ctx}>
        <Repeat node={drawn} binding={binding} scope={scope} style={style} bare />
      </ScreenContext.Provider>
    );
  }

  // a hidden template widget is only drawn by its repeat; a widget the .ui or the binding hides is not drawn
  if (templateNames(bindings).has(node.name) && !ctx.drawingTemplate) return null;
  if (props.visible === false && !ctx.drawingTemplate) return null;
  if (!flags.visible) return null;
  return (
    <div className={cls(styles.node, !flags.enabled && styles.disabled)} data-object-name={node.name} data-class={node.class} style={style} title={binding.tooltip !== undefined ? (tip || undefined) : undefined}>
      {inScope}
      <FieldError ctx={ctx} node={node} />
    </div>
  );
}

function CustomWidget({ Component, ctx, node, binding, scope, flags }) {
  const props = evalValue(binding.props || {}, scope);
  const [value, setValue] = useInputValue(ctx, node, binding, undefined);
  const send = useCallback((name, args = {}) => ctx.session.quick(ctx.screenId, { name, args }), [ctx]);
  // emit('clicked', { x, y }): runs the steps the binding lists under that event. The data is $event (ui-screens.md §4.1)
  const emit = useCallback((event, data = null) => {
    const steps = binding.on && binding.on[event];
    return steps ? ctx.session.runSteps(ctx.screenId, steps, { names: { ...(ctx.names || {}), event: data }, it: ctx.it, event }) : Promise.resolve({ ok: true });
  }, [ctx, binding]);
  const min = (node.size && node.size.min) || [0, 0];
  return (
    <div className={styles.custom} style={{ minWidth: min[0] || undefined, minHeight: min[1] || undefined }}>
      <Component node={node} objectName={node.name} props={props} value={value} setValue={setValue} disabled={!flags.enabled} send={send} emit={emit}
        image={(image, options) => ctx.session.fileUrl(ctx.screenId, image, options)} theme={ctx.theme} session={ctx.session} screenId={ctx.screenId} />
    </div>
  );
}

// Several copies of a widget (or an included screen), one per item of a list
function Repeat({ node, binding, scope, style, bare = false }) {
  const ctx = React.useContext(ScreenContext);
  const spec = binding.repeat;
  let items = evalValue(spec.items, scope);
  if (!Array.isArray(items)) items = [];
  if (spec.where) items = items.filter((it) => evalCondition(spec.where, { ...scope, it }, true));
  const as = spec.as || 'item';
  const template = bare ? node : (spec.template ? findNode(ctx.description.root, spec.template) : null);
  const copies = (
    <>
      {items.map((item, index) => {
        const names = { ...(ctx.names || {}), [as]: item };
        if (spec.screen) return <IncludedScreen key={index} name={spec.screen} names={names} />;
        if (!template) return <Unknown key={index} node={{ name: spec.template, class: 'template' }} />;
        return (
          <ScreenContext.Provider key={index} value={{ ...ctx, names, drawingTemplate: template.name }}>
            <NodeView node={template} style={bare ? style : undefined} />
          </ScreenContext.Provider>
        );
      })}
    </>
  );
  // without a box of their own the copies are items of the layout the template stands in
  if (bare && spec.flow !== 'wrap') return copies;
  return <div className={cls(styles.repeat, spec.flow === 'wrap' && styles.wrap)}>{copies}</div>;
}

// A promoted widget with its own .ui, drawn in place with its own bindings. It shares the variables of the screen.
export function IncludedScreen({ name, names }) {
  const ctx = React.useContext(ScreenContext);
  const { session } = ctx;
  const snap = useSnapshot(session);
  const within = (session.screens.get(ctx.screenId) || {}).window || ctx.screenId;
  useEffect(() => { session.loadScreen(name, within); }, [session, name, within]);
  const entry = session.screens.get(name);
  if (!entry || entry.status === 'loading') return <div className={styles.note}>Loading…</div>;
  void snap;
  if (entry.status !== 'ready') return <ScreenProblem entry={entry} name={name} />;
  return <ScreenView session={session} screenId={name} entry={entry} app={ctx.app} host={ctx.host} names={names} embedded />;
}

export function ScreenProblem({ entry, name }) {
  if (entry.status === 'unsupported') {
    const n = entry.notice || {};
    return (
      <div className={styles.problem} role="alert">
        <strong>This program&apos;s screen needs a different MFF version.</strong>
        <div>The screen &quot;{name}&quot; is format {String(n.format)}; this MFF draws formats {n.min} to {n.max}.{entry.program ? ` Program ${entry.program.name || ''} ${entry.program.version || ''}.` : ''}</div>
      </div>
    );
  }
  return <div className={styles.problem} role="alert"><strong>{name}</strong><span>{entry.message || 'This screen could not be loaded.'}</span></div>;
}

// ── the window: menu and tool bar in one strip, the status bar ──────────
function useAction({ ctx, name, action, bindings, keys = true }) {
  const binding = (bindings.actions && bindings.actions[name]) || {};
  const run = useCallbackEvent(ctx, binding, 'triggered');
  useSnapshot(ctx.session);
  const scope = ctx.session.scopeFor(ctx.screenId, {});
  const enabled = evalCondition(binding.enabled, scope);
  const shortcut = action && action.shortcut;
  useKeyBinding(ctx.session, keys ? (shortcut || undefined) : undefined, () => run(), enabled);
  return { run, enabled, binding };
}

/** A menu's shortcuts work while the menu is closed, so each action's key is registered here, always mounted. */
function ActionKeys({ ctx, name, action }) {
  useAction({ ctx, name, action, bindings: ctx.bindings });
  return null;
}

function MenuAction({ ctx, name, action }) {
  const { run, enabled } = useAction({ ctx, name, action, bindings: ctx.bindings, keys: false });
  return (
    <button type="button" role="menuitem" className={styles.menuItem} disabled={!enabled} onClick={() => run()}>
      <span>{plainText(action && action.text) || name}</span>
      {action && action.shortcut ? <kbd>{action.shortcut}</kbd> : null}
    </button>
  );
}

function ToolAction({ ctx, name, action }) {
  const { run, enabled } = useAction({ ctx, name, action, bindings: ctx.bindings });
  return <button type="button" className={cls(styles.button, styles.toolButton)} disabled={!enabled} onClick={() => run()} title={(action && action.shortcut) || undefined}>{plainText(action && action.text) || name}</button>;
}

function MenuStrip({ description }) {
  const ctx = React.useContext(ScreenContext);
  const actions = description.actions || {};
  const [open, setOpen] = useState(null);
  const menus = description.menubar || [];
  const bars = description.toolbars || [];
  if (!menus.length && !bars.length) return null;
  return (
    <div className={styles.strip} role="menubar">
      {menus.flatMap((menu) => (menu.items || []).filter((item) => item !== '-' && actions[item] && actions[item].shortcut)).map((item) => <ActionKeys key={`keys-${item}`} ctx={ctx} name={item} action={actions[item]} />)}
      {menus.map((menu) => (
        <div key={menu.name} className={styles.menu}>
          <button type="button" className={styles.menuTitle} aria-haspopup="menu" aria-expanded={open === menu.name} onClick={() => setOpen(open === menu.name ? null : menu.name)}>{plainText(menu.title)}</button>
          {open === menu.name ? (
            <div className={styles.menuList} role="menu" onClick={() => setOpen(null)}>
              {(menu.items || []).map((item, i) => (item === '-' ? <hr key={i} /> : <MenuAction key={item} ctx={ctx} name={item} action={actions[item]} />))}
            </div>
          ) : null}
        </div>
      ))}
      {bars.map((bar) => (
        <div key={bar.name} className={styles.toolbar} data-object-name={bar.name}>
          {(bar.items || []).map((item, i) => (item === '-' ? <span key={i} className={styles.sep} /> : <ToolAction key={item} ctx={ctx} name={item} action={actions[item]} />))}
        </div>
      ))}
    </div>
  );
}

function StatusBar({ description }) {
  const ctx = React.useContext(ScreenContext);
  const snap = useSnapshot(ctx.session);
  const scope = ctx.session.scopeFor(ctx.screenId, {});
  const binding = (ctx.bindings.widgets && ctx.bindings.widgets[(description.statusbar && description.statusbar.name) || 'statusbar']) || {};
  const text = binding.shows !== undefined ? formatValue(displayValue(binding.shows, scope), binding.format) : '';
  const message = snap.message;
  // a screen that is not a window has no status bar of its own: the line appears only when there is something to say
  if (description.top !== 'window' && !message) return null;
  return (
    <div className={styles.status} data-object-name={(description.statusbar && description.statusbar.name) || 'statusbar'}>
      <span>{text}</span>
      {message ? <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? styles.statusError : styles.statusInfo}>{message.text}</span> : null}
    </div>
  );
}

/** One screen of a program: its window parts and its root widget. `names`/`it` are what a repeat gave it. */
export function ScreenView({ session, screenId, entry, app, host, names, embedded = false }) {
  const { description, bindings } = entry;
  const theme = host && host.theme;
  const ctx = { session, screenId, bindings, description, app, host, theme, names: names || {}, it: undefined };
  const top = description.top || 'panel';
  return (
    <ScreenContext.Provider value={ctx}>
      <div className={cls(styles.screen, embedded && styles.embedded)} data-screen={screenId}>
        {top === 'window' && !embedded ? <MenuStrip description={description} /> : null}
        <div className={styles.central}><NodeView node={description.root} /></div>
        {!embedded ? <StatusBar description={description} /> : null}
      </div>
    </ScreenContext.Provider>
  );
}
