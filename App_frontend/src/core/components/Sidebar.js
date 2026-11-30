import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import api, { buildFileUrl } from '../api/client';
import { menuEntries } from '../moduleSlots';
import { nsKey } from '../config/storageKeys';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import { useActiveDashboardTab, effectiveDashboardTab, isNavEntryActive } from '../dashboardTabState';
import styles from '../styles/Sidebar.module.css';

// A menu page's onSelect (moduleSlots.js). Called synchronously from the click, never awaited, and whatever it
// does wrong is logged: the module's mistake must not stop the page from opening.
const runOnSelect = ({ moduleId, onSelect }) => {
    if (!onSelect) return;
    const failed = (err) => console.error(`Module '${moduleId}': the onSelect of its menu page failed`, err);
    try {
        const result = onSelect();
        if (result && typeof result.then === 'function') result.then(undefined, failed);
    } catch (err) {
        failed(err);
    }
};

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

    // This viewer's own profile picture - lazy-initialized from localStorage (already a
    // built URL) only so there's something to paint before the fetch below resolves; the
    // fetch is what makes it show up even when this is the first page this session has
    // rendered, instead of depending on PreferencesTab having already run once to
    // populate that cache.
    // Only the stored file path is cached (never a built URL: that carries a login token that expires); the URL is
    // built from it with the current token.
    const [userImageUrl, setUserImageUrl] = useState(() => buildFileUrl(normalizePath(localStorage.getItem(nsKey('userImage')))));
    // The picture that failed to load, by URL: a new URL (fresh token, another picture) gets a fresh chance - the
    // initials stand in only for the URL that really failed.
    const [failedImageUrl, setFailedImageUrl] = useState('');
    const showImage = !!userImageUrl && userImageUrl !== failedImageUrl;

    useEffect(() => {
        let cancelled = false;
        api.get('/user-preferences')
            .then((res) => {
                if (cancelled) return;
                const path = res.data?.user_image_path;
                if (path) {
                    localStorage.setItem(nsKey('userImage'), path);
                    setUserImageUrl(buildFileUrl(path));
                } else {
                    localStorage.removeItem(nsKey('userImage'));
                    setUserImageUrl('');
                }
            })
            .catch((err) => console.error('Error loading profile picture:', err));
        return () => { cancelled = true; };
    }, []);

    // After the fixed Dashboard entry: the modules' own entries (moduleSlots.js menuEntries) - menu pages, and
    // dashboard-tab shortcuts (registerDashboardTab sidebarEntry), which open '/dashboard?tab=<key>': Dashboard.js
    // consumes that parameter on landing, so `to` (where the button goes) and `path` differ.
    const navEntries = [
        { key: 'dashboard', label: '🏠 Dashboard', path: '/dashboard', to: '/dashboard' },
        ...menuEntries(activeModules),
    ];

    // Only the entry that is really open is blue: a dashboard-tab shortcut is active only while its own tab is
    // the one shown, and "Dashboard" itself only when none of those shortcut tabs is (dashboardTabState.js).
    const activeDashboardTab = useActiveDashboardTab();
    const shownTabKey = effectiveDashboardTab(location.search, activeDashboardTab);
    const shortcutTabKeys = navEntries.filter(e => e.tabKey).map(e => e.tabKey);

    return (
        <div style={{
            width: '130px',
            padding: '10px',
            borderRight: '1px solid #ddd',
            backgroundColor: '#f8f9fa'
        }}>
            <div style={{ textAlign: 'center', marginBottom: '10px' }}>
                {/* User Image */}
                {showImage ? (
                    <img
                        src={userImageUrl}
                        alt="User Profile"
                        style={{
                            width: '40px',
                            height: '40px',
                            borderRadius: '50%',
                            objectFit: 'cover',
                            margin: '0 auto 6px',
                            border: '2px solid #007bff'
                        }}
                        onError={() => {
                            console.error('User image failed to load');
                            setFailedImageUrl(userImageUrl);   // initials until a different URL comes along
                        }}
                    />
                ) : null}
                <div style={{
                    width: '40px',
                    height: '40px',
                    borderRadius: '50%',
                    backgroundColor: '#007bff',
                    color: 'white',
                    display: showImage ? 'none' : 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '14px',
                    margin: '0 auto 6px'
                }}>
                    {userData?.user?.first_name ? userData.user.first_name.charAt(0) : ''}
                    {userData?.user?.last_name ? userData.user.last_name.charAt(0) : ''}
                </div>
                <h3 style={{ fontSize: '11px', margin: '0 0 2px', overflowWrap: 'break-word' }}>{userData?.user?.first_name || ''} {userData?.user?.last_name || ''}</h3>
                <p style={{ fontSize: '9px', margin: 0, overflowWrap: 'break-word', color: '#666' }}>{userData?.user?.email || ''}</p>
            </div>

            <ul className={styles.navList}>
                {navEntries.map(entry => {
                    const active = isNavEntryActive(entry, location.pathname, shownTabKey, shortcutTabKeys);
                    return (
                        <li key={entry.key} className={entry.child ? styles.navChild : undefined}>
                            <button
                                type="button"
                                onClick={() => { runOnSelect(entry); navigate(entry.to); }}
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
                    <h4 style={{ fontSize: '10px', margin: '0 0 4px' }}>Roles:</h4>
                    <ul style={{ listStyleType: 'none', padding: 0, margin: 0 }}>
                        {(Array.isArray(userData?.roles) ? userData.roles : []).map((role, index) => (
                            <li key={index} style={{
                                backgroundColor: '#e9ecef',
                                padding: '4px 6px',
                                borderRadius: '3px',
                                marginBottom: '4px',
                                fontSize: '10px',
                                overflowWrap: 'break-word'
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
                <div style={{ marginTop: '10px', padding: '6px', backgroundColor: '#fff3cd', borderRadius: '4px', border: '1px solid #ffc107' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '6px', fontSize: '10px', color: '#856404' }}>👨‍💻 Dev Mode</h4>

                    {/* View as Role */}
                    <div style={{ marginBottom: '8px' }}>
                        <label style={{ display: 'block', marginBottom: '4px', fontSize: '9px', fontWeight: 'bold', color: '#856404' }}>
                            View as Role:
                        </label>
                        <select
                            value={viewAsRole}
                            onChange={(e) => setViewAsRole(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '4px',
                                borderRadius: '4px',
                                border: '1px solid #ffc107',
                                fontSize: '9px'
                            }}
                        >
                            <option value="">-- Current --</option>
                            {availableRoles.map(role => (
                                <option key={role} value={role}>{role}</option>
                            ))}
                        </select>
                        {viewAsRole && (
                            <div style={{ fontSize: '9px', color: '#856404', marginTop: '4px', overflowWrap: 'break-word' }}>
                                ℹ️ <strong>{viewAsRole}</strong>
                            </div>
                        )}
                    </div>

                    {/* View as User */}
                    <div style={{ marginBottom: '6px' }}>
                        <label style={{ display: 'block', marginBottom: '4px', fontSize: '9px', fontWeight: 'bold', color: '#856404' }}>
                            View as User:
                        </label>
                        <select
                            value={viewAsUser}
                            onChange={(e) => setViewAsUser(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '4px',
                                borderRadius: '4px',
                                border: '1px solid #ffc107',
                                fontSize: '9px'
                            }}
                        >
                            <option value="">-- Current --</option>
                            {Array.isArray(allUsers) && sortUsersByName(allUsers).map(user => (
                                <option key={user.id} value={user.id}>
                                    {userOptionLabel(user)}
                                </option>
                            ))}
                        </select>
                        {viewAsUser && Array.isArray(allUsers) && (
                            <div style={{ fontSize: '9px', color: '#856404', marginTop: '4px', overflowWrap: 'break-word' }}>
                                ℹ️ <strong>{allUsers.find(u => u.id === parseInt(viewAsUser))?.email}</strong>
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
                                padding: '4px',
                                backgroundColor: '#dc3545',
                                color: 'white',
                                border: 'none',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontSize: '9px',
                                marginTop: '4px'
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
