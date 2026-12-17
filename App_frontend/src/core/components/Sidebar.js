import React from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { sidebarEntries } from '../moduleParts';
import { shellPageAt } from '../moduleSlots';
import { useActivePart } from '../activePart';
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

// The small picture before an entry: the module's own `icon` (registerMenuPage / registerDashboardTab), else the first
// letter of its name.
const iconOf = (entry) => entry.icon || String(entry.label || '?').replace(/^[^\p{L}\p{N}]+/u, '').charAt(0).toUpperCase() || '?';

// The left menu (navy, one line per entry). The person's own name and picture are in the header now; what stays here is
// the entries, the developer's "view as" controls, and the fold button (48 px of icons, names on hover).
// `folded` / `onToggleFold`: the fold state is kept per user by Layout.
function Sidebar({ userData, isDeveloper, activeModules, viewAsRole, setViewAsRole, viewAsUser, setViewAsUser, availableRoles, allUsers, folded = false, onToggleFold }) {
    const navigate = useNavigate();
    const location = useLocation();

    // After the fixed Dashboard entry: the modules' own entries (moduleSlots.js menuEntries) - menu pages, and
    // dashboard-tab shortcuts (registerDashboardTab sidebarEntry), which open '/dashboard?tab=<key>': Dashboard.js
    // consumes that parameter on landing, so `to` (where the button goes) and `path` differ.
    const navEntries = [
        { key: 'dashboard', label: 'Dashboard', icon: '⌂', path: '/dashboard', to: '/dashboard' },
        ...sidebarEntries(activeModules),
    ];

    // Only the entry that is really open is highlighted: a dashboard-tab shortcut is active only while its own tab is
    // the one shown, and "Dashboard" itself only when none of those shortcut tabs is (dashboardTabState.js).
    // The tab row is on /dashboard and on every module page inside the shell; the entry that is blue is the one whose
    // page is the tab selected there.
    const activeDashboardTab = useActiveDashboardTab();
    const onDashboard = location.pathname === '/dashboard';
    const onRow = onDashboard || !!shellPageAt(location.pathname);
    const here = navEntries.find(e => !e.partKey && e.rowKey && !onDashboard && e.path === location.pathname);
    const shownTabKey = onDashboard ? effectiveDashboardTab(location.search, activeDashboardTab)
        : (here ? here.rowKey : activeDashboardTab);
    const rowKeys = navEntries.filter(e => e.rowKey && !e.partKey).map(e => e.rowKey);
    // A part of a parent module (moduleParts.js): its entry is the open one, not the parent's.
    const activePart = useActivePart();
    const isActive = (entry) => {
        if (entry.partKey) {
            const there = entry.tabKey ? onRow && entry.tabKey === shownTabKey : location.pathname === entry.path;
            return there && !!activePart && activePart.part.key === entry.partKey;
        }
        if (activePart && activePart.parentId === entry.moduleId) return false;
        return isNavEntryActive(entry, location.pathname, shownTabKey, rowKeys, onRow);
    };

    return (
        <nav className={`${styles.menu} ${folded ? styles.menuFolded : ''}`} aria-label="Main menu" data-testid="main-menu" data-folded={folded ? 'true' : 'false'}>
            <ul className={styles.navList}>
                {navEntries.map(entry => {
                    const active = isActive(entry);
                    return (
                        <li key={entry.key} className={entry.child ? styles.navChild : undefined}>
                            <button
                                type="button"
                                title={entry.label}
                                aria-label={entry.label}
                                aria-current={active ? 'page' : undefined}
                                onClick={() => { runOnSelect(entry); navigate(entry.to); }}
                                className={`${styles.navButton} ${active ? styles.navButtonActive : ''}`}
                            >
                                <span className={styles.navIcon} aria-hidden="true">{iconOf(entry)}</span>
                                <span className={styles.navLabel}>{entry.label}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>

            {isDeveloper && !folded && (
                <div>
                    <ul className={styles.roles} aria-label="Roles">
                        {(Array.isArray(userData?.roles) ? userData.roles : []).map((role, index) => (
                            <li key={index}>
                                {typeof role === 'string' ? role : role.role}
                                {typeof role !== 'string' && role.facility_name &&
                                    <span style={{ fontSize: '0.8em', display: 'block' }}>
                                        {role.facility_name}
                                    </span>
                                }
                            </li>
                        ))}
                    </ul>

                    {/* Developer Mode Controls */}
                    <div className={styles.devPanel}>
                        <h4>Dev Mode</h4>

                        {/* View as Role */}
                        <label htmlFor="dev-view-as-role">View as Role:</label>
                        <select id="dev-view-as-role" value={viewAsRole} onChange={(e) => setViewAsRole(e.target.value)}>
                            <option value="">-- Current --</option>
                            {availableRoles.map(role => (
                                <option key={role} value={role}>{role}</option>
                            ))}
                        </select>

                        {/* View as User */}
                        <label htmlFor="dev-view-as-user">View as User:</label>
                        <select id="dev-view-as-user" value={viewAsUser} onChange={(e) => setViewAsUser(e.target.value)}>
                            <option value="">-- Current --</option>
                            {Array.isArray(allUsers) && sortUsersByName(allUsers).map(user => (
                                <option key={user.id} value={user.id}>
                                    {userOptionLabel(user)}
                                </option>
                            ))}
                        </select>
                        {viewAsUser && Array.isArray(allUsers) && (
                            <div style={{ marginBottom: '6px', overflowWrap: 'break-word' }}>
                                {allUsers.find(u => u.id === parseInt(viewAsUser))?.email}
                            </div>
                        )}

                        {(viewAsRole || viewAsUser) && (
                            <button
                                type="button"
                                onClick={() => {
                                    setViewAsRole('');
                                    setViewAsUser('');
                                }}
                                style={{
                                    width: '100%',
                                    padding: '3px',
                                    backgroundColor: 'var(--danger)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer',
                                    fontSize: '11px'
                                }}
                            >
                                Reset View
                            </button>
                        )}
                    </div>
                </div>
            )}

            <div className={styles.spacer} />
            {onToggleFold && (
                <button
                    type="button"
                    className={styles.foldButton}
                    onClick={onToggleFold}
                    aria-pressed={folded}
                    aria-label={folded ? 'Unfold the menu' : 'Fold the menu'}
                    title={folded ? 'Unfold the menu' : 'Fold the menu'}
                >
                    {folded ? '»' : <>Fold <span aria-hidden="true">«</span></>}
                </button>
            )}
        </nav>
    );
}

export default Sidebar;
