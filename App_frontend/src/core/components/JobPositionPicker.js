// coreApi.ui.JobPositionPicker: choose one of core's job positions (PhD student, Postdoc, PI, ...), by id. A user has
// exactly one job position (or none).  <coreApi.ui.JobPositionPicker value={id} onChange={(id, position) => ...} />
// position = { id, name }
// allowFreeText + text + onTextChange(text): the last option "Other (type a name)" shows a text box for a position that is not in
// core's list; picking a core position clears the text, choosing "Other" reports onChange(null, null). Never validated.
import React, { useEffect, useState } from 'react';
import api from '../api/client';
import ListPicker from './ListPicker';

export default function JobPositionPicker({ value, onChange, label = 'Job position', placeholder = 'Choose a job position', disabled, allowEmpty = true, allowFreeText = false, text, onTextChange, textPlaceholder }) {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    useEffect(() => {
        let cancelled = false;
        api.get('/directory/job-positions')
            .then((res) => { if (!cancelled) { setItems((res.data.jobPositions || []).map((p) => ({ id: p.id, label: p.name, name: p.name }))); setError(''); } })
            .catch(() => { if (!cancelled) setError('Could not load job positions.'); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, []);
    const change = (id, item) => onChange && onChange(id, item ? { id: item.id, name: item.name } : null);
    return <ListPicker items={items} value={value} onChange={change} label={label} placeholder={placeholder} disabled={disabled} allowEmpty={allowEmpty} loading={loading} error={error} allowFreeText={allowFreeText} text={text} onTextChange={onTextChange} textPlaceholder={textPlaceholder} />;
}
