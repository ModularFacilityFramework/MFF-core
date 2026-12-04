// The leaf widgets of a generated screen: one React component per Qt class. Every one draws in the MFF theme (compact
// density, theme variables), never with Qt's styling. render.js decides where they go (layouts, containers, includes).
// Component props: { ctx, node, binding, scope, flags: { enabled, role }, children }.
import React, { useEffect, useMemo, useState } from 'react';
import { evalCondition, evalValue, interpolate } from './expressions';
import { plainText, readBinding, useEvent, useInputValue, useKeyBinding, useSnapshot } from './hooks';
import { useSortedRows } from '../tables/useSortedRows';
import SortHeader from '../tables/SortHeader';
import { DateInput, DateTimeInput } from '../components/DateInput';
import { formatDate, formatDateTime } from '../dates';
import richText from './richText';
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
  const onClick = () => {
    if (checkable) { const next = !isChecked; setChecked(next); toggled({ checked: next }); }
    click();
  };
  return (
    <button type="button" className={cls(styles.button, node.class === 'QToolButton' && styles.toolButton, isChecked && styles.buttonOn, roleClass(flags.role))}
      disabled={!flags.enabled} aria-pressed={checkable ? isChecked : undefined} title={(node.props && node.props.toolTip) || undefined} onClick={onClick}>
      {text}
    </button>
  );
}

export function CheckBox({ ctx, node, binding, scope, flags }) {
  const [checked, setChecked] = useInputValue(ctx, node, binding, !!(node.props && node.props.checked));
  const toggled = useEvent(ctx, binding, 'toggled');
  const isRadio = node.class === 'QRadioButton';
  const own = binding.checked !== undefined ? flags.checked : !!checked;
  const choice = binding.value !== undefined ? evalValue(binding.value, scope) : undefined;
  const on = isRadio && binding.var && choice !== undefined ? sameValue(scope.vars[binding.var], choice) : own;
  const change = () => {
    if (isRadio && binding.var && choice !== undefined) { ctx.session.setVar(binding.var, choice); toggled({ checked: true }); return; }
    const next = isRadio ? true : !on;
    setChecked(next);
    toggled({ checked: next });
  };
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
  const align = typeof props.alignment === 'string' && /right/i.test(props.alignment) ? 'right' : (/hcenter|center/i.test(String(props.alignment || '')) ? 'center' : 'left');
  return <span className={cls(styles.label, props.wordWrap && styles.wrap, roleClass(flags.role))} style={{ textAlign: align }} title={props.toolTip || undefined}>{text}</span>;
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
        onChange={(e) => { setDraft(e.target.value); if (binding.var) setValue(e.target.value); }}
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
  // A saved choice that is not in the list any more falls back to the first item, without an error. Only once the list
  // has arrived: until the read that gives the list has answered, the list shown is the old one (or empty), and it must
  // not replace a saved choice or one that belongs to the new list.
  const snap = useSnapshot(ctx.session);
  const from = typeof binding.items === 'string' ? /^reads\.([A-Za-z0-9_]+)/.exec(binding.items) : null;
  const waiting = !!from && (((snap.reads[ctx.screenId] || {})[from[1]] || {}).status !== 'ready');
  useEffect(() => {
    if (!waiting && options.length && !current) setValue(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, options.length, current === undefined]);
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
  const rowsRaw = evalValue(binding.rows !== undefined ? binding.rows : binding.items, scope);
  const rows = useMemo(() => {
    let list = Array.isArray(rowsRaw) ? rowsRaw : [];
    if (binding.where) list = list.filter((it) => evalCondition(binding.where, { ...scope, it }, true));
    return list;
  }, [rowsRaw, binding.where, scope]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sortColumns = useMemo(() => {
    const out = {};
    columns.forEach((c) => {
      if (c.sort === false) return;
      out[c.key] = { value: (row) => (isObject(row) ? row[c.key] : row), type: sortType(c.format) };
    });
    return out;
  }, [columns]);
  const table = useSortedRows(rows, sortColumns, { rememberAs: `screens.${ctx.app}.${screenId}.${node.name}` });
  const valueKey = binding.value || 'id';
  const snap = useSnapshot(session);
  const selected = binding.var ? snap.vars[binding.var] : undefined;
  const selectedEvent = useEvent(ctx, binding, 'selected');
  const doubleEvent = useEvent(ctx, binding, 'double_clicked');
  const big = rows.length > 2000;
  const shown = big ? table.rows.slice(0, 2000) : table.rows;
  return (
    <div className={styles.tableWrap} role="region" aria-label={node.name}>
      <table className={styles.table}>
        {!isList ? (
          <thead><tr>
            {columns.map((c) => <SortHeader key={c.key} table={table} column={c.key}>{c.title}</SortHeader>)}
          </tr></thead>
        ) : null}
        <tbody>
          {shown.map((row, index) => {
            const key = isObject(row) ? row[valueKey] : row;
            const on = selected !== undefined && selected !== null && sameValue(selected, key);
            return (
              <tr key={`${key}-${index}`} className={on ? styles.rowOn : undefined} aria-selected={on}
                onClick={() => { if (binding.var) session.setVar(binding.var, key); selectedEvent({ row, value: key, item: row }); }}
                onDoubleClick={() => doubleEvent({ row, value: key, item: row })}>
                {columns.map((c) => {
                  const cell = isObject(row) ? row[c.key] : row;
                  return <td key={c.key}>{c.format === 'html' ? richText(cell) : formatValue(cell, c.format)}</td>;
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
