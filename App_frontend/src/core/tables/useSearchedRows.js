// The rows of a list that match what the user typed in core's search box, with the text remembered per user.
//
//   const search = useSearchedRows(items, { rememberAs: 'mymodule.items' });          // text kept as 'mymodule.items.search'
//   <ui.SearchBox search={search} placeholder="Search items" />                        // above the table
//   const table = useSortedRows(search.rows, columns, { rememberAs: 'mymodule.items' });   // sort what is left
//
// A row matches when EVERY word typed is found in it (any order, capitals and accents ignored). By default the row's
// own values are searched (text, numbers; one level into objects and lists). Dates are searched as shown
// (dd/MM/yyyy) and as stored. Options:
//   fields: ['name', 'owner.name', (row) => text]   only these (a key, a dotted path or a function giving text)
//   text:   (row) => 'text to search'               replaces everything above
// Returns { rows, query, setQuery, searching, total } - rows is the same array when nothing is typed.
import { useMemo } from 'react';
import { usePageState } from '../hooks/usePageState';
import { formatDate, formatDateTime } from '../dates';

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const ISO = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2})?/;

function addValue(out, v, depth) {
    if (v === null || v === undefined || typeof v === 'boolean') return;
    if (typeof v === 'string') {
        out.push(v);
        if (ISO.test(v)) out.push(formatDateTime(v), formatDate(v));
    } else if (typeof v === 'number') out.push(String(v));
    else if (v instanceof Date) out.push(formatDateTime(v));
    else if (depth < 2 && typeof v === 'object') Object.values(v).forEach((x) => addValue(out, x, depth + 1));
}

function path(row, key) {
    return String(key).split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), row);
}

export function rowText(row, { fields, text } = {}) {
    if (typeof text === 'function') return fold(text(row) ?? '');
    const out = [];
    if (Array.isArray(fields)) fields.forEach((f) => addValue(out, typeof f === 'function' ? f(row) : path(row, f), 1));
    else addValue(out, row, 0);
    return fold(out.join(' '));
}

export function filterRows(rows, query, options) {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return rows;
    return rows.filter((r) => { const t = rowText(r, options); return words.every((w) => t.includes(w)); });
}

export function useSearchedRows(rows, { rememberAs, fields, text } = {}) {
    const [saved, setSaved] = usePageState(rememberAs ? `${rememberAs}.search` : 'core.table.unremembered.search', '', (v) => typeof v === 'string');
    const query = rememberAs ? saved : '';
    const list = Array.isArray(rows) ? rows : [];
    const found = useMemo(() => filterRows(list, query, { fields, text }), [list, query, fields, text]); // eslint-disable-line react-hooks/exhaustive-deps
    return { rows: found, query, setQuery: setSaved, searching: query.trim() !== '', total: list.length };
}

export default useSearchedRows;
