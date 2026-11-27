// The sorted rows of one table, with the chosen column and direction remembered per user (usePageState).
//
//   const table = useSortedRows(items, {
//       name: (i) => i.name,
//       size: { value: (i) => i.bytes, type: 'number' },
//       added: { value: (i) => i.created_at, type: 'date' },      // give the raw value, not the formatted text
//   }, { rememberAs: 'mymodule.items' });
//   <th>  ->  <SortHeader table={table} column="name">Name</SortHeader>
//   rows  ->  table.rows.map(...)
//
// rememberAs: 'moduleId.page.table' (unique per table; ".sort" is added). Without it the sort is not remembered.
// defaultSort: { column, direction } or null (the order the rows come in).
// Clicking the active button again goes back to the default. A remembered column that no longer exists (or is hidden
// just now) falls back to the default without an error, and is not forgotten.
import { useCallback, useState } from 'react';
import { usePageState } from '../hooks/usePageState';
import { columnDefinition, sortRows } from './naturalSort';

export function useSortedRows(rows, columns, { rememberAs, defaultSort = null } = {}) {
    const isValid = (saved) => saved === null || (!!saved && typeof saved === 'object'
        && (saved.direction === 'asc' || saved.direction === 'desc') && !!columnDefinition(columns, saved.column));
    const [saved, setSaved, resetSaved] = usePageState(rememberAs ? `${rememberAs}.sort` : 'core.table.unremembered.sort', defaultSort, isValid);
    const [local, setLocal] = useState(defaultSort);
    const sort = rememberAs ? saved : local;

    const active = !!sort && !!columnDefinition(columns, sort.column);
    const toggle = useCallback((column, direction) => {
        const same = active && sort.column === column && sort.direction === direction;
        if (!rememberAs) setLocal(same ? defaultSort : { column, direction });
        else if (same) resetSaved();
        else setSaved({ column, direction });
    }, [active, sort, rememberAs, defaultSort, resetSaved, setSaved]);

    return { rows: sortRows(rows, columns, sort), sort: active ? sort : null, columns, toggle };
}

export default useSortedRows;
