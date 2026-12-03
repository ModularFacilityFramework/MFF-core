// A plain select over a fixed list of core's own values. Used by GroupPicker and JobPositionPicker so every module
// offers groups / job positions the same way. With allowFreeText the last option is "Other (type a name)": choosing it
// shows a text box for something that is not in the app; the picker never validates that text.
//   value / onChange(id|null, item|null)         the id of a core value
//   allowFreeText, text, onTextChange(text)      the typed name (no id); picking a core value clears it
import React, { useState } from 'react';

const OTHER = '__other__';

export default function ListPicker({ items, value, onChange, label, placeholder, disabled, allowEmpty = true, loading, error, allowFreeText = false, text, onTextChange, textPlaceholder = 'Type a name' }) {
    const has = value !== null && value !== undefined && value !== '';
    const known = has && items.some((i) => String(i.id) === String(value));
    const [localText, setLocalText] = useState('');
    const typed = text !== undefined ? text : localText;
    const [typing, setTyping] = useState(false);
    const showText = allowFreeText && !has && (typing || !!typed);
    const setText = (t) => { if (text === undefined) setLocalText(t); if (onTextChange) onTextChange(t); };

    const selectValue = has ? String(value) : (showText ? OTHER : '');
    return (
        <label style={{ display: 'inline-block', fontSize: '13px' }}>
            {label && <span style={{ display: 'block', marginBottom: '4px' }}>{label}</span>}
            <select value={selectValue} disabled={disabled || loading} aria-label={label || placeholder}
                onChange={(e) => {
                    const v = e.target.value;
                    if (v === OTHER) {
                        setTyping(true);
                        if (has && onChange) onChange(null, null);
                        return;
                    }
                    setTyping(false);
                    if (allowFreeText && typed) setText('');
                    const id = v === '' ? null : Number(v);
                    if (onChange) onChange(id, id === null ? null : items.find((i) => i.id === id) || null);
                }}
                style={{ padding: '6px', minWidth: '220px' }}>
                {allowEmpty && <option value="">{loading ? 'Loading...' : (placeholder || 'None')}</option>}
                {has && !known && <option value={String(value)}>{`(not available: ${value})`}</option>}
                {items.map((i) => <option key={i.id} value={String(i.id)}>{i.label}</option>)}
                {allowFreeText && <option value={OTHER}>Other (type a name)</option>}
            </select>
            {showText && (
                <input type="text" value={typed} disabled={disabled} onChange={(e) => setText(e.target.value)} placeholder={textPlaceholder}
                    aria-label={`${label || placeholder || 'Name'} (typed name)`} style={{ display: 'block', marginTop: '6px', padding: '6px', minWidth: '220px', boxSizing: 'border-box' }} />
            )}
            {error && <span role="alert" style={{ display: 'block', color: 'var(--danger)', fontSize: '12px' }}>{error}</span>}
        </label>
    );
}
