import React, { useEffect, useState } from 'react';
import { useOutletContext, useSearchParams, useLocation, useNavigate } from 'react-router-dom';
import UserTab from './setup/UserTab.js';
import PreferencesTab from './setup/PreferencesTab.js';
import FileUploadTab from './FileUploadTab.js';
import SuppliersTab from './setup/SuppliersTab';
import TagsTab from './setup/TagsTab';
import Tickets from './Tickets.js';
import Feedback from './Feedback.js';
import RequestsTab from './RequestsTab.js';
import AnnouncementsTab from './AnnouncementsTab.js';
import DailyReports from './DailyReports';
import { useRoles } from './hooks/useRoles';
import { getDashboardTabs, isPageAllowed, sortByLabel, nestedModulePaths, twinTab, twinPages, tabComponent, pageRowKey } from './moduleSlots';
import { usePageState } from './hooks/usePageState';
import { setActiveDashboardTab } from './dashboardTabState';
import { useShell, TabRowProvider } from './components/shellContext';
import HostWithParts from './components/HostWithParts';
import { HelpTabButton, HelpTabView, useHelpModule } from './userHelp/HelpTab';
import { partsLayout, findPart, partLocation } from './moduleParts';
import styles from './styles/AppLayout.module.css';

// Tab bar + tab content only - the persistent shell (header, sidebar) lives in
// components/Layout.js, rendered once by App.js around every protected route.
// userData/activeModules/accessiblePages come from Layout via Outlet context
// rather than props, since Layout is this component's parent route now, not
// its caller.
// `page`: the module menu page this address is (App.js renders the Dashboard at those too), so the tab row stays when a
// module is opened from the left menu. Its tab is the one shown, with the same content as from the row.
function Dashboard({ page }) {
    const { userData, activeModules, modulesLoaded, accessiblePages } = useOutletContext();

    // All hooks must be called before any early returns
    const [searchParams, setSearchParams] = useSearchParams();
    const navigate = useNavigate();
    const location = useLocation();
    // ?tab=<key> (e.g. from a Sidebar dashboard-tab shortcut, see moduleSlots.js's
    // registerDashboardTab sidebarEntry option) wins over the remembered tab on
    // first render - the whole point is landing on a SPECIFIC tab on request, not
    // wherever the user happened to leave off.
    // Remembered per user (pageState.js): the main tab and the Setup / Support sub-tab. A tab that no longer exists
    // for this user falls back below, silently. ?tab=<key> still lands on a specific tab (effect further down).
    const [activeTab, setActiveTab] = usePageState('core.dashboard.tab', 'setup');
    const [activeSetupTab, setActiveSetupTab] = usePageState('core.dashboard.setupTab', 'preferences', ['preferences', 'file-upload', 'suppliers', 'tags']);
    const [activeSupportTab, setActiveSupportTab] = usePageState('core.dashboard.supportTab', 'tickets', ['tickets', 'feedback', 'requests', 'announcements']);
    const { canManageUsers, hasAnyRole } = useRoles(userData);
    // Suppliers are kept by the facility staff (the server refuses anyone else the details)
    const seesSuppliers = accessiblePages['setup_suppliers'] !== false && hasAnyRole(['developer', 'administrator', 'facility_manager', 'facility_staff']);
    const shell = useShell();
    // The right end of the tab row: the project picker of the module's ProjectTabs goes here (components/ProjectTabs.js).
    const [slotEl, setSlotEl] = useState(null);

    // Module-provided dashboard tabs, filtered to modules the backend reports as active,
    // and further filtered out (not just content-gated) when the tab declares a pageKey
    // this user hasn't been granted - see moduleSlots.js's isPageAllowed(). Empty (no tab
    // bar entries, no crash) when no modules are installed.
    // A module listed under another one in the left menu (registerMenuPage underModule) has no tab here: it is reached
    // through that entry only. When this user does not see the other module, it keeps its tab like any module.
    // A part of another module (manifest "parent", moduleParts.js) has no tab either: it is inside its parent's page.
    const { hosts, hosted } = partsLayout(activeModules);
    const nested = nestedModulePaths(activeModules, hosted);
    const moduleTabs = getDashboardTabs().filter(tab => {
        const mod = activeModules.find(m => m.id === tab.moduleId);
        return !!mod && isPageAllowed(mod, tab.pageKey) && !nested.has(tab.moduleId) && !hosted.has(tab.moduleId);
    });
    // The open menu page is one with a module tab, or else has a tab of its own in the row while it is open.
    const paired = page ? twinTab(page, moduleTabs) : undefined;
    const loose = page && !paired
        ? { key: pageRowKey(page), moduleId: page.moduleId, label: page.label, component: page.component, pagePath: page.path, pageName: page.key }
        : null;
    const routeKey = paired ? paired.key : (loose && loose.key);
    const contentTabs = loose ? [...moduleTabs, loose] : moduleTabs;
    const groupOf = (tab) => {
        const group = hosts.get(tab.moduleId);
        if (!group) return null;
        const is = tab.pagePath ? group.host.kind === 'page' && group.host.path === tab.pagePath
            : group.host.kind === 'tab' && group.host.key === tab.key;
        return is ? group : null;
    };

    // Core's own built-in tabs plus the module tabs, listed alphabetically by their displayed label
    // (moduleSlots.js sortByLabel). A module's `position` / MODULE_<ID>_DASHBOARD_POSITION no longer
    // affects the order.
    // only once Page Access has said yes: it is for administrators unless opened to others there
    const seesDailyReports = accessiblePages['daily_reports'] === true;
    const coreTabs = [
        seesDailyReports && { key: 'daily_reports', label: 'Daily reports' },
        accessiblePages['setup'] !== false && { key: 'setup', label: 'Setup' },
        accessiblePages['support'] !== false && { key: 'support', label: 'Support' },
        canManageUsers && accessiblePages['users'] !== false && { key: 'users', label: 'Users & Groups' }
    ].filter(Boolean);
    const allTabs = sortByLabel([...coreTabs, ...contentTabs]);

    // A remembered / ?tab= module tab this user has no access to (never granted, revoked, or just not there at the
    // moment) shows the first tab they do have - no "no access" screen. The saved choice is NOT overwritten: it comes
    // back with the tab. Waits for the module list so a granted module's tab is not replaced while it is on its way.
    const shownTab = routeKey || (modulesLoaded && allTabs.length > 0 && !allTabs.some(t => t.key === activeTab)
        ? allTabs[0].key : activeTab);

    // A module opened from the left menu is the tab "Dashboard" comes back to.
    const pairedKey = paired && paired.key;
    useEffect(() => {
        if (pairedKey) setActiveTab(pairedKey);
    }, [pairedKey, setActiveTab]);

    // The Help tab, last in the row: the help of the module whose tab is shown (core's own on core's tabs). The tab key
    // whose help is open is kept per user; choosing any tab closes it.
    const [helpFor, setHelpFor] = usePageState('core.dashboard.help', '', (v) => typeof v === 'string');
    const shownModuleTab = contentTabs.find(tab => tab.key === shownTab);
    const help = useHelpModule(shownModuleTab ? shownModuleTab.moduleId : 'core');
    const showHelp = help.hasHelp && helpFor === shownTab;
    // the help page names to open first: the tab's own, then the menu page's that is the same page
    const ownPages = shownModuleTab && (shownModuleTab.pagePath ? [shownModuleTab.pageName] : [shownTab, ...twinPages(shownModuleTab).map(p => p.key)]);
    const helpPages = shownModuleTab ? [help.entryKey, ...ownPages]
        : [shownTab === 'setup' ? activeSetupTab : (shownTab === 'support' ? activeSupportTab : null), shownTab === 'daily_reports' ? 'daily-reports' : shownTab];

    const choose = (tab) => {
        if (helpFor) setHelpFor('');
        if (tab.pagePath) return;      // in the row only while its page is open: already the one shown
        setActiveTab(tab.key);
        if (page && tab.key !== routeKey) navigate('/dashboard');
    };

    // Publish the shown tab
    useEffect(() => {
        // The Sidebar highlights only the dashboard-tab shortcut whose tab is the one shown.
        setActiveDashboardTab(shownTab);
    }, [shownTab]);

    // Handles navigating here via ?tab=<key> while Dashboard is already mounted (a
    // Sidebar dashboard-tab shortcut clicked from one tab to another never
    // unmounts/remounts Dashboard, just changes the query string) - the useState
    // initializer above only runs once, so this is what a *second* ?tab= navigation
    // actually applies. The param is consumed immediately (stripped from the URL)
    // so it behaves as a one-shot "land on this tab" instruction: manual tab clicks
    // keep working exactly as before, persisted per user (pageState.js) only, and the URL
    // doesn't stay permanently tied to whichever tab is active.
    // A link to the tab of a module that has no tab here (an old bookmark, a notification) opens that module's own page,
    // keeping any other parameters. Which modules those are is known once the module list has loaded, so a module tab's
    // link waits for it. Only a link does this: a remembered tab never sends the user away from the Dashboard.
    const tabParam = searchParams.get('tab');
    const isModuleTab = !!tabParam && getDashboardTabs().some(t => t.key === tabParam);
    const movedTo = isModuleTab
        ? getDashboardTabs().filter(t => t.key === tabParam).map(t => nested.get(t.moduleId)).find(Boolean)
        : undefined;
    // a link to the tab of a part opens it inside its parent's page
    const asPart = isModuleTab && modulesLoaded ? findPart(activeModules, { tabKey: tabParam }) : null;
    const partTo = asPart ? partLocation(asPart.host, asPart.part.key) : null;
    useEffect(() => {
        // (on a module page's own address, ?tab= is the module's own parameter)
        if (page || !tabParam || (isModuleTab && !modulesLoaded)) return;
        const rest = new URLSearchParams(searchParams);
        rest.delete('tab');
        if (partTo) {
            const [pathname, query] = partTo.split('?');
            new URLSearchParams(query).forEach((value, name) => rest.set(name, value));
            navigate({ pathname, search: rest.toString(), hash: location.hash }, { replace: true, state: location.state });
            return;
        }
        if (movedTo) {
            navigate({ pathname: movedTo, search: rest.toString(), hash: location.hash }, { replace: true, state: location.state });
            return;
        }
        setActiveTab(tabParam);
        setHelpFor('');
        setSearchParams(rest, { replace: true });
    }, [page, searchParams, setSearchParams, tabParam, isModuleTab, modulesLoaded, movedTo, partTo, navigate, location.hash, location.state, setActiveTab, setHelpFor]);

    // Defensive: if userData is not yet available, show a lightweight loader.
    // Kept after all hooks above so hook call order stays constant across renders.
    if (!userData) {
        return <div style={{ marginTop: '100px', textAlign: 'center' }}>Loading dashboard...</div>;
    }

    return (
        // minWidth 0: this column sits in the app shell's flex row. Without it, anything wide inside a tab (a wide table,
        // many project tabs) stretches the whole page instead of scrolling where it is.
        <div style={{ flex: 1, minWidth: 0, padding: '0', display: 'flex', flexDirection: 'column' }}>
            {/* The one row (30 px): the module's tabs on the left, the project picker on the right. Hidden in Focus mode. */}
            <div className={`${styles.tabRow} ${shell.focus ? styles.hidden : ''}`} data-testid="dashboard-tab-row">
                <div className={styles.tabs} role="tablist" aria-label="Dashboard">
                    {allTabs.map(tab => (
                        <button
                            type="button"
                            role="tab"
                            aria-selected={shownTab === tab.key && !showHelp}
                            key={tab.key}
                            onClick={() => choose(tab)}
                            className={`${styles.tab} ${shownTab === tab.key ? (showHelp ? styles.tabBehind : styles.tabActive) : ''}`}
                        >
                            {tab.label}
                        </button>
                    ))}
                    {help.hasHelp && <HelpTabButton on={showHelp} onClick={() => setHelpFor(shownTab)} />}
                </div>
                <div className={styles.tabRowSlot} ref={setSlotEl} data-testid="tab-row-slot" />
            </div>

            {/* Tab Content: 8 px around ordinary pages, none around a viewer (a tab registered with viewer: true) */}
            <TabRowProvider slotEl={slotEl}>
            <div className={`${styles.pageBody} ${shell.viewer ? styles.pageBodyViewer : ''} ${showHelp ? styles.hidden : ''}`} style={{ flex: 1 }}>
                {shownTab === 'users' && canManageUsers && (
                    <UserTab userData={userData} />
                )}

                {shownTab === 'daily_reports' && seesDailyReports && <DailyReports />}

                {/* a module page waits for the module list: it decides which tab the page is, and its parts */}
                {(!page || modulesLoaded) && contentTabs.map(tab => {
                    if (shownTab !== tab.key) return null;
                    const Own = tab.pagePath ? tab.component : tabComponent(tab);
                    return groupOf(tab)
                        ? <HostWithParts key={tab.key} group={groupOf(tab)} component={Own} userData={userData} />
                        : <Own key={tab.key} userData={userData} />;
                })}

                {shownTab === 'setup' && accessiblePages['setup'] !== false && (
                    <div>
                        <div style={{ display: 'flex', borderBottom: '1px solid var(--line)', marginBottom: '20px', backgroundColor: 'var(--surface-alt)' }}>
                            {accessiblePages['setup_preferences'] !== false && (
                                <div
                                    onClick={() => setActiveSetupTab('preferences')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSetupTab === 'preferences' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSetupTab === 'preferences' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSetupTab === 'preferences' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'preferences' ? '1px solid var(--line)' : 'none'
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
                                        backgroundColor: activeSetupTab === 'file-upload' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSetupTab === 'file-upload' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSetupTab === 'file-upload' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'file-upload' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    File Upload
                                </div>
                            )}
                            {seesSuppliers && (
                                <div
                                    onClick={() => setActiveSetupTab('suppliers')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSetupTab === 'suppliers' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSetupTab === 'suppliers' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSetupTab === 'suppliers' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'suppliers' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    Suppliers
                                </div>
                            )}
                            {accessiblePages['setup_tags'] !== false && (
                                <div
                                    onClick={() => setActiveSetupTab('tags')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSetupTab === 'tags' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSetupTab === 'tags' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSetupTab === 'tags' ? 'bold' : 'normal',
                                        border: activeSetupTab === 'tags' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    Tags
                                </div>
                            )}
                        </div>
                        <div style={{ backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '0 0 4px 4px' }}>
                            {activeSetupTab === 'preferences' && accessiblePages['setup_preferences'] !== false && (
                                <PreferencesTab userData={userData} accessiblePages={accessiblePages} />
                            )}
                            {activeSetupTab === 'file-upload' && accessiblePages['setup_file_upload'] !== false && (
                                <FileUploadTab />
                            )}
                            {activeSetupTab === 'suppliers' && seesSuppliers && (
                                <SuppliersTab userData={userData} />
                            )}
                            {activeSetupTab === 'tags' && accessiblePages['setup_tags'] !== false && (
                                <TagsTab />
                            )}
                        </div>
                    </div>
                )}

                {shownTab === 'support' && accessiblePages['support'] !== false && (
                    <div>
                        <div style={{ display: 'flex', borderBottom: '1px solid var(--line)', marginBottom: '20px', backgroundColor: 'var(--surface-alt)' }}>
                            {accessiblePages['support_tickets'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('tickets')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'tickets' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSupportTab === 'tickets' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSupportTab === 'tickets' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'tickets' ? '1px solid var(--line)' : 'none'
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
                                        backgroundColor: activeSupportTab === 'feedback' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSupportTab === 'feedback' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSupportTab === 'feedback' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'feedback' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    Feedback
                                </div>
                            )}
                            {accessiblePages['support_requests'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('requests')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'requests' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSupportTab === 'requests' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSupportTab === 'requests' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'requests' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    Requests
                                </div>
                            )}
                            {canManageUsers && accessiblePages['support_announcements'] !== false && (
                                <div
                                    onClick={() => setActiveSupportTab('announcements')}
                                    style={{
                                        padding: '10px 20px',
                                        cursor: 'pointer',
                                        backgroundColor: activeSupportTab === 'announcements' ? 'var(--surface)' : 'transparent',
                                        borderBottom: activeSupportTab === 'announcements' ? '2px solid var(--brand)' : 'none',
                                        fontWeight: activeSupportTab === 'announcements' ? 'bold' : 'normal',
                                        border: activeSupportTab === 'announcements' ? '1px solid var(--line)' : 'none'
                                    }}
                                >
                                    Announcements
                                </div>
                            )}
                        </div>
                        <div style={{ backgroundColor: 'var(--surface)', padding: '20px', border: '1px solid var(--line)', borderRadius: '0 0 4px 4px' }}>
                            {activeSupportTab === 'tickets' && accessiblePages['support_tickets'] !== false && (
                                <Tickets userData={userData} />
                            )}
                            {activeSupportTab === 'feedback' && accessiblePages['support_feedback'] !== false && (
                                <Feedback userData={userData} />
                            )}
                            {activeSupportTab === 'requests' && accessiblePages['support_requests'] !== false && (
                                <RequestsTab />
                            )}
                            {activeSupportTab === 'announcements' && canManageUsers && accessiblePages['support_announcements'] !== false && (
                                <AnnouncementsTab userData={userData} />
                            )}
                        </div>
                    </div>
                )}
            </div>
            {showHelp && <HelpTabView key={help.module} module={help.module} pages={helpPages} />}
            </TabRowProvider>
        </div>
    );
}

export default Dashboard;
