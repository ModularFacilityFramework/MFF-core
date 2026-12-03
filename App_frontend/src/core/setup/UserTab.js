import React from 'react';
import UsersManagement from './UsersManagement';
import GroupsTab from './GroupsTab';
import UsersGroupsStats from './UsersGroupsStats';
import { usePageState } from '../hooks/usePageState';

function UserTab({ userData }) {
    // Remembered per user (pageState.js)
    const [activeUserTab, setActiveUserTab] = usePageState('core.users.tab', 'users', ['users', 'groups', 'stats']);

    return (
        <div>
            {/* Tab Navigation */}
            <div style={{
                display: 'flex',
                borderBottom: '1px solid var(--line)',
                marginBottom: '20px',
                backgroundColor: 'var(--surface-alt)'
            }}>
                <div 
                    onClick={() => setActiveUserTab('users')}
                    style={{ 
                        padding: '10px 20px', 
                        cursor: 'pointer',
                        backgroundColor: activeUserTab === 'users' ? '#ffffff' : 'transparent',
                        fontWeight: activeUserTab === 'users' ? 'bold' : 'normal',
                        border: activeUserTab === 'users' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeUserTab === 'users' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    Users
                </div>
                <div 
                    onClick={() => setActiveUserTab('groups')}
                    style={{ 
                        padding: '10px 20px', 
                        cursor: 'pointer',
                        backgroundColor: activeUserTab === 'groups' ? '#ffffff' : 'transparent',
                        fontWeight: activeUserTab === 'groups' ? 'bold' : 'normal',
                        border: activeUserTab === 'groups' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeUserTab === 'groups' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    Groups
                </div>
                <div 
                    onClick={() => setActiveUserTab('stats')}
                    style={{ 
                        padding: '10px 20px', 
                        cursor: 'pointer',
                        backgroundColor: activeUserTab === 'stats' ? '#ffffff' : 'transparent',
                        fontWeight: activeUserTab === 'stats' ? 'bold' : 'normal',
                        border: activeUserTab === 'stats' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeUserTab === 'stats' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    Statistics
                </div>
            </div>

            {/* Tab Content */}
            <div style={{ backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '0 0 4px 4px' }}>
                {activeUserTab === 'users' && (
                    <UsersManagement userData={userData} />
                )}

                {activeUserTab === 'groups' && (
                    <GroupsTab userData={userData} />
                )}

                {activeUserTab === 'stats' && (
                    <UsersGroupsStats />
                )}
            </div>
        </div>
    );
}

export default UserTab;
