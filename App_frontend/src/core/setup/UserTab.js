import React from 'react';
import UsersManagement from './UsersManagement';
import GroupsTab from './GroupsTab';
import EquipmentGroups from './EquipmentGroups';
import RoomsTab from './RoomsTab';
import ResourcesTab from './ResourcesTab';
import UsersGroupsStats from './UsersGroupsStats';
import { usePageState } from '../hooks/usePageState';
import { useRoles } from '../hooks/useRoles';

const tabStyle = (on) => ({
    padding: '10px 20px',
    cursor: 'pointer',
    backgroundColor: on ? 'var(--surface)' : 'transparent',
    fontWeight: on ? 'bold' : 'normal',
    border: on ? '1px solid var(--line)' : 'none',
    borderBottom: on ? 'none' : '1px solid var(--line)'
});

function UserTab({ userData }) {
    // Resources: developer and administrator only (the server refuses anyone else)
    const { hasAnyRole } = useRoles(userData);
    const mayGive = hasAnyRole(['developer', 'administrator']);
    const mayChangeGroups = hasAnyRole(['developer', 'administrator', 'facility_manager']);
    const tabs = [['users', 'Users'], ['groups', 'Groups'], ['equipment', 'Equipment groups'], ['rooms', 'Rooms'], ...(mayGive ? [['resources', 'Resources']] : []), ['stats', 'Statistics']];
    // Remembered per user (pageState.js)
    const [activeUserTab, setActiveUserTab] = usePageState('core.users.tab', 'users', tabs.map(([key]) => key));

    return (
        <div>
            {/* Tab Navigation */}
            <div style={{
                display: 'flex',
                borderBottom: '1px solid var(--line)',
                marginBottom: '20px',
                backgroundColor: 'var(--surface-alt)'
            }}>
                {tabs.map(([key, label]) => (
                    <div key={key} onClick={() => setActiveUserTab(key)} style={tabStyle(activeUserTab === key)}>
                        {label}
                    </div>
                ))}
            </div>

            {/* Tab Content */}
            <div style={{ backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '0 0 4px 4px' }}>
                {activeUserTab === 'users' && (
                    <UsersManagement userData={userData} />
                )}

                {activeUserTab === 'groups' && (
                    <GroupsTab userData={userData} />
                )}

                {activeUserTab === 'equipment' && (
                    <EquipmentGroups mayChange={mayChangeGroups} />
                )}

                {activeUserTab === 'rooms' && <RoomsTab mayChange={mayChangeGroups} />}

                {activeUserTab === 'resources' && <ResourcesTab />}

                {activeUserTab === 'stats' && (
                    <UsersGroupsStats />
                )}
            </div>
        </div>
    );
}

export default UserTab;
