// coreApi.ui.TagPicker: pick tags from core's shared list (and add a new one).
//   <coreApi.ui.TagPicker value={[3, 7]} onChange={(ids, tags) => ...} label="Tags" canAdd disabled={false} />
// value is a list of tag ids (the module keeps them); an id whose tag was deleted shows nothing.
import React, { useCallback, useEffect, useId, useState } from 'react';
import api from '../api/client';
import { button, field, labelStyle, serverMessage } from './plainStyles';

export default function TagPicker({ value = [], onChange, label = 'Tags', canAdd = true, disabled = false }) {
    const [tags, setTags] = useState(null);
    const [typed, setTyped] = useState('');
    const [error, setError] = useState('');
    const id = useId();

    const load = useCallback(async () => {
        try {
            const res = await api.get('/tags');
            setTags(res.data || []);
        } catch (err) {
            setError(serverMessage(err, 'The tags could not be read'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const known = tags || [];
    const chosen = value.map((v) => known.find((t) => t.id === v)).filter(Boolean);
    const match = known.find((t) => t.name.toLowerCase() === typed.trim().toLowerCase());
    const pick = (tag, list = known) => {
        setTyped('');
        setError('');
        if (value.includes(tag.id)) return;
        const ids = [...value, tag.id];
        onChange(ids, ids.map((v) => list.find((t) => t.id === v)).filter(Boolean));
    };
    const drop = (tagId) => {
        const ids = value.filter((v) => v !== tagId);
        onChange(ids, ids.map((v) => known.find((t) => t.id === v)).filter(Boolean));
    };
    const add = async () => {
        if (!typed.trim()) return;
        if (match) { pick(match); return; }
        if (!canAdd) { setError('There is no such tag'); return; }
        try {
            const res = await api.post('/tags', { name: typed });
            const list = [...known, res.data];
            setTags(list);
            pick(res.data, list);
        } catch (err) {
            setError(serverMessage(err, 'The tag could not be added'));
            load();
        }
    };

    return (
        <div>
            {label && <label htmlFor={id} style={labelStyle}>{label}</label>}
            {chosen.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
                    {chosen.map((tag) => (
                        <span key={tag.id} style={{ border: '1px solid var(--line)', borderRadius: '12px', padding: '2px 10px', fontSize: '13px' }}>
                            {tag.name}
                            {!disabled && (
                                <button type="button" aria-label={`Remove ${tag.name}`} onClick={() => drop(tag.id)}
                                    style={{ border: 0, background: 'transparent', color: 'inherit', cursor: 'pointer', marginLeft: '4px' }}>×</button>
                            )}
                        </span>
                    ))}
                </div>
            )}
            {!disabled && (
                <div style={{ display: 'flex', gap: '6px' }}>
                    <input id={id} list={`${id}-tags`} style={field} value={typed} disabled={!tags}
                        placeholder={canAdd ? 'Pick a tag or type a new one' : 'Pick a tag'}
                        onChange={(e) => setTyped(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
                    <datalist id={`${id}-tags`}>
                        {known.filter((t) => !value.includes(t.id)).map((t) => <option key={t.id} value={t.name} />)}
                    </datalist>
                    <button type="button" style={button} onClick={add} disabled={!typed.trim()}>Add</button>
                </div>
            )}
            {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginTop: '4px' }}>{error}</div>}
        </div>
    );
}
