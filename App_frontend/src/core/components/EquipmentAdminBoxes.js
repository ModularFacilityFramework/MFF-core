import React, { useMemo } from 'react';
import PeopleBoxes from './PeopleBoxes';

// Choose who ADMINISTERS one piece of equipment, in the boxes of names (coreApi.ui.EquipmentAdminBoxes): people and groups that
// administer it on the left, everyone else on the right; click or drag a name across. It lists the people and groups itself
// and changes nothing on the server: the form keeps the ids and sends them on Save with the server's
// coreApi.equipment.setAdmins(equipmentId, { userIds, groupIds }, by). Start from coreApi.equipment.adminsOf(equipmentId).
//   value     { userIds: [..], groupIds: [..] }
//   onChange  ({ userIds, groupIds }) => ...
//   disabled  shows the boxes, nothing moves
//   title, outTitle   the box titles (defaults "Administrators of this equipment" / "Not administrators")
export default function EquipmentAdminBoxes({ value, onChange, disabled, title = 'Administrators of this equipment', outTitle = 'Not administrators' }) {
    const userIds = useMemo(() => ((value && value.userIds) || []).map(Number), [value]);
    const groupIds = useMemo(() => ((value && value.groupIds) || []).map(Number), [value]);
    const inBox = [
        ...userIds.map((id) => ({ type: 'user', id, label: `Person ${id}` })),
        ...groupIds.map((id) => ({ type: 'group', id, label: `Group ${id}` }))
    ];
    return (
        <PeopleBoxes boxes={[{ key: 'in', title, empty: 'Nobody administers this equipment.' }]} outTitle={outTitle} groups
            value={{ in: inBox }} disabled={disabled}
            onChange={(next) => onChange({
                userIds: next.in.filter((x) => x.type === 'user').map((x) => Number(x.id)),
                groupIds: next.in.filter((x) => x.type === 'group').map((x) => Number(x.id))
            })} />
    );
}
