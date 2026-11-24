// coreApi.ui.JobPositionPicker: choose one of core's job positions (PhD student, Postdoc, PI, ...), by id. A user has
// exactly one job position (or none).  <coreApi.ui.JobPositionPicker value={id} onChange={(id, position) => ...} />
// position = { id, name }
import React, { useEffect, useState } from 'react';
import api from '../api/client';
import ListPicker from './ListPicker';

export default function JobPositionPicker({ value, onChange, label = 'Job position', placeholder = 'Choose a job position', disabled, allowEmpty = true }) {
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
    return <ListPicker items={items} value={value} onChange={change} label={label} placeholder={placeholder} disabled={disabled} allowEmpty={allowEmpty} loading={loading} error={error} />;
}
