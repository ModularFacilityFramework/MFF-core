// An editable table cell (a column's "editor", ui-screens.md §4.1): text, number, colour, choice or check. In the
// editor's expressions and steps $row is the row and $value the new value. Text and number cells commit on Enter or on
// leaving the cell (Escape puts the old value back); the others as soon as they are changed.
import React, { useEffect, useRef, useState } from 'react';
import { evalCondition } from './expressions';
import styles from './screens.module.css';

const HEX = /^#([0-9a-f]{3}){1,2}$/i;
/** "#abc" -> "#aabbcc": what <input type="color"> takes. Anything else is shown as black until the user picks. */
const pickerValue = (value) => {
  if (typeof value !== 'string' || !HEX.test(value)) return '#000000';   // a colour box takes a hex value only
  return (value.length === 4 ? `#${[...value.slice(1)].map((c) => c + c).join('')}` : value).toLowerCase();
};

export default function CellEditor({ editor, column, row, scope, disabled, optionsFor, onCommit }) {
  const value = row[column.key];
  const rowScope = { ...scope, it: row, names: { ...(scope.names || {}), row, value, item: row } };
  const enabled = !disabled && evalCondition(editor.enabled, rowScope);
  const label = String(column.title || column.key);
  // what was typed or picked and not yet seen in the row: shown until the row says something new
  const [draft, setDraft] = useState(null);
  const sent = useRef(undefined);               // Enter then leaving the cell is one commit
  useEffect(() => { setDraft(null); sent.current = undefined; }, [value]);
  const shown = draft !== null ? draft : (value ?? '');

  const commit = async (next) => {
    if (next === sent.current) return;
    if (next === (value ?? '') || next === value) { setDraft(null); sent.current = undefined; return; }
    sent.current = next;
    setDraft(next === null ? '' : next);
    const ok = await onCommit(next);
    if (ok === false) { setDraft(null); sent.current = undefined; }   // refused: the program's value is shown again
  };

  const picker = useRef(null);
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => {
    // the colour dialog's own "change" (once, when it is closed); React's onChange follows every move in it
    const box = picker.current;
    if (!box) return undefined;
    const done = () => latest.current(box.value);
    box.addEventListener('change', done);
    return () => box.removeEventListener('change', done);
  }, []);

  const stop = (e) => e.stopPropagation();       // a double click in a field selects a word, it does not open the row
  const kind = editor.kind || 'text';

  if (kind === 'check') {
    return <input type="checkbox" aria-label={label} checked={!!(draft !== null ? draft : value)} disabled={!enabled} onDoubleClick={stop} onChange={(e) => commit(e.target.checked)} />;
  }
  if (kind === 'colour') {
    return <input ref={picker} className={styles.cellColour} type="color" aria-label={label} value={pickerValue(shown)} disabled={!enabled} onDoubleClick={stop} onChange={(e) => setDraft(e.target.value)} />;
  }
  if (kind === 'choice') {
    const options = optionsFor(editor, rowScope);
    const at = options.findIndex((o) => String(o.value) === String(shown));
    return (
      <select className={styles.cellInput} aria-label={label} value={at < 0 ? '' : String(at)} disabled={!enabled} onDoubleClick={stop}
        onChange={(e) => { const o = options[Number(e.target.value)]; if (o) commit(o.value); }}>
        {at < 0 ? <option value="">{String(shown)}</option> : null}
        {options.map((o, i) => <option key={`${o.value}-${i}`} value={String(i)}>{o.label}</option>)}
      </select>
    );
  }
  const typed = () => {
    if (draft === null) return;
    if (kind !== 'number') { commit(String(draft)); return; }
    const n = draft === '' ? null : Number(draft);
    if (n !== null && !Number.isFinite(n)) setDraft(null); else commit(n);
  };
  return (
    <input className={styles.cellInput} type={kind === 'number' ? 'number' : 'text'} aria-label={label} value={shown} disabled={!enabled}
      onDoubleClick={stop} onChange={(e) => setDraft(e.target.value)} onBlur={typed}
      onKeyDown={(e) => {
        if (e.key === 'Enter') typed();
        if (e.key === 'Escape' && draft !== null) { e.stopPropagation(); setDraft(null); }
      }} />
  );
}
