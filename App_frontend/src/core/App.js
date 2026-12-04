import React, { Suspense, lazy, useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute.js';
import Layout from './components/Layout.js';
import { AuthProvider, useAuth } from './context/AuthContext';
import { useRoles } from './hooks/useRoles';
import { useModuleAccess } from './hooks/useModuleAccess';
import { usePageState } from './hooks/usePageState';
import { resetPageState } from './pageState';
import ErrorBoundary from './components/ErrorBoundary';
import { getConfig } from './config/appConfig';
import { getModules, onModulesChanged, onModulesReset } from './config/modules';
import { getMenuPages, registerDashboardTab, registerMenuPage, isPageAllowed } from './moduleSlots';
import { partsLayout, findPart, partLocation } from './moduleParts';
import HostWithParts from './components/HostWithParts';
import PartRedirect from './components/PartRedirect';
import api, { apiGet, apiPost, apiPut, apiDelete, buildFileUrl, buildPublicAssetUrl } from './api/client';
import { loadModules } from './moduleLoader';
import { registerProjectsProvider } from './projectsProvider';
import ProjectPicker from './components/ProjectPicker';
import ProjectTabs from './components/ProjectTabs';
import ProjectLockedBanner from './components/ProjectLockedBanner';
import ProjectTask from './components/ProjectTask';
import { notifyProjectsChanged, useProjectStatus } from './projectsClient';
import ShareDialog from './components/ShareDialog';
import UserPicker from './components/UserPicker';
import GroupPicker from './components/GroupPicker';
import JobPositionPicker from './components/JobPositionPicker';
import ServerFolderPicker from './components/ServerFolderPicker';
import { DateInput, DateTimeInput } from './components/DateInput';
import { dates } from './dates';
import SortHeader from './tables/SortHeader';
import { useSortedRows } from './tables/useSortedRows';
import TagPicker from './components/TagPicker';
import SupplierPicker from './components/SupplierPicker';
import { naturalCompare, sortRows } from './tables/naturalSort';
import DrillDownPie from './components/charts/DrillDownPie';
import { fetchSlices, normalizeSlices } from './components/charts/chartData';
import styles from './styles/AppLayout.module.css';
import UpdateNotice from './components/UpdateNotice';
import { holdReload, onBeforeReload } from './appUpdate';
import { useHoldReload } from './hooks/useHoldReload';
import theme from './theme';
import { ScreenHost, screens } from './screens';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';
import { openHelp, refreshHelp } from './userHelp/helpStore';
import HelpMarkdown from './userHelp/HelpMarkdown';
import HelpPanel from './userHelp/HelpPanel';
import { HelpTabbedPage } from './userHelp/HelpTab';

// Auto-registers every installed module's frontend entry point (see
// moduleLoader.js) by handing each one this curated coreApi bundle — a module
// never imports any of these files directly, only receives them through this
// one seam. Runs once at module evaluation time, before App() first renders,
// so getDashboardTabs()/getMenuPages() are already populated by then.
// useAuth/useRoles are handed through as plain function references; a
// module's own component calls coreApi.useAuth() itself during its own
// render (hooks can only be invoked from within component/hook context, not
// pre-resolved here). The *current* user is therefore already available with
// no separate function - coreApi.useAuth().userData - so there's
// deliberately no getCurrentUser() here, that would just be a second,
// divergence-prone source for the exact same thing. getAllRoles/getAllUsers
// below are thin wrappers over endpoints a module could already reach via
// apiGet - named here for discoverability, not new capability. getAllUsers
// forwards straight through to GET /users, so it's still administrator-only
// and inherits whatever the current user is actually allowed to see.
loadModules({
    api, apiGet, apiPost, apiPut, apiDelete,
    buildFileUrl, buildPublicAssetUrl,
    useAuth, useRoles, useModuleAccess,
    // Per-user page state: usePageState(key, default, { validate }) -> [value, setValue, reset]; clearPageState(key)
    usePageState, clearPageState: resetPageState,
    // After an update, open pages reload themselves (appUpdate.js). A module puts that off while a reload would lose
    // work page state does not keep - useHoldReload(active, reason) or holdReload(reason) -> release() - and saves
    // what it still has to with onBeforeReload(async () => {}) -> unsubscribe.
    useHoldReload, holdReload, onBeforeReload,
    registerDashboardTab, registerMenuPage,
    // Screens generated from a program's Qt .ui files: <coreApi.ui.ScreenHost module app screen />, and registerWidget /
    // formats for what a module draws itself. See screens/ScreenHost.js. An older core has no `screens`.
    screens,
    // The MFF colours as CSS variables (styles/theme.css) and the shell's measurements: coreApi.theme.color.brand is
    // 'var(--brand)'; never a hard-coded hex colour in a module. See theme.js.
    theme,
    // true: registerDashboardTab / registerMenuPage honour `icon` (the small picture of the left-menu entry), `focus`
    // (the page can go into Focus mode: header, tab row and menu hidden - button, F key, Esc) and `viewer` (no padding
    // around the page, Focus on). An older core ignores all three without saying so.
    focusMode: true,
    // true: registerMenuPage calls a page's onSelect on a menu click (an older core ignores onSelect without saying so)
    menuPageOnSelect: true,
    // true: registerMenuPage honours underModule (an older core ignores it and lists the page as an ordinary entry)
    menuUnderModule: true,
    // Projects: the owner module (Science) registers its provider; every project module shows them through the shared
    // ProjectTabs (the layer at the top of its page) with ProjectTask around what needs a project; ProjectPicker is
    // for dialogs. useProjectStatus() says whether the person has a project. See components/ProjectTabs.js and
    // projectsClient.js. ShareDialog is the reusable share-with-people/groups dialog.
    registerProjectsProvider, useProjectStatus, notifyProjectsChanged,
    // ui.TagPicker / ui.SupplierPicker: core's shared tags and suppliers (backend: coreApi.tags, coreApi.suppliers)
    ui: { TagPicker, SupplierPicker, HelpIcon, HelpTip, HelpMarkdown, ScreenHost, ProjectTabs, ProjectTask, ProjectLockedBanner, ProjectPicker, ShareDialog, UserPicker, GroupPicker, JobPositionPicker, SortHeader, ServerFolderPicker, DateInput, DateTimeInput,
        // true: the two date boxes call onChange on every text change while there is no date (core v0.1.248), so a page
        // can tell an emptied box from a wrong date. v0.1.247 has the boxes without this.
        dateInputReportsText: true },
    // Every date MFF shows is day month year (the user's order of 30/11/2026): coreApi.dates.formatDate /
    // formatDateTime / formatDateShort (dates.js), and ui.DateInput / ui.DateTimeInput instead of <input type="date">.
    dates,
    // ui.ServerFolderPicker: pick a folder under /home on the server, over a module route made by the backend's
    // coreApi.serverFolders. See components/ServerFolderPicker.js.
    // Every table sorts the same way: const table = useSortedRows(rows, columns, { rememberAs }); one
    // <ui.SortHeader table={table} column="x"> per column; render table.rows. naturalCompare/sortRows for other lists.
    useSortedRows, sortRows, naturalCompare,
    // The one shared drill-down pie + its data helpers (a module uses these, never its own copy)
    DrillDownPie, fetchSlices, normalizeSlices,
    // User help (docs/help/<module id>/, written by each module): the "Help" tab appears by itself; ui.HelpIcon is the
    // "?" next to a title or heading, ui.HelpTip the hover tip of a field or column, openHelp the side panel.
    openHelp,
    // for the module `help`: ui.HelpMarkdown previews an article; refreshHelp() after saving one, so it shows at once
    refreshHelp,
    getAllRoles: () => apiGet('/files/available-roles').then((res) => res.data.roles),
    getAllUsers: (params) => apiGet('/users', { params }).then((res) => res.data)
});

// Code-split major route components
const LoginPage = lazy(() => import('./LoginPage.js'));
const Dashboard = lazy(() => import('./Dashboard.js'));
const ResetPasswordPage = lazy(() => import('./ResetPasswordPage.js'));
const RegisterPage = lazy(() => import('./RegisterPage.js'));
const SearchPage = lazy(() => import('./SearchPage.js'));
const ReportsPage = lazy(() => import('./ReportsPage.js'));
const CollaborationPage = lazy(() => import('./CollaborationPage.js'));

function App() {
    // Browser tab title otherwise stays permanently as CRA's public/index.html
    // default ("React App") — nothing else in the app ever sets document.title.
    // Default 'standard' reproduces today's exact behavior (register route shown)
    // until the fetch resolves - see docs/MFF-Core_predetermined-mode.md.
    const [deploymentMode, setDeploymentMode] = useState('standard');
    useEffect(() => {
        getConfig().then(config => {
            if (config.bannerTitle) document.title = config.bannerTitle;
            setDeploymentMode(config.deploymentMode || 'standard');
        });
    }, []);

    // Modules that register a standalone page (registerMenuPage) need their own
    // <Route>, gated the same way Dashboard.js gates its module tabs — only when
    // the backend reports the module as active. Split by `fullscreen`: the
    // default (false/absent) nests inside the persistent shell (Layout) like
    // every core page; `fullscreen: true` opts out and renders bare, same as
    // the public routes below.
    const [activeModules, setActiveModules] = useState([]);
    // Until the list has arrived, an address with no route may be a module's own page: it is not redirected away
    // (a reload of that page would otherwise always end on the dashboard).
    const [modulesLoaded, setModulesLoaded] = useState(false);
    // Per-user list (see config/modules.js) - re-fetched when who is logged in changes,
    // so a module the new user has no access to has no <Route> either.
    useEffect(() => {
        // A failed fetch keeps the current list (config/modules.js retries and announces recovery).
        const load = () => getModules().then((mods) => { setActiveModules(mods); setModulesLoaded(true); }).catch(() => {});
        load();
        // Who is signed in changed: the list held here is someone else's (signed out, it names every module).
        const offReset = onModulesReset(() => { setActiveModules([]); setModulesLoaded(false); });
        const offChanged = onModulesChanged(load);
        return () => { offReset(); offChanged(); };
    }, []);
    const menuPageRoutes = getMenuPages().filter(page => {
        const mod = activeModules.find(m => m.id === page.moduleId);
        return !!mod && isPageAllowed(mod, page.pageKey);
    });
    const shellMenuPageRoutes = menuPageRoutes.filter(page => !page.fullscreen);
    // A part of a parent module is shown inside the parent's page (moduleParts.js): its own address leads there, and
    // the parent's hosting page gets the parts' sub-tabs.
    const { hosts } = partsLayout(activeModules);
    const pageElement = (page) => {
        const part = findPart(activeModules, { path: page.path });
        if (part) return <PartRedirect to={partLocation(part.host, part.part.key)} />;
        const group = hosts.get(page.moduleId);
        if (group && group.host.kind === 'page' && group.host.path === page.path) {
            return <HostWithParts group={group} component={page.component} helpPageKey={page.key} />;
        }
        return (
            <HelpTabbedPage moduleId={page.moduleId} pageKey={page.key} label={page.label}>
                <page.component />
            </HelpTabbedPage>
        );
    };
    const fullscreenMenuPageRoutes = menuPageRoutes.filter(page => page.fullscreen);

    return (
        <AuthProvider>
            <UpdateNotice />
            <BrowserRouter
                basename={process.env.REACT_APP_BASENAME}
                future={{
                    v7_startTransition: true,
                    v7_relativeSplatPath: true,
                }}
            >
                <a href="#main" className={styles.skipLink}>Skip to main content</a>
                <ErrorBoundary>
                    <Suspense fallback={<div role="status" aria-live="polite" style={{ marginTop: '100px', textAlign: 'center' }}>Loading...</div>}>
                        <main id="main" role="main" tabIndex={-1}>
                            <Routes>
                                {/* Public routes */}
                                <Route path="/login" element={<LoginPage />} />
                                {/* Self-registration doesn't exist in predetermined-mode deployments -
                                    accounts come only from install/generate-predetermined-users.js. */}
                                {deploymentMode !== 'predetermined' && (
                                    <Route path="/register" element={<RegisterWrapper />} />
                                )}
                                <Route path="/reset" element={<ResetWrapper />} />

                                {/* Protected routes */}
                                <Route element={<ProtectedRoute />}>
                                    {/* Persistent shell (banner + sidebar) - nested routes render inside
                                        it via Outlet, so the shell never unmounts between them. */}
                                    <Route element={<LayoutWrapper />}>
                                        <Route path="/dashboard" element={<Dashboard />} />
                                        <Route path="/search" element={<SearchPage />} />
                                        <Route path="/reports" element={<ReportsPage />} />
                                        <Route path="/collaboration" element={<CollaborationPage />} />
                                        {shellMenuPageRoutes.map(page => (
                                            <Route key={page.key} path={page.path} element={pageElement(page)} />
                                        ))}
                                    </Route>
                                    {/* fullscreen: true pages opt out of the shell entirely */}
                                    {fullscreenMenuPageRoutes.map(page => (
                                        <Route key={page.key} path={page.path} element={<><page.component /><HelpPanel overlay /></>} />
                                    ))}
                                </Route>

                                {/* Default redirect */}
                                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                                {/* Fallback */}
                                <Route path="*" element={<UnknownPath modulesLoaded={modulesLoaded} />} />
                            </Routes>
                        </main>
                    </Suspense>
                </ErrorBoundary>
            </BrowserRouter>
        </AuthProvider>
    );
}

// An address no route matches. A signed-out visitor goes to the login page by way of the dashboard, as before.
function UnknownPath({ modulesLoaded }) {
    const { isAuthenticated } = useAuth();
    if (isAuthenticated && !modulesLoaded) {
        return <div role="status" aria-live="polite" style={{ marginTop: '100px', textAlign: 'center' }}>Loading...</div>;
    }
    return <Navigate to="/dashboard" replace />;
}

// Wrapper to pass userData and logout to Layout using AuthContext - Layout
// renders the persistent shell (header + sidebar) and an <Outlet/> for
// whichever nested route (Dashboard, Search, a module's menu page, ...) is
// current, so this wrapper is now the parent for all of them, not just
// Dashboard specifically.
function LayoutWrapper() {
    const { userData, logout, isAuthenticated } = useAuth();
    const navigate = require('react-router-dom').useNavigate();

    const handleLogout = async () => {
        await logout();
        navigate('/login', { replace: true });
    };

    // Guard against null userData while context initializes
    if (!isAuthenticated) {
        return <Navigate to="/login" replace />;
    }
    if (!userData) {
        return (
            <div style={{ marginTop: '100px', textAlign: 'center' }}>Initializing session...</div>
        );
    }

    return <Layout userData={userData} onLogout={handleLogout} />;
}

export default App;

// Wrapper to render RegisterPage and handle cancel navigation
function RegisterWrapper() {
    const navigate = require('react-router-dom').useNavigate();
    const handleCancel = () => {
        navigate('/login', { replace: true });
    };
    return <RegisterPage onCancel={handleCancel} />;
}

// Wrapper to adapt query param token for ResetPasswordPage and navigate on complete
function ResetWrapper() {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const navigate = require('react-router-dom').useNavigate();
    const handleComplete = () => {
        navigate('/login', { replace: true });
    };
    return <ResetPasswordPage token={token} onComplete={handleComplete} />;
}
