// A column header (<th>) with two buttons: sort ascending and sort descending. `table` is what useSortedRows returned.
//   <SortHeader table={table} column="name" style={cell}>Name</SortHeader>
// Everything else (style, className, colSpan ...) goes to the <th>. `label` names the column for screen readers when
// the content is not plain text. A column the table has no sort definition for renders as a plain header.
import React from 'react';
import { columnDefinition } from './naturalSort';

const BUTTONS = [['asc', '▲', 'ascending'], ['desc', '▼', 'descending']];

const buttonStyle = (on) => ({
    border: '1px solid', borderColor: on ? 'var(--brand)' : 'transparent', borderRadius: '3px',
    background: on ? 'var(--brand)' : 'transparent', color: on ? 'var(--on-chrome)' : 'inherit', opacity: on ? 1 : 0.4,
    cursor: 'pointer', padding: '0 3px', margin: 0, fontSize: '9px', lineHeight: '14px', minWidth: 0, width: 'auto'
});

export function SortHeader({ table, column, label, children, ...thProps }) {
    const name = label || (typeof children === 'string' ? children : column);
    if (!table || !columnDefinition(table.columns, column)) return <th {...thProps}>{children}</th>;
    const direction = table.sort && table.sort.column === column ? table.sort.direction : null;
    return (
        <th {...thProps} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                <span>{children}</span>
                <span style={{ display: 'inline-flex', gap: '1px', whiteSpace: 'nowrap' }}>
                    {BUTTONS.map(([value, arrow, word]) => (
                        <button key={value} type="button" style={buttonStyle(direction === value)} aria-pressed={direction === value}
                            aria-label={`Sort by ${name}, ${word}`} title={`Sort by ${name}, ${word}${direction === value ? ' (click again for the usual order)' : ''}`}
                            onClick={(event) => { event.stopPropagation(); table.toggle(column, value); }}>
                            {arrow}
                        </button>
                    ))}
                </span>
            </span>
        </th>
    );
}

export default SortHeader;
