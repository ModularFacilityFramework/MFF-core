import React, { useCallback, useRef } from 'react';
import { usePageState } from '../hooks/usePageState';
import api from '../api/client';
import DrillDownPie from '../components/charts/DrillDownPie';
import { fetchSlices } from '../components/charts/chartData';

// Users & Groups statistics: members per group (left) and active users by job position (right). Clicking a group
// slice filters the job-positions pie to that group; clicking it again or Reset shows everyone. Both pies are the
// shared DrillDownPie (components/charts) fed by the two /reports endpoints - the same component any module uses.
function UsersGroupsStats() {
    // the selected group slice, or null - remembered per user (pageState.js); a group that is gone is dropped quietly
    const [group, setGroup] = usePageState('core.users.stats.group', null);
    const groupRef = useRef(group);
    groupRef.current = group;

    const loadGroups = useCallback(async () => {
        const slices = await fetchSlices(api, '/reports/groups-distribution');
        const saved = groupRef.current;
        if (saved && Array.isArray(slices) && !slices.some((sl) => sl.key === saved.key)) setGroup(null);
        return slices;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // "No group" has no id: the endpoint takes groupId=0 for it.
    const groupId = group === null ? null : (typeof group.key === 'number' ? group.key : 0);
    const loadRoles = useCallback(
        () => fetchSlices(api, '/reports/job-roles-distribution', groupId === null ? undefined : { groupId }),
        [groupId]
    );

    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '24px', justifyContent: 'center' }} data-testid="users-groups-stats">
            <div style={{ flex: '1 1 340px', maxWidth: '480px' }}>
                <DrillDownPie
                    testId="groups-pie"
                    title="Groups Distribution"
                    loadData={loadGroups}
                    selectedKey={group ? group.key : null}
                    onSelect={setGroup}
                    valueFormatter={(v) => `${v} member${v === 1 ? '' : 's'}`}
                    emptyText="No users yet"
                />
            </div>
            <div style={{ flex: '1 1 340px', maxWidth: '480px' }}>
                <DrillDownPie
                    testId="roles-pie"
                    title={group ? `Job Roles Distribution - ${group.name}` : 'Job Roles Distribution'}
                    loadData={loadRoles}
                    reloadKey={groupId === null ? 'all' : groupId}
                    valueFormatter={(v) => `${v} user${v === 1 ? '' : 's'}`}
                    emptyText="No active users"
                />
            </div>
        </div>
    );
}

export default UsersGroupsStats;
