import React, { useEffect, useMemo, useState } from 'react';
import api from '../api/client';
import PeopleBoxes from './PeopleBoxes';

// Choose which equipment groups use ONE piece of equipment, in the boxes of names (coreApi.ui.EquipmentGroupBoxes): the
// groups that use it on the left, the others on the right; click or drag a group across. It lists the groups itself (core's
// Equipment groups, archived ones left out unless they are already in), and changes nothing on the server: the form keeps
// the ids and sends them on Save with the server's coreApi.equipment.setGroupsUsing(equipmentId, groupIds, by).
//   value     [group id, ...] the groups in the left box (start with the ids of coreApi.equipment.groupsUsing(id))
//   onChange  (ids) => ... the new list of ids
//   disabled  shows the boxes, nothing moves
//   title, outTitle   the box titles (defaults "Groups that use this equipment" / "Other equipment groups")
export default function EquipmentGroupBoxes({ value, onChange, disabled, title = 'Groups that use this equipment', outTitle = 'Other equipment groups' }) {
    const [state, setState] = useState({ groups: [], error: '' });
    useEffect(() => {
        let alive = true;
        api.get('/equipment-groups')
            .then((res) => { if (alive) setState({ groups: res.data.groups || [], error: '' }); })
            .catch((err) => { if (alive) setState({ groups: [], error: err.response?.data?.message || 'The equipment groups could not be loaded.' }); });
        return () => { alive = false; };
    }, []);
    const ids = useMemo(() => (Array.isArray(value) ? value.map(Number) : []), [value]);
    const choices = useMemo(() => state.groups.filter((g) => !g.archived || ids.includes(g.id))
        .map((g) => ({ type: 'equipment', id: g.id, name: g.equipmentName ? `${g.name} (${g.equipmentName})` : g.name })), [state.groups, ids]);
    const inBox = ids.map((id) => {
        const found = choices.find((c) => c.id === id);
        return { type: 'equipment', id, label: found ? found.name : `Group ${id}` };
    });
    return (
        <>
            <PeopleBoxes boxes={[{ key: 'in', title, empty: 'No group uses this equipment.' }]} outTitle={outTitle} choices={choices}
                value={{ in: inBox }} disabled={disabled}
                onChange={(next) => onChange(next.in.map((g) => Number(g.id)))} />
            {state.error && <div className="mff-error" role="alert">{state.error}</div>}
        </>
    );
}
