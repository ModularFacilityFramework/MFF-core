// coreApi.ui.GroupPicker: choose one of core's groups (non-archived only), by id. A user has exactly one group (or none).
//   <coreApi.ui.GroupPicker value={groupId} onChange={(id, group) => ...} label="Group" />   group = { id, label }
import React, { useEffect, useState } from 'react';
import api from '../api/client';
import ListPicker from './ListPicker';

export default function GroupPicker({ value, onChange, label = 'Group', placeholder = 'Choose a group', disabled, allowEmpty = true }) {
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    useEffect(() => {
        let cancelled = false;
        api.get('/directory/groups')
            .then((res) => { if (!cancelled) { setItems(res.data.groups || []); setError(''); } })
            .catch(() => { if (!cancelled) setError('Could not load groups.'); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, []);
    return <ListPicker items={items} value={value} onChange={onChange} label={label} placeholder={placeholder} disabled={disabled} allowEmpty={allowEmpty} loading={loading} error={error} />;
}
