import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { buildFileUrl } from '../api/client';
import { getMenuPages } from '../moduleSlots';
import styles from '../styles/Sidebar.module.css';

// Guard against 'undefined'/'null' string values stored in localStorage
const normalizePath = (val) => {
    if (!val) return '';
    const s = String(val).trim();
    if (!s || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'null') return '';
    return s;
};

function Sidebar({ userData, isDeveloper, activeModules, viewAsRole, setViewAsRole, viewAsUser, setViewAsUser, availableRoles, allUsers }) {
    const navigate = useNavigate();
    const location = useLocation();

    const menuPages = getMenuPages().filter(page =>
        activeModules.some(m => m.id === page.moduleId)
    );

    const navEntries = [
        { key: 'dashboard', label: '🏠 Dashboard', path: '/dashboard' },
        ...menuPages.map(page => ({ key: page.key, label: page.label, path: page.path })),
    ];

    return (
        <div style={{
            width: '250px',
            padding: '20px',
            borderRight: '1px solid #ddd',
            backgroundColor: '#f8f9fa'
        }}>
            <div style={{ textAlign: 'center', marginBottom: '20px' }}>
                {/* User Image */}
                {buildFileUrl(normalizePath(localStorage.getItem('userImage'))) ? (
                    <img
                        src={buildFileUrl(normalizePath(localStorage.getItem('userImage')))}
                        alt="User Profile"
                        style={{
                            width: '80px',
                            height: '80px',
                            borderRadius: '50%',
                            objectFit: 'cover',
                            margin: '0 auto 10px',
                            border: '3px solid #007bff'
                        }}
                        onError={(e) => {
                            console.error('User image failed to load');
                            // Fallback to initials if image fails to load
                            e.target.style.display = 'none';
                            e.target.nextSibling.style.display = 'flex';
                        }}
                    />
                ) : null}
                <div style={{
                    width: '80px',
                    height: '80px',
                    borderRadius: '50%',
                    backgroundColor: '#007bff',
                    color: 'white',
                    display: localStorage.getItem('userImage') ? 'none' : 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '24px',
                    margin: '0 auto 10px'
                }}>
                    {userData?.user?.first_name ? userData.user.first_name.charAt(0) : ''}
                    {userData?.user?.last_name ? userData.user.last_name.charAt(0) : ''}
                </div>
                <h3>{userData?.user?.first_name || ''} {userData?.user?.last_name || ''}</h3>
                <p>{userData?.user?.email || ''}</p>
            </div>

            <ul className={styles.navList}>
                {navEntries.map(entry => {
                    const active = location.pathname === entry.path;
                    return (
                        <li key={entry.key}>
                            <button
                                type="button"
                                onClick={() => navigate(entry.path)}
                                className={`${styles.navButton} ${active ? styles.navButtonActive : ''}`}
                            >
                                {entry.label}
                            </button>
                        </li>
                    );
                })}
            </ul>

            {isDeveloper && (
                <div>
                    <h4>Roles:</h4>
                    <ul style={{ listStyleType: 'none', padding: 0 }}>
                        {(Array.isArray(userData?.roles) ? userData.roles : []).map((role, index) => (
                            <li key={index} style={{
                                backgroundColor: '#e9ecef',
                                padding: '8px 12px',
                                borderRadius: '4px',
                                marginBottom: '8px'
                            }}>
                                {typeof role === 'string' ? role : role.role}
                                {typeof role !== 'string' && role.facility_name &&
                                    <span style={{ fontSize: '0.8em', display: 'block' }}>
                                        {role.facility_name}
                                    </span>
                                }
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {/* Developer Mode Controls */}
            {isDeveloper && (
                <div style={{ marginTop: '20px', padding: '15px', backgroundColor: '#fff3cd', borderRadius: '4px', border: '1px solid #ffc107' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '10px', fontSize: '14px', color: '#856404' }}>👨‍💻 Developer Mode</h4>

                    {/* View as Role */}
                    <div style={{ marginBottom: '15px' }}>
                        <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold', color: '#856404' }}>
                            View as Role:
                        </label>
                        <select
                            value={viewAsRole}
                            onChange={(e) => setViewAsRole(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '6px',
                                borderRadius: '4px',
                                border: '1px solid #ffc107',
                                fontSize: '12px'
                            }}
                        >
                            <option value="">-- Current User --</option>
                            {availableRoles.map(role => (
                                <option key={role} value={role}>{role}</option>
                            ))}
                        </select>
                        {viewAsRole && (
                            <div style={{ fontSize: '11px', color: '#856404', marginTop: '5px' }}>
                                ℹ️ Viewing as: <strong>{viewAsRole}</strong>
                            </div>
                        )}
                    </div>

                    {/* View as User */}
                    <div style={{ marginBottom: '10px' }}>
                        <label style={{ display: 'block', marginBottom: '5px', fontSize: '12px', fontWeight: 'bold', color: '#856404' }}>
                            View as User:
                        </label>
                        <select
                            value={viewAsUser}
                            onChange={(e) => setViewAsUser(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '6px',
                                borderRadius: '4px',
                                border: '1px solid #ffc107',
                                fontSize: '12px'
                            }}
                        >
                            <option value="">-- Current User --</option>
                            {Array.isArray(allUsers) && allUsers.map(user => (
                                <option key={user.id} value={user.id}>
                                    {user.first_name} {user.last_name} ({user.email})
                                </option>
                            ))}
                        </select>
                        {viewAsUser && Array.isArray(allUsers) && (
                            <div style={{ fontSize: '11px', color: '#856404', marginTop: '5px' }}>
                                ℹ️ Viewing as: <strong>{allUsers.find(u => u.id === parseInt(viewAsUser))?.email}</strong>
                            </div>
                        )}
                    </div>

                    {(viewAsRole || viewAsUser) && (
                        <button
                            onClick={() => {
                                setViewAsRole('');
                                setViewAsUser('');
                            }}
                            style={{
                                width: '100%',
                                padding: '6px',
                                backgroundColor: '#dc3545',
                                color: 'white',
                                border: 'none',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '11px',
                                marginTop: '5px'
                            }}
                        >
                            Reset View
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}

export default Sidebar;
