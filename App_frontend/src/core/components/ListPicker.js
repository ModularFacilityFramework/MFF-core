// A plain select over a fixed list of core's own values - no free text, no datalist. Used by GroupPicker and
// JobPositionPicker so every module offers groups / job positions the same way.
import React from 'react';

export default function ListPicker({ items, value, onChange, label, placeholder, disabled, allowEmpty = true, loading, error }) {
    const has = value !== null && value !== undefined && value !== '';
    const known = has && items.some((i) => String(i.id) === String(value));
    return (
        <label style={{ display: 'inline-block', fontSize: '13px' }}>
            {label && <span style={{ display: 'block', marginBottom: '4px' }}>{label}</span>}
            <select value={has ? String(value) : ''} disabled={disabled || loading} aria-label={label || placeholder}
                onChange={(e) => {
                    const id = e.target.value === '' ? null : Number(e.target.value);
                    if (onChange) onChange(id, id === null ? null : items.find((i) => i.id === id) || null);
                }}
                style={{ padding: '6px', minWidth: '220px' }}>
                {allowEmpty && <option value="">{loading ? 'Loading...' : (placeholder || 'None')}</option>}
                {has && !known && <option value={String(value)}>{`(not available: ${value})`}</option>}
                {items.map((i) => <option key={i.id} value={String(i.id)}>{i.label}</option>)}
            </select>
            {error && <span role="alert" style={{ display: 'block', color: '#dc3545', fontSize: '12px' }}>{error}</span>}
        </label>
    );
}
