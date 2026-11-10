import React, { useState, useEffect } from 'react';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import api from './api/client';
import UserTab from './setup/UserTab.js';
import PreferencesTab from './setup/PreferencesTab.js';
import FileUploadTab from './FileUploadTab.js';
import Tickets from './Tickets.js';
import Feedback from './Feedback.js';
import AnnouncementsTab from './AnnouncementsTab.js';
import { useRoles } from './hooks/useRoles';
import { getDashboardTabs, isPageAllowed } from './moduleSlots';
import { nsKey } from './config/storageKeys';

// Tab bar + tab content only - the persistent shell (header, sidebar) lives in
// components/Layout.js, rendered once by App.js around every protected route.
// userData/activeModules/accessiblePages come from Layout via Outlet context
// rather than props, since Layout is this component's parent route now, not
// its caller.
function Dashboard() {
    const { userData, activeModules, modulesLoaded, accessiblePages } = useOutletContext();

    // All hooks must be called before any early returns
    const [searchParams, setSearchParams] = useSearchParams();
    // ?tab=<key> (e.g. from a Sidebar dashboard-tab shortcut, see moduleSlots.js's
    // registerDashboardTab sidebarEntry option) wins over the remembered tab on
    // first render - the whole point is landing on a SPECIFIC tab on request, not
    // wherever the user happened to leave off.
    const [activeTab, setActiveTab] = useState(() => {
        return searchParams.get('tab') || localStorage.getItem(nsKey('dashboardActiveTab')) || 'setup';
    });
    const [activeSetupTab, setActiveSetupTab] = useState(() => {
        return localStorage.getItem(nsKey('dashboardActiveSetupTab')) || 'preferences';
    });
    const [activeSupportTab, setActiveSupportTab] = useState(() => {
        return localStorage.getItem(nsKey('dashboardActiveSupportTab')) || 'tickets';
    });
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const { canManageUsers } = useRoles(userData);

    // Module-provided dashboard tabs, filtered to modules the backend reports as active,
    // and further filtered out (not just content-gated) when the tab declares a pageKey
    // this user hasn't been granted - see moduleSlots.js's isPageAllowed(). Empty (no tab
    // bar entries, no crash) when no modules are installed.
    const moduleTabs = getDashboardTabs().filter(tab => {
        const mod = activeModules.find(m => m.id === tab.moduleId);
        return !!mod && isPageAllowed(mod, tab.pageKey);
    });

    // Core's own built-in tabs, published as data (not just JSX) so a module can order
    // itself against them via `position` - WordPress add_menu_page()-style spacing
    // (5, 10, 15) leaves gaps for a module to land in between. Combined with
    // moduleTabs and sorted once for the tab bar below; unpositioned tabs default to
    // Infinity so they keep sorting after every positioned tab, in registration
    // order - i.e. exactly the old append-only behavior, unchanged unless a module
    // opts in.
    const coreTabs = [
        accessiblePages['setup'] !== false && { key: 'setup', label: 'Setup', position: 5 },
        accessiblePages['support'] !== false && { key: 'support', label: 'Support', position: 10 },
        canManageUsers && accessiblePages['users'] !== false && { key: 'users', label: 'Users & Groups', position: 15 }
    ].filter(Boolean);
    // An admin's MODULE_<ID>_DASHBOARD_POSITION (App_backend/.env, read once at
    // startup by moduleLoader.js, exposed per module in /api/modules as
    // dashboardPosition) overrides whatever the module's own registerDashboardTab
    // call hardcoded - an admin gets final say over tab order without needing the
    // module's own source changed. Falls back to the module's own default, then
    // Infinity (sorts last, registration order) if neither is set - unchanged
    // behavior for a module that opts into neither.
    const effectivePosition = (tab) => {
        const adminOverride = activeModules.find(m => m.id === tab.moduleId)?.dashboardPosition;
        return adminOverride ?? tab.position ?? Infinity;
    };
    const allTabs = [...coreTabs, ...moduleTabs].sort(
        (a, b) => effectivePosition(a) - effectivePosition(b)
    );

    // A remembered / ?tab= module tab this user has no access to (never granted, or
    // revoked since last visit) quietly falls back to the first tab they do have -
    // no "no access" screen. Waits for the module list so a granted module's tab is
    // not reset just because it had not arrived yet.
    useEffect(() => {
        if (!modulesLoaded || allTabs.length === 0) return;
        if (!allTabs.some(t => t.key === activeTab)) setActiveTab(allTabs[0].key);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [modulesLoaded, activeTab, activeModules, accessiblePages]);

    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);
                setError('');

                // Check if user can manage users (inline to avoid dependency issues)
                const rolesArr = Array.isArray(userData?.roles) ? userData.roles : [];
                const roleName = (r) => (typeof r === 'string' ? r : r?.role);
                const userCanManageUsers = rolesArr.some(r =>
                    ['developer', 'administrator', 'facility_manager', 'facility_staff'].includes(roleName(r))
                );

                if (userCanManageUsers) {
                    try {
                        const usersRes = await api.get('/users', { cache: true, ttl: 30000 });
                        setUsers(usersRes.data?.users || []);
                    } catch (userError) {
                        console.error('Failed to fetch users:', userError);
                        // Don't set a general error for users - they might not have permission
                    }
                }
            } catch (error) {
                setError('Failed to load data. Please try again.');
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, []); // Only run once on mount

    // Save active tab to localStorage when it changes
    useEffect(() => {
        localStorage.setItem(nsKey('dashboardActiveTab'), activeTab);
    }, [activeTab]);

    // Handles navigating here via ?tab=<key> while Dashboard is already mounted (a
    // Sidebar dashboard-tab shortcut clicked from one tab to another never
    // unmounts/remounts Dashboard, just changes the query string) - the useState
    // initializer above only runs once, so this is what a *second* ?tab= navigation
    // actually applies. The param is consumed immediately (stripped from the URL)
    // so it behaves as a one-shot "land on this tab" instruction: manual tab clicks
    // keep working exactly as before, persisted via localStorage only, and the URL
    // doesn't stay permanently tied to whichever tab is active.
    useEffect(() => {
        const tabParam = searchParams.get('tab');
        if (!tabParam) return;
        setActiveTab(tabParam);
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.delete('tab');
            return next;
        }, { replace: true });
    }, [searchParams, setSearchParams]);

    useEffect(() => {
        localStorage.setItem(nsKey('dashboardActiveSetupTab'), activeSetupTab);
    }, [activeSetupTab]);

    useEffect(() => {
        localStorage.setItem(nsKey('dashboardActiveSupportTab'), activeSupportTab);
    }, [activeSupportTab]);

    // Defensive: if userData is not yet available, show a lightweight loader.
    // Kept after all hooks above so hook call order stays constant across renders.
    if (!userData) {
        return <div style={{ marginTop: '100px', textAlign: 'center' }}>Loading dashboard...</div>;
    }

    return (
        <div style={{ flex: 1, padding: '0', display: 'flex', flexDirection: 'column' }}>
            {/* TEMPORARY DEBUG - remove once the module-page-access issue is confirmed
                fixed. Shows exactly what this logged-in user's own roles and the raw
                per-module `pages` field actually are, on screen, no DevTools needed. */}
            <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '8px 12px', fontSize: '12px', fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>
                DEBUG — your roles: {JSON.stringify(userData.roles)} | modules: {JSON.stringify(activeModules.map(m => ({ id: m.id, declaredPages: m.declaredPages, pages: m.pages })))}
            </div>
            {/* Tab Navigation */}
            <div style={{ display: 'flex', borderBottom: '1px solid #ddd' }}>
                {allTabs.map(tab => (
                    <div
                        key={tab.key}
                        onClick={() => setActiveTab(tab.key)}
                        style={{
                            padding: '15px 25px',
                            cursor: 'pointer',
                            backgroundColor: activeTab === tab.key ? '#f8f9fa' : 'transparent',
                            borderBottom: activeTab === tab.key ? '2px solid #007bff' : 'none',
                            fontWeight: activeTab === tab.key ? 'bold' : 'normal'
                        }}
                    >
                        {tab.label}
                    </div>
                ))}
            </div>

            {/* Tab Content */}
            <div style={{ padding: '20px', flex: 1, overflowY: 'auto' }}>
                {loading && (
                    <div style={{ textAlign: 'center', padding: '20px' }}>
                        <p>Loading data...</p>
                    </div>
                )}

                {error && (
                    <div style={{
                        textAlign: 'center',
                        padding: '20px',
                        color: 'red',
                        backgroundColor: '#ffeeee',
                        borderRadius: '4px',
                        margin: '10px 0'
                    }}>
                        <p>{error}</p>
                        <button
                            onClick={() => window.location.reload()}
                            style={{
                                padding: '5px 10px',
                                marginTop: '10px',
                                backgroundColor: '#f8f9fa',
                                border: '1px solid #ddd',
                                borderRadius: '4px',
                                cursor: 'pointer'
                            }}
                        >
                            Retry
                        </button>
                    </div>
                )}


                {!loading && !error && activeTab === 'users' && canManageUsers && (
                    <UserTab userData={userData} users={users} />
                )}

                {!loading && !error && moduleTabs.map(tab => activeTab === tab.key && (
                    <tab.component key={tab.key} userData={userData} />
                ))}

                {!loading && !error && activeTab === 'setup' && accessiblePages['setup'] !== false && (
                    <div>
                        <div style={{ display: 'flex', borderBottom: '1px solid #dee2e6', marginBottom: '20px', backgroundColor: '#f8f9fa' }}>
                            {accessiblePages['setup_preferences'] !== false && (
                                <div
                                    onClick={() => setActiveSetupTab('preferences')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSetupTab === 'preferences' ? '#ffffff' : 'transparent',
                                        borderBottom: activeSetupTab === 'preferences' ? '2px solid #007bff' : 'none',
                                        fontWeight: activeSetupTab === 'preferences' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'preferences' ? '1px solid #dee2e6' : 'none'
                                    }}
                                >
                                    Preferences
                                </div>
                            )}
                            {accessiblePages['setup_file_upload'] !== false && (
                                <div
                                    onClick={() => setActiveSetupTab('file-upload')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSetupTab === 'file-upload' ? '#ffffff' : 'transparent',
                                        borderBottom: activeSetupTab === 'file-upload' ? '2px solid #007bff' : 'none',
                                        fontWeight: activeSetupTab === 'file-upload' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'file-upload' ? '1px solid #dee2e6' : 'none'
                                    }}
                                >
                                    File Upload
                                </div>
                            )}
                        </div>
                        <div style={{ backgroundColor: '#ffffff', padding: '20px', border: '1px solid #dee2e6', borderRadius: '0 0 4px 4px' }}>
                            {activeSetupTab === 'preferences' && accessiblePages['setup_preferences'] !== false && (
                                <PreferencesTab userData={userData} accessiblePages={accessiblePages} />
                            )}
                            {activeSetupTab === 'file-upload' && accessiblePages['setup_file_upload'] !== false && (
                                <FileUploadTab />
                            )}
                        </div>
                    </div>
                )}

                {!loading && !error && activeTab === 'support' && accessiblePages['support'] !== false && (
                    <div>
                        <div style={{ display: 'flex', borderBottom: '1px solid #dee2e6', marginBottom: '20px', backgroundColor: '#f8f9fa' }}>
                            {accessiblePages['support_tickets'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('tickets')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'tickets' ? '#ffffff' : 'transparent',
                                        borderBottom: activeSupportTab === 'tickets' ? '2px solid #007bff' : 'none',
                                        fontWeight: activeSupportTab === 'tickets' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'tickets' ? '1px solid #dee2e6' : 'none'
                                    }}
                                >
                                    Tickets
                                </div>
                            )}
                            {accessiblePages['support_feedback'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('feedback')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'feedback' ? '#ffffff' : 'transparent',
                                        borderBottom: activeSupportTab === 'feedback' ? '2px solid #007bff' : 'none',
                                        fontWeight: activeSupportTab === 'feedback' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'feedback' ? '1px solid #dee2e6' : 'none'
                                    }}
                                >
                                    Feedback
                                </div>
                            )}
                            {canManageUsers && accessiblePages['support_announcements'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('announcements')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'announcements' ? '#ffffff' : 'transparent',
                                        borderBottom: activeSupportTab === 'announcements' ? '2px solid #007bff' : 'none',
                                        fontWeight: activeSupportTab === 'announcements' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'announcements' ? '1px solid #dee2e6' : 'none'
                                    }}
                                >
                                    Announcements
                                </div>
                            )}
                        </div>
                        <div style={{ backgroundColor: '#ffffff', padding: '20px', border: '1px solid #dee2e6', borderRadius: '0 0 4px 4px' }}>
                            {activeSupportTab === 'tickets' && accessiblePages['support_tickets'] !== false && (
                                <Tickets userData={userData} />
                            )}
                            {activeSupportTab === 'feedback' && accessiblePages['support_feedback'] !== false && (
                                <Feedback userData={userData} />
                            )}
                            {activeSupportTab === 'announcements' && canManageUsers && accessiblePages['support_announcements'] !== false && (
                                <AnnouncementsTab userData={userData} />
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

export default Dashboard;
