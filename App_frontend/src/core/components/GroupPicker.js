// coreApi.ui.GroupPicker: choose one of core's groups (non-archived only), by id. A user has exactly one group (or none).
//   <coreApi.ui.GroupPicker value={groupId} onChange={(id, group) => ...} label="Group" />   group = { id, label }
// allowFreeText + text + onTextChange(text): the last option "Other (type a name)" shows a text box for a group that is not in the
// app; picking a core group clears the text, choosing "Other" reports onChange(null, null). Typed text is never validated.
import React, { useEffect, useState } from 'react';
import api from '../api/client';
import ListPicker from './ListPicker';

export default function GroupPicker({ value, onChange, label = 'Group', placeholder = 'Choose a group', disabled, allowEmpty = true, allowFreeText = false, text, onTextChange, textPlaceholder }) {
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
    return <ListPicker items={items} value={value} onChange={onChange} label={label} placeholder={placeholder} disabled={disabled} allowEmpty={allowEmpty} loading={loading} error={error} allowFreeText={allowFreeText} text={text} onTextChange={onTextChange} textPlaceholder={textPlaceholder} />;
}
