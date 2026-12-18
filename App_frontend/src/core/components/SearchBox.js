import React from 'react';

// THE search box of MFF (coreApi.ui.SearchBox): above every list or table longer than a screen. It filters as you type.
// Use it with the hook (the text is then kept per user):
//     const search = coreApi.useSearchedRows(items, { rememberAs: 'mymodule.items' });
//     <ui.SearchBox search={search} placeholder="Search items" />   ...   search.rows.map(...)
// A × button empties it. Or on its own, with your own text: <ui.SearchBox value={text} onChange={setText} />.
//   search       what useSearchedRows gave (then value and onChange are not needed)
//   value, onChange   the text and (text) => ... when there is no `search`
//   placeholder  default "Search"; label: the name for screen readers (default the placeholder)
//   shown        how many rows are left, as "3 of 20" (given by `search`; pass `count` and `total` with value/onChange)
export default function SearchBox({ search, value, onChange, placeholder = 'Search', label, count, total }) {
    const text = search ? search.query : value || '';
    const set = search ? search.setQuery : onChange;
    const left = search ? search.rows.length : count;
    const all = search ? search.total : total;
    const searching = String(text).trim() !== '';
    return (
        <div className="mff-search">
            <input className="mff-input mff-search-input" type="search" value={text} placeholder={placeholder} aria-label={label || placeholder}
                onChange={(e) => set(e.target.value)} />
            {searching && <button type="button" className="mff-btn mff-btn-small" aria-label="Clear search" onClick={() => set('')}>×</button>}
            {searching && left !== undefined && all !== undefined && <span className="mff-muted mff-search-count" role="status">{left} of {all}</span>}
        </div>
    );
}
