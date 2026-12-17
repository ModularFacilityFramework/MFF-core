// The leaf widgets of a generated screen: one React component per Qt class. Every one draws in the MFF theme (compact
// density, theme variables), never with Qt's styling. render.js decides where they go (layouts, containers, includes).
// Component props: { ctx, node, binding, scope, flags: { enabled, role }, children }.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { evalCondition, evalValue, interpolate } from './expressions';
import { plainText, readBinding, useEvent, useInputValue, useKeyBinding, useSnapshot } from './hooks';
import { useSortedRows } from '../tables/useSortedRows';
import SortHeader from '../tables/SortHeader';
import { sortRows } from '../tables/naturalSort';
import { ancestorsOf, visibleTree, withAncestors } from './treeRows';
import { DateInput, DateTimeInput } from '../components/DateInput';
import { formatDate, formatDateTime } from '../dates';
import richText from './richText';
import { colourOf } from './colours';
import CellEditor from './cells';
import styles from './screens.module.css';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const roleClass = (role) => (role ? styles[`role_${role}`] : '');
const cls = (...names) => names.filter(Boolean).join(' ');

// ── shared helpers ──────────────────────────────────────────────────────
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** A value shown with no format: an ISO date or time from the program is still shown day month year. */
export function plainValue(value) {
  if (typeof value === 'string') {
    if (ISO_DAY.test(value)) return formatDate(value);
    return ISO_TIME.test(value) ? formatDateTime(value) : value;
  }
  return value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** A "shows" or "tooltip" of a binding: like evalValue, but the parts of a ${…} text are for the screen. */
export function displayValue(value, scope) {
  return typeof value === 'string' && value.includes('${') ? interpolate(value, scope, plainValue) : evalValue(value, scope);
}

/** A value for a screen: dates are dd/MM/yyyy always (the user's rule), numbers and bytes are formatted, null is empty. */
export function formatValue(value, format) {
  if (value === undefined || value === null) return '';
  if (!format) return plainValue(value);
  const [kind, arg] = String(format).split(':');
  const number = Number(value);
  if (kind === 'date') return formatDate(value);
  if (kind === 'datetime') return formatDateTime(value);
  if (kind === 'number') return Number.isFinite(number) ? number.toFixed(Number(arg) || 0) : String(value);
  if (kind === 'percent') return Number.isFinite(number) ? `${(number * 100).toFixed(Number(arg) || 0)} %` : String(value);
  if (kind === 'bytes') {
    if (!Number.isFinite(number)) return String(value);
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let size = number;
    let u = 0;
    while (size >= 1024 && u < units.length - 1) { size /= 1024; u += 1; }
    return `${u === 0 ? size : size.toFixed(1)} ${units[u]}`;
  }
  return plainValue(value);
}

/** The text a widget shows: its binding's "shows" (formatted), else the .ui's own text. */
function textOf(node, binding, scope) {
  if (binding.shows !== undefined) return formatValue(displayValue(binding.shows, scope), binding.format);
  return plainText(node.props && (node.props.text !== undefined ? node.props.text : node.props.title));
}

/** Options of a list: from the binding's items (a read), else the ones declared in the .ui. { label, value, item } */
export function optionsOf(node, binding, scope) {
  // "none": an empty first entry with this label; its value is null
  const none = binding.none !== undefined ? [{ label: String(binding.none), value: null, item: null, index: -1 }] : [];
  let items = binding.items !== undefined ? evalValue(binding.items, scope) : (node.props && node.props.items);
  if (!Array.isArray(items)) return none;
  if (binding.where) items = items.filter((it) => evalCondition(binding.where, { ...scope, it }, true));
  return none.concat(items.map((item, index) => {
    if (!isObject(item)) return { label: plainValue(item), value: item, item, index };
    const label = item[binding.label || 'label'] ?? item.text ?? item.name ?? item.id;
    const value = item[binding.value || 'value'] ?? item.id ?? label;
    return { label: label === undefined || label === null ? '' : plainValue(label), value, item, index };
  }));
}

const sameValue = (a, b) => a === b || (a !== undefined && a !== null && b !== undefined && b !== null && String(a) === String(b));

// A program's refusal for one widget ("errors" in its answer), shown under that widget, whatever its class (render.js)
export function FieldError({ ctx, node }) {
  const snap = useSnapshot(ctx.session);
  const text = ((snap.errors[ctx.screenId] || {})[node.name]) || '';
  return text ? <span className={styles.fieldError} role="alert">{text}</span> : null;
}

const HEX_COLOUR = /^#([0-9a-f]{3}){1,2}$/i;
/** A colour the program gives as data: "#rrggbb" or a theme role; null for anything else (never other CSS). */
export function dataColour(value) {
  if (typeof value !== 'string') return null;
  if (HEX_COLOUR.test(value)) return value;
  return ['accent', 'ok', 'warn', 'danger', 'muted', 'brand'].includes(value) ? colourOf(value) : null;
}
/** Black or white, whichever reads better on a hex colour. */
function textOn(colour) {
  if (!HEX_COLOUR.test(colour)) return '#fff';   // on a colour that comes from data: the same in light and dark
  const hex = colour.length === 4 ? [...colour.slice(1)].map((c) => c + c).join('') : colour.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#000' : '#fff';   // data colour
}
export function Swatch({ colour }) {
  return colour ? <span className={styles.swatch} style={{ background: colour }} data-colour={colour} aria-hidden="true" /> : null;
}

/**
 * A picture of a screen. While a person's action is open, the stats log (screenStats.js) is told when it started to load
 * and when it was drawn, with its size and core's Server-Timing from the browser's own resource timing. Never the address.
 */
function TrackedImage({ session, src, ...rest }) {
  const finish = useRef(null);
  useLayoutEffect(() => { finish.current = session.stats ? session.stats.image() : null; }, [session, src]);
  const done = (ok) => (event) => {
    const end = finish.current;
    finish.current = null;
    if (!end) return;
    let bytes; let cached; let serverTiming;
    try {
      const url = event.currentTarget.currentSrc || src;
      const entry = performance.getEntriesByName(url).pop();
      if (entry) {
        bytes = entry.encodedBodySize || entry.transferSize || undefined;
        if (entry.transferSize !== undefined) cached = entry.transferSize === 0;
        serverTiming = entry.serverTiming;
      }
    } catch (_) { /* no resource timing: the time of the drawing alone */ }
    end({ ok, bytes, cached, serverTiming });
  };
  // eslint-disable-next-line jsx-a11y/alt-text
  return <img src={src} onLoad={done(true)} onError={done(false)} {...rest} />;
}

/** The address of a binding's "image" {root, path, max}; '' while there is none. */
function imageUrl(ctx, binding, scope) {
  const image = binding.image;
  if (!image || !image.root) return '';
  const path = evalValue(image.path, scope);
  return path ? ctx.session.fileUrl(ctx.screenId, { root: image.root, path: String(path) }, { max: image.max || 256 }) : '';
}

// ── buttons ─────────────────────────────────────────────────────────────
function useClick(ctx, node, binding, scope, enabled) {
  const click = useEvent(ctx, binding, 'clicked');
  useKeyBinding(ctx.session, binding.key !== undefined ? evalValue(binding.key, scope) : undefined, () => click(), enabled);
  return click;
}

export function Button({ ctx, node, binding, scope, flags }) {
  const checkable = !!(node.props && node.props.checkable);
  const [checked, setChecked] = useInputValue(ctx, node, binding, !!(node.props && node.props.checked));
  const click = useClick(ctx, node, binding, scope, flags.enabled);
  const toggled = useEvent(ctx, binding, 'toggled');
  const isChecked = binding.checked !== undefined ? flags.checked : !!checked;
  const text = textOf(node, binding, scope);
  const picture = imageUrl(ctx, binding, scope);
  const fill = binding.colour !== undefined ? dataColour(evalValue(binding.colour, scope)) : null;
  const swatch = binding.colour_swatch !== undefined ? dataColour(evalValue(binding.colour_swatch, scope)) : null;
  const onClick = () => {
    if (checkable) { const next = !isChecked; setChecked(next); toggled({ checked: next }); }
    click();
  };
  return (
    <button type="button" className={cls(styles.button, node.class === 'QToolButton' && styles.toolButton, binding.image && styles.pictureButton, isChecked && styles.buttonOn, roleClass(flags.role))}
      disabled={!flags.enabled} aria-pressed={checkable ? isChecked : undefined} style={fill ? { background: fill, color: textOn(fill) } : undefined} title={(node.props && node.props.toolTip) || undefined} onClick={onClick}>
      {picture ? <TrackedImage session={ctx.session} className={styles.picture} src={picture} alt={text || plainText(node.props && node.props.toolTip) || node.name} /> : null}
      {swatch ? <Swatch colour={swatch} /> : null}
      {text}
    </button>
  );
}

// A repeated check box: "var" holds the keys of the ticked items, "var_key" is this item's key. With "default_item"
// an item never seen before starts ticked; which items were seen is kept for as long as the var itself is.
function useTickList(ctx, node, binding, scope, enabled) {
  const { session, screenId } = ctx;
  const listed = binding.var_key !== undefined && !!binding.var;
  const key = listed ? evalValue(binding.var_key, scope) : undefined;
  const ready = listed && key !== undefined && key !== null;
  useEffect(() => {
    if (!ready || !enabled) return;
    const store = `${node.name}.seen`;
    const drawn = (session.snapshot.widgets[screenId] || {})[store];
    const seen = drawn || session.savedWidget(screenId, store) || [];
    if (seen.some((k) => sameValue(k, key))) return;
    session.setWidget(screenId, store, [...seen, key], { persist: session.persistedVars.has(binding.var) });
    if (binding.default_item === true) session.toggleVar(binding.var, key, true);
  }, [ready, enabled, String(key)]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (!ready) return null;
  const list = Array.isArray(scope.vars[binding.var]) ? scope.vars[binding.var] : [];
  return { on: list.some((k) => sameValue(k, key)), set: (next) => session.toggleVar(binding.var, key, next) };
}

export function CheckBox({ ctx, node, binding, scope, flags }) {
  const ticks = useTickList(ctx, node, binding, scope, flags.enabled);
  const [checked, setChecked] = useInputValue(ctx, node, ticks ? { persist: false } : binding, !!(node.props && node.props.checked));
  const toggled = useEvent(ctx, binding, 'toggled');
  const clicked = useEvent(ctx, binding, 'clicked');
  const isRadio = node.class === 'QRadioButton';
  const own = binding.checked !== undefined ? flags.checked : !!checked;
  const choice = binding.value !== undefined ? evalValue(binding.value, scope) : undefined;
  const on = ticks ? ticks.on : (isRadio && binding.var && choice !== undefined ? sameValue(scope.vars[binding.var], choice) : own);
  const change = () => {
    const next = isRadio ? true : !on;
    if (ticks) ticks.set(next);
    else if (isRadio && binding.var && choice !== undefined) ctx.session.setVar(binding.var, choice);
    else setChecked(next);
    toggled({ checked: next });
    clicked({ checked: next });
  };
  useKeyBinding(ctx.session, binding.key !== undefined ? evalValue(binding.key, scope) : undefined, () => change(), flags.enabled);
  return (
    <label className={cls(styles.check, roleClass(flags.role))} title={(node.props && node.props.toolTip) || undefined}>
      <input type={isRadio ? 'radio' : 'checkbox'} checked={!!on} disabled={!flags.enabled} onChange={change} />
      <span>{textOf(node, binding, scope)}</span>
    </label>
  );
}

// ── text ────────────────────────────────────────────────────────────────
export function Label({ ctx, node, binding, scope, flags }) {
  const props = node.props || {};
  if (props.frameShape === 'HLine' || props.frameShape === 'VLine') return <div className={props.frameShape === 'HLine' ? styles.hline : styles.vline} role="separator" />;
  const text = binding.format === 'html' && binding.shows !== undefined ? richText(displayValue(binding.shows, scope)) : textOf(node, binding, scope);
  const picture = imageUrl(ctx, binding, scope);
  if (picture) return <TrackedImage session={ctx.session} className={styles.picture} src={picture} alt={plainText(props.toolTip) || node.name} title={props.toolTip || undefined} />;
  const align = typeof props.alignment === 'string' && /right/i.test(props.alignment) ? 'right' : (/hcenter|center/i.test(String(props.alignment || '')) ? 'center' : 'left');
  const fill = binding.colour !== undefined ? dataColour(evalValue(binding.colour, scope)) : null;
  const swatch = binding.colour_swatch !== undefined ? dataColour(evalValue(binding.colour_swatch, scope)) : null;
  return (
    <span className={cls(styles.label, props.wordWrap && styles.wrap, roleClass(flags.role))} style={{ textAlign: align, ...(fill ? { background: fill, color: textOn(fill) } : {}) }} title={props.toolTip || undefined}>
      <Swatch colour={swatch} />{text}
    </span>
  );
}

export function LineEdit({ ctx, node, binding, scope, flags }) {
  const props = node.props || {};
  const [value, setValue] = useInputValue(ctx, node, binding, props.text || '');
  const [draft, setDraft] = useState(null);
  const changed = useEvent(ctx, binding, 'changed');
  const shown = binding.shows !== undefined ? formatValue(displayValue(binding.shows, scope), binding.format) : (draft !== null ? draft : (value ?? ''));
  const commit = () => { if (draft !== null) { setValue(draft); setDraft(null); changed({ value: draft }); } };
  return (
    <span className={styles.fieldWrap}>
      <input className={styles.input} type={props.echoMode === 'Password' ? 'password' : 'text'} value={shown} placeholder={props.placeholderText || undefined}
        maxLength={props.maxLength > 0 && props.maxLength < 32767 ? props.maxLength : undefined} readOnly={!!props.readOnly || binding.shows !== undefined}
        disabled={!flags.enabled} title={props.toolTip || undefined}
        onChange={(e) => { setDraft(e.target.value); if (binding.var || binding.local) setValue(e.target.value); }}
        onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />
    </span>
  );
}

export function TextArea({ ctx, node, binding, scope, flags }) {
  const props = node.props || {};
  const readOnly = !!props.readOnly || node.class === 'QTextBrowser' || binding.shows !== undefined;
  const [value, setValue] = useInputValue(ctx, node, binding, props.text || '');
  if (binding.format === 'html' && binding.shows !== undefined) {
    return <div className={cls(styles.input, styles.textarea, styles.rich)} title={props.toolTip || undefined}>{richText(displayValue(binding.shows, scope))}</div>;
  }
  const shown = binding.shows !== undefined ? formatValue(displayValue(binding.shows, scope), binding.format) : (value ?? '');
  return (
    <textarea className={cls(styles.input, styles.textarea)} value={shown} readOnly={readOnly} disabled={!flags.enabled}
      placeholder={props.placeholderText || undefined} onChange={(e) => setValue(e.target.value)} />
  );
}

export function SpinBox({ ctx, node, binding, scope, flags }) {
  const props = node.props || {};
  const decimals = props.decimals !== undefined ? props.decimals : (node.class === 'QDoubleSpinBox' ? 2 : 0);
  const [value, setValue] = useInputValue(ctx, node, binding, props.value !== undefined ? props.value : (props.minimum || 0));
  const changed = useEvent(ctx, binding, 'changed');
  return (
    <span className={styles.fieldWrap}>
      <span className={styles.spin}>
        {props.prefix ? <span className={styles.affix}>{props.prefix}</span> : null}
        <input className={cls(styles.input, styles.number)} type="number" value={value ?? ''} min={props.minimum} max={props.maximum}
          step={props.singleStep || (decimals ? 10 ** -decimals : 1)} disabled={!flags.enabled} readOnly={!!props.readOnly}
          onChange={(e) => { const n = e.target.value === '' ? null : Number(e.target.value); setValue(n); changed({ value: n }); }} />
        {props.suffix ? <span className={styles.affix}>{props.suffix}</span> : null}
      </span>
    </span>
  );
}

export function Slider({ ctx, node, binding, flags }) {
  const props = node.props || {};
  const [value, setValue] = useInputValue(ctx, node, binding, props.value !== undefined ? props.value : (props.minimum || 0));
  const changed = useEvent(ctx, binding, 'changed');
  return (
    <input className={styles.slider} type="range" min={props.minimum ?? 0} max={props.maximum ?? 100} step={props.singleStep || 1}
      value={value ?? 0} disabled={!flags.enabled} onChange={(e) => { const n = Number(e.target.value); setValue(n); changed({ value: n }); }} />
  );
}

export function DateField({ ctx, node, binding, scope, flags }) {
  const withTime = node.class === 'QDateTimeEdit';
  const [value, setValue] = useInputValue(ctx, node, binding, '');
  const changed = useEvent(ctx, binding, 'changed');
  const Box = withTime ? DateTimeInput : DateInput;
  return (
    <span className={styles.fieldWrap}>
      <Box value={value || ''} disabled={!flags.enabled} onChange={(v) => { setValue(v); changed({ value: v }); }} />
    </span>
  );
}

export function Progress({ node, binding, scope }) {
  const props = node.props || {};
  const raw = binding.shows !== undefined ? displayValue(binding.shows, scope) : props.value;
  const min = props.minimum ?? 0;
  const max = props.maximum ?? 100;
  const number = Number(raw);
  const fraction = Number.isFinite(number) && max > min ? Math.max(0, Math.min(1, (number - min) / (max - min))) : 0;
  return (
    <div className={styles.progress} role="progressbar" aria-valuemin={min} aria-valuemax={max} aria-valuenow={Number.isFinite(number) ? number : undefined}>
      <div className={styles.progressBar} style={{ width: `${fraction * 100}%` }} />
    </div>
  );
}

// ── choosing from a list ────────────────────────────────────────────────
export function ComboBox({ ctx, node, binding, scope, flags }) {
  const options = useMemo(() => optionsOf(node, binding, scope), [node, binding, scope]);   // eslint-disable-line react-hooks/exhaustive-deps
  const props = node.props || {};
  const first = options.length ? options[Math.min(Math.max(Number(props.currentIndex) || 0, 0), options.length - 1)].value : null;
  const [value, setValue] = useInputValue(ctx, node, binding, first);
  const activated = useEvent(ctx, binding, 'activated');
  const changed = useEvent(ctx, binding, 'changed');
  const current = options.find((o) => sameValue(o.value, value));
  // The first item is picked only when nothing is chosen. A value the list does not have, saved or not, is never
  // replaced by another one: the box shows empty and keeps its value (these screens port Qt programs, whose rule is
  // never to fill a picker with a substitute). Only once the list has arrived: until the read that gives it has
  // answered, the list shown is the old one (or empty).
  const snap = useSnapshot(ctx.session);
  const from = typeof binding.items === 'string' ? /^reads\.([A-Za-z0-9_]+)/.exec(binding.items) : null;
  const waiting = !!from && (((snap.reads[ctx.screenId] || {})[from[1]] || {}).status !== 'ready');
  const unset = value === undefined || value === null || value === '';
  const pick = !current && unset && binding.clear_missing !== true;     // with "clear_missing" nothing is ever picked for the user
  useEffect(() => {
    if (!waiting && options.length && pick) setValue(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, options.length, pick]);
  // "clear_missing": true on the binding: a value the answered list no longer has is cleared (the box shows its "none"
  // entry, the var and the saved value go back to null) instead of being kept. Never while the list is loading or its
  // read failed (`waiting`), and never replaced by another item. No event runs: it is not a choice of the user.
  const stale = binding.clear_missing === true && !waiting && !unset && !current;
  useEffect(() => {
    if (stale) setValue(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale]);
  return (
    <span className={styles.fieldWrap}>
      <select className={styles.input} value={current ? String(options.indexOf(current)) : ''} disabled={!flags.enabled} title={props.toolTip || undefined}
        onChange={(e) => {
          const option = options[Number(e.target.value)];
          if (!option) return;
          setValue(option.value);
          const extra = { item: option.item, value: option.value };
          activated(extra); changed(extra);
        }}>
        {!current ? <option value="" /> : null}
        {options.map((o, i) => <option key={`${o.value}-${i}`} value={String(i)}>{o.label}</option>)}
      </select>
    </span>
  );
}

// ── tables and lists ────────────────────────────────────────────────────
function columnsOf(node, binding) {
  if (Array.isArray(binding.columns) && binding.columns.length) return binding.columns.map((c) => (typeof c === 'string' ? { key: c, title: c } : c));
  const headers = node.props && Array.isArray(node.props.headers) ? node.props.headers : null;
  if (headers) return headers.map((h, i) => ({ key: String(i), title: String(h) }));
  return [{ key: binding.label || 'label', title: '' }];
}

const sortType = (format) => (format === 'date' || format === 'datetime' ? 'date' : (/^(number|percent|bytes)/.test(format || '') ? 'number' : undefined));

export function Table({ ctx, node, binding, scope, flags }) {
  const { session, screenId } = ctx;
  const columns = useMemo(() => columnsOf(node, binding), [node, binding]);
  const isList = /List|Tree/.test(node.class) && !(binding.columns && binding.columns.length);
  const valueKey = binding.value || 'id';
  const given = evalValue(binding.rows !== undefined ? binding.rows : binding.items, scope);
  const snap = useSnapshot(session);

  // "edit_var": the table draws the var, which holds the rows with the user's unsaved edits. The program's rows are
  // copied into it while it is empty or has no unsaved edit, so that a refresh never overwrites one.
  const draftVar = binding.edit_var;
  const draft = draftVar ? snap.vars[draftVar] : undefined;
  const copied = useRef(undefined);
  const empty = draft === undefined || draft === null;
  useEffect(() => {
    if (!draftVar || !Array.isArray(given)) return;
    if (!empty && (session.isDirty(draftVar) || copied.current === given)) return;
    copied.current = given;
    session.setVar(draftVar, given);
  }, [session, draftVar, given, empty]);
  const rowsRaw = draftVar && Array.isArray(draft) ? draft : given;

  const filter = binding.filter !== undefined ? String(displayValue(binding.filter, scope) ?? '').trim().toLowerCase() : '';
  const rows = useMemo(() => {
    let list = Array.isArray(rowsRaw) ? rowsRaw : [];
    if (binding.where) list = list.filter((it) => evalCondition(binding.where, { ...scope, it }, true));
    // "filter": the rows with the text in any column, as the column shows it
    if (filter) {
      const matches = (row) => columns.some((c) => formatValue(isObject(row) ? row[c.key] : row, c.format).toLowerCase().includes(filter));
      list = binding.tree ? withAncestors(list.filter(isObject), binding.tree, matches) : list.filter(matches);
    }
    return list;
  }, [rowsRaw, binding.where, binding.tree, scope, filter, columns]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sortColumns = useMemo(() => {
    const out = {};
    columns.forEach((c) => {
      if (c.sort === false) return;
      out[c.key] = { value: (row) => (isObject(row) ? row[c.key] : row), type: ['text', 'number', 'date'].includes(c.sort) ? c.sort : sortType(c.format) };
    });
    return out;
  }, [columns]);
  const remembered = useSortedRows(rows, sortColumns, { rememberAs: `screens.${ctx.app}.${screenId}.${node.name}` });
  // "sort_var": the column and direction are kept in that var (persisted when the var says so)
  let table = remembered;
  if (binding.sort_var) {
    const kept = snap.vars[binding.sort_var];
    const sort = kept && sortColumns[kept.column] && (kept.direction === 'asc' || kept.direction === 'desc') ? kept : null;
    table = {
      rows: sortRows(rows, sortColumns, sort), sort, columns: sortColumns,
      toggle: (column, direction) => session.setVar(binding.sort_var, sort && sort.column === column && sort.direction === direction ? null : { column, direction })
    };
  }
  // Without a "var" the chosen row is the widget's own value, which "$objectName" gives; it is kept per user.
  const keepPick = binding.persist !== false && binding.local !== false;
  const ownPick = (snap.widgets[screenId] || {})[node.name];
  const savedPick = !binding.var && keepPick && ownPick === undefined ? session.savedWidget(screenId, node.name) : undefined;
  const picked = ownPick !== undefined ? ownPick : savedPick;
  const selected = binding.var ? snap.vars[binding.var] : picked;
  const setPick = (value) => session.setWidget(screenId, node.name, value, { persist: keepPick });
  useEffect(() => {
    if (binding.var || picked === undefined || picked === null) return;
    if (!Array.isArray(rowsRaw)) { if (ownPick === undefined) setPick(picked); return; }
    // a row that is no longer there is no longer chosen
    const there = (v) => rowsRaw.some((r) => sameValue(isObject(r) ? r[valueKey] : r, v) && (!binding.where || evalCondition(binding.where, { ...scope, it: r }, true)));
    const next = Array.isArray(picked) ? picked.filter(there) : (there(picked) ? picked : null);
    if (ownPick === undefined || (Array.isArray(picked) ? next.length !== picked.length : next !== picked)) setPick(next);
  });
  const selectedEvent = useEvent(ctx, binding, 'selected');
  const doubleEvent = useEvent(ctx, binding, 'double_clicked');
  // a committed cell: into the draft (edit_var), then the column's own steps with $row and $value
  const commitCell = async (column, row, value) => {
    const updated = { ...row, [column.key]: value };
    if (draftVar) {
      const list = Array.isArray(session.snapshot.vars[draftVar]) ? session.snapshot.vars[draftVar] : [];
      session.editVar(draftVar, list.map((r) => (r === row || (r && r[valueKey] !== undefined && sameValue(r[valueKey], row[valueKey])) ? updated : r)));
    }
    const steps = column.editor.on && column.editor.on.changed;
    if (!steps) return true;
    const done = await session.runSteps(screenId, steps, { names: { ...(ctx.names || {}), row: updated, value, item: updated }, it: ctx.it, event: 'edited' });
    return done.ok;
  };
  const seen = new Set();
  const rowKey = (key, index) => {       // by the row's own key, so a refresh keeps a cell being typed in
    const own = key === undefined || key === null || typeof key === 'object' || seen.has(String(key)) ? `#${index}` : String(key);
    seen.add(own);
    return own;
  };
  const big = rows.length > 2000;
  const sorted = big ? table.rows.slice(0, 2000) : table.rows;

  // "tree": which branches are open is kept per user; the one holding the selection is shown, and all while filtering
  const openStore = `${node.name}.open`;
  const opened = (snap.widgets[screenId] || {})[openStore] || session.savedWidget(screenId, openStore) || [];
  const setOpen = (key, open) => session.setWidget(screenId, openStore, open ? [...opened, key] : opened.filter((k) => k !== key), { persist: true });
  const chosen = binding.multi ? (Array.isArray(selected) ? selected : []) : null;
  const first = binding.multi ? chosen[0] : selected;
  const above = binding.tree && first !== undefined && first !== null ? ancestorsOf(sorted.filter(isObject), binding.tree, first) : [];
  const aboveKey = above.join('\u0000');
  const revealed = useRef(null);
  useEffect(() => {
    if (!aboveKey || revealed.current === String(first)) return;
    revealed.current = String(first);
    const missing = above.filter((k) => !opened.includes(k));
    if (missing.length) session.setWidget(screenId, openStore, [...opened, ...missing], { persist: true });
  }, [aboveKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const lines = binding.tree
    ? visibleTree(sorted.filter(isObject), binding.tree, (k) => !!filter || opened.includes(k))
    : sorted.map((row) => ({ row }));
  const shown = lines.map((l) => l.row);

  // "multi": the var holds the list of selected values; Ctrl adds or removes one, Shift takes the rows up to it
  const anchor = useRef(null);
  const choose = (event, key, index, row) => {
    if (!binding.multi) {
      if (binding.var) session.setVar(binding.var, key); else setPick(key);
      selectedEvent({ row, value: key, item: row });
      return;
    }
    let next = [key];
    const from = anchor.current === null ? -1 : shown.findIndex((r) => sameValue(isObject(r) ? r[valueKey] : r, anchor.current));
    if (event.shiftKey && from >= 0) {
      next = shown.slice(Math.min(from, index), Math.max(from, index) + 1).map((r) => (isObject(r) ? r[valueKey] : r));
    } else if (event.ctrlKey || event.metaKey) {
      next = chosen.some((v) => sameValue(v, key)) ? chosen.filter((v) => !sameValue(v, key)) : [...chosen, key];
      anchor.current = key;
    } else anchor.current = key;
    if (binding.var) session.setVar(binding.var, next); else setPick(next);
    selectedEvent({ row, value: next, item: row });
  };
  return (
    <div className={styles.tableWrap} role="region" aria-label={node.name}>
      <table className={cls(styles.table, binding.multi && styles.multi)} aria-multiselectable={binding.multi ? true : undefined}>
        {!isList ? (
          <thead><tr>
            {columns.map((c) => <SortHeader key={c.key} table={table} column={c.key}>{c.title}</SortHeader>)}
          </tr></thead>
        ) : null}
        <tbody>
          {lines.map((line, index) => {
            const { row } = line;
            const key = isObject(row) ? row[valueKey] : row;
            const on = chosen ? chosen.some((v) => sameValue(v, key)) : selected !== undefined && selected !== null && sameValue(selected, key);
            return (
              <tr key={rowKey(key, index)} className={on ? styles.rowOn : undefined} aria-selected={on}
                aria-level={binding.tree ? line.depth + 1 : undefined} aria-expanded={line.children ? line.open : undefined}
                onClick={(event) => choose(event, key, index, row)}
                onDoubleClick={() => doubleEvent({ row, value: key, item: row })}>
                {columns.map((c) => {
                  const cell = isObject(row) ? row[c.key] : row;
                  const branch = binding.tree && c === columns[0] ? (
                    <span className={styles.branch} style={{ marginLeft: line.depth * 14 }}>
                      {line.children ? (
                        <button type="button" className={styles.arrow} aria-label={line.open ? 'Close branch' : 'Open branch'}
                          onClick={(e) => { e.stopPropagation(); setOpen(line.key, !line.open); }}>{line.open ? '▾' : '▸'}</button>
                      ) : null}
                    </span>
                  ) : null;
                  if (c.editor && isObject(row)) {
                    return (
                      <td key={c.key}>
                        {branch}
                        <CellEditor editor={c.editor} column={c} row={row} scope={scope} disabled={!flags.enabled}
                          optionsFor={(editor, rowScope) => optionsOf({}, editor, rowScope)} onCommit={(value) => commitCell(c, row, value)} />
                      </td>
                    );
                  }
                  const mark = binding.colour && c === columns[0] && isObject(row) ? dataColour(row[binding.colour]) : null;
                  return <td key={c.key}>{branch}<Swatch colour={mark} />{c.format === 'html' ? richText(cell) : formatValue(cell, c.format)}</td>;
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {big ? <div className={styles.tableNote}>Showing the first 2000 of {rows.length} rows</div> : null}
      {!rows.length ? <div className={styles.tableNote}>{binding.empty || ''}</div> : null}
    </div>
  );
}

// ── a class nobody drew ────────────────────────────────────────────────
export function Unknown({ node, children }) {
  return (
    <div className={styles.unknown} data-testid="unknown-widget" title={`No component draws ${node.class}`}>
      <span className={styles.unknownLabel}>{node.name} ({node.class})</span>
      {children}
    </div>
  );
}

/** Qt class -> component. Containers (group, tabs, splitter, scroll, stack, toolbox) are in render.js. */
export const LEAF_CLASSES = {
  QPushButton: Button, QToolButton: Button, QCommandLinkButton: Button,
  QCheckBox: CheckBox, QRadioButton: CheckBox,
  QLabel: Label, QLineEdit: LineEdit,
  QPlainTextEdit: TextArea, QTextEdit: TextArea, QTextBrowser: TextArea,
  QSpinBox: SpinBox, QDoubleSpinBox: SpinBox, QSlider: Slider, QScrollBar: Slider,
  QDateEdit: DateField, QDateTimeEdit: DateField,
  QProgressBar: Progress, QComboBox: ComboBox, QFontComboBox: ComboBox,
  QTableWidget: Table, QTableView: Table, QListWidget: Table, QListView: Table, QTreeWidget: Table, QTreeView: Table
};

export { readBinding };
