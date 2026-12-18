import React, { useState, useEffect } from 'react';
import { Outlet, Link, useLocation } from 'react-router-dom';
import api, { buildPublicAssetUrl } from '../api/client';
import Sidebar from './Sidebar.js';
import UserBadge from './UserBadge';
import { ShellProvider } from './shellContext';
import { getConfig } from '../config/appConfig';
import { useAuth } from '../context/AuthContext';
import { getModules, onModulesChanged, onModulesReset } from '../config/modules';
import { nsKey } from '../config/storageKeys';
import AnnouncementBanner from './AnnouncementBanner';
import ViewAsBar, { viewAsDescription } from './ViewAsBar';
import { onAnnouncementsChanged, FOCUS_REFETCH_MIN_MS } from '../config/announcementsEvents';
import { usePageState } from '../hooks/usePageState';
import { getDashboardTabs, getMenuPages } from '../moduleSlots';
import { useActiveDashboardTab } from '../dashboardTabState';
import { currentPageOptions, focusKeyAction } from '../focusMode';
import { useActivePart } from '../activePart';
import { useShell } from './shellContext';
import HelpPanel from '../userHelp/HelpPanel';
import RequestHost from './RequestButton';
import styles from '../styles/AppLayout.module.css';

// Guard against 'undefined'/'null' string values stored in localStorage
const normalizePath = (val) => {
    if (!val) return '';
    const s = String(val).trim();
    if (!s || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'null') return '';
    return s;
};

// Persistent app shell (header + sidebar) - rendered once by App.js around every
// protected route via <Outlet/>, so it never unmounts on navigation. Everything
// here used to live inside Dashboard.js, which meant only Dashboard itself had
// the shell and every other route (Search/Reports/Collaboration, any
// registerMenuPage page) rendered as a bare full-page replacement with no way
// back. Owns state that more than one route needs (accessiblePages, isDeveloper,
// dev-mode "view as" controls, activeModules) and hands it to whichever route is
// current via Outlet's context, since Sidebar and the routed content both need it.
function Layout({ userData, onLogout }) {
    const [appConfig, setAppConfig] = useState({ appName: '[LOADING]', bannerTitle: '[LOADING]' });
    const [configError, setConfigError] = useState(false);
    const [announcements, setAnnouncements] = useState([]);
    const [activeModules, setActiveModules] = useState([]);
    const [accessiblePages, setAccessiblePages] = useState({});
    // False until the first (per-user) module list has arrived, so a page can tell
    // "module tabs not loaded yet" apart from "this user has no such module".
    const [modulesLoaded, setModulesLoaded] = useState(false);

    // Developer "view as": the selection lives in AuthContext (api/client.js makes every request go out as
    // the chosen user/role, and `userData` here is already that viewed identity). Layout only offers the
    // controls, and only to the person who really is a developer - never to whoever is being previewed.
    const { realUserData, viewAs, viewAsReady, startViewAs, stopViewAs } = useAuth();
    const viewedUser = viewAsReady ? userData?.user : null;
    const viewAsRole = viewAs?.role || '';
    const viewAsUser = viewAs?.userId !== undefined ? String(viewAs.userId) : '';
    const setViewAsRole = (role) => (role ? startViewAs({ role }) : stopViewAs());
    const setViewAsUser = (id) => (id ? startViewAs({ userId: Number(id) }) : stopViewAs());
    const [allUsers, setAllUsers] = useState([]);
    const [availableRoles, setAvailableRoles] = useState([]);
    // Facility-wide header logo - hydrated from GET /app-branding below, not from this
    // viewer's own preferences. Lazy-initialized from localStorage (already a built URL,
    // see nsKey('facultyLogo')) only so there's something to paint before that fetch
    // resolves; the fetch below is what keeps it correct for a user who never set it
    // themselves.
    const [facultyLogoUrl, setFacultyLogoUrl] = useState(() => normalizePath(localStorage.getItem(nsKey('facultyLogo'))));
    // The logo URL that failed to load: a different URL (the fetched one after a stale cached one) gets a fresh try.
    const [failedLogoUrl, setFailedLogoUrl] = useState('');

    const hasDeveloperRole = (data) => !!data?.roles?.some(role =>
        (typeof role === 'string' ? role : role.role) === 'developer'
    );
    // Who is actually logged in (controls) vs. who the screen is currently showing (everything else).
    const isRealDeveloper = hasDeveloperRole(realUserData || userData);
    const isDeveloper = hasDeveloperRole(userData);

    // The tab title says it too, so a second tab or a window switch can never hide that a preview is running.
    useEffect(() => {
        if (!viewAs) return undefined;
        const original = document.title;
        document.title = `[Viewing as ${viewAsDescription(viewAs, viewedUser)}] ${original}`;
        return () => { document.title = original; };
    }, [viewAs, viewedUser]);

    // Fetch app configuration
    useEffect(() => {
        getConfig()
            .then(config => {
                setAppConfig(config);
                if (config.appName === '[CONFIG ERROR]' || config.bannerTitle === '[CONFIG ERROR]') {
                    setConfigError(true);
                }
            })
            .catch(err => {
                console.error('Failed to load config:', err);
                setConfigError(true);
                setAppConfig({ appName: '[CONFIG ERROR]', bannerTitle: '[CONFIG ERROR]' });
            });
    }, []);

    // Load facility-wide branding: browser-tab favicon and the header logo. These are
    // facility settings an admin sets once for everyone (GET /app-branding, public,
    // unauthenticated), not this viewer's own preferences - fetching the viewer's own
    // GET /user-preferences here used to mean nobody but the admin who personally set it
    // on their own account ever actually saw it.
    useEffect(() => {
        const updateFaviconLink = (url) => {
            const existingLinks = document.querySelectorAll('link[rel*="icon"]');
            existingLinks.forEach(link => link.remove());

            const link = document.createElement('link');
            link.rel = 'icon';
            link.href = url;
            document.head.appendChild(link);

            const appleLink = document.createElement('link');
            appleLink.rel = 'apple-touch-icon';
            appleLink.href = url;
            document.head.appendChild(appleLink);
        };

        const loadBranding = async () => {
            try {
                const cachedFavicon = localStorage.getItem(nsKey('faviconUrl'));
                if (cachedFavicon) {
                    updateFaviconLink(cachedFavicon);
                }

                const response = await api.get('/app-branding');
                const data = response.data || {};

                if (data.faviconPath) {
                    const url = buildPublicAssetUrl(data.faviconPath);
                    if (url !== cachedFavicon) {
                        localStorage.setItem(nsKey('faviconUrl'), url);
                        updateFaviconLink(url);
                    }
                } else {
                    localStorage.removeItem(nsKey('faviconUrl'));
                }

                if (data.facultyLogoPath) {
                    const url = buildPublicAssetUrl(data.facultyLogoPath);
                    localStorage.setItem(nsKey('facultyLogo'), url);
                    setFacultyLogoUrl(url);
                } else {
                    localStorage.removeItem(nsKey('facultyLogo'));
                    setFacultyLogoUrl('');
                }
            } catch (err) {
                console.error('Error loading app branding:', err);
            }
        };

        loadBranding();
    }, []);

    // Fetch active modules (module registry) — [] when none are installed
    // The list is per user (modules this user has not been granted are left out by the
    // backend), so it is re-fetched whenever the logged-in user changes.
    useEffect(() => {
        const load = () => getModules()
            .then(list => { setActiveModules(list); setModulesLoaded(true); })
            .catch(err => console.error('Failed to load modules:', err));
        load();
        // Who is signed in (or viewed) changed: the old user's modules must not stay in the sidebar or tab bar.
        const offReset = onModulesReset(() => { setActiveModules([]); setModulesLoaded(false); });
        const offChanged = onModulesChanged(load);
        return () => { offReset(); offChanged(); };
    }, []);

    // Fetch announcements: on load and login, when the window regains focus (at most once a minute), and
    // whenever the announcements tab saves/suspends/deletes one - so the banner never needs a page reload.
    const loggedInUserId = userData?.user?.id ?? userData?.id;
    useEffect(() => {
        let lastFetch = 0;
        const fetchAnnouncements = async () => {
            lastFetch = Date.now();
            try {
                const res = await api.get('/announcements');
                setAnnouncements(res.data || []);
            } catch (err) {
                console.error('Error fetching announcements:', err);
            }
        };
        const onFocus = () => { if (Date.now() - lastFetch >= FOCUS_REFETCH_MIN_MS) fetchAnnouncements(); };
        fetchAnnouncements();
        window.addEventListener('focus', onFocus);
        const unsubscribe = onAnnouncementsChanged(fetchAnnouncements);
        return () => { window.removeEventListener('focus', onFocus); unsubscribe(); };
    }, [loggedInUserId]);

    // Fetch accessible pages (re-fetch when the viewed identity changes). Roles come from `userData`, which
    // is the previewed user/role while a developer is viewing as one - the same roles the server now
    // evaluates for every request, so this can never drift from a real login of that user.
    useEffect(() => {
        const fetchAccessiblePages = async () => {
            try {
                const res = await api.get('/page-access');
                if (res.data.success) {
                    const allPages = res.data.pages || [];
                    const rolesToCheck = (userData?.roles || []).map(r => typeof r === 'string' ? r : r.role);

                    // developer/administrator/SUPERUSER_ROLE always see everything, same
                    // bypass the backend itself applies - read from the API response instead of hardcoding
                    // 'developer' here, so this never drifts from the backend again.
                    const lockedRoles = res.data.lockedRoles || ['developer'];
                    const isBypassed = rolesToCheck.some(role => lockedRoles.includes(role));

                    const pageMap = {};
                    allPages.forEach(page => {
                        if (isBypassed) {
                            pageMap[page.page_key] = true;
                        } else if (!page.is_enabled) {
                            pageMap[page.page_key] = false;
                        } else if (!page.allowed_roles) {
                            pageMap[page.page_key] = true;
                        } else {
                            const allowedRoles = page.allowed_roles.split(',').map(r => r.trim());
                            pageMap[page.page_key] = rolesToCheck.some(role => allowedRoles.includes(role));
                        }
                    });

                    setAccessiblePages(pageMap);
                }
            } catch (err) {
                console.error('Error fetching accessible pages:', err);
            }
        };
        fetchAccessiblePages();
    }, [userData]);

    // The menu is folded to 48 px of icons or not, and which module pages are in Focus mode - both kept per user.
    const [folded, setFolded] = usePageState('core.menu.folded', false, (v) => typeof v === 'boolean');
    const [focusMap, setFocusMap] = usePageState('core.focus', {}, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
    const location = useLocation();
    const shownTabKey = useActiveDashboardTab();
    // The page open now, when it is a module's: its label, whether it can go into Focus mode, whether it is a viewer.
    const openPage = currentPageOptions({
        pathname: location.pathname, tabKey: shownTabKey,
        dashboardTabs: getDashboardTabs(), menuPages: getMenuPages(), activeModules
    });
    // Inside a parent module's page a part may be open (moduleParts.js): its own Focus / viewer choices apply.
    const activePart = useActivePart();
    const page = openPage && activePart && openPage.moduleId === activePart.parentId
        ? { moduleId: activePart.part.moduleId, label: activePart.part.label, focus: activePart.part.focus, viewer: activePart.part.viewer }
        : openPage;
    const focusable = !!(page && page.focus);
    const focused = focusable && focusMap[page.moduleId] === true;
    const setFocused = (on) => {
        if (!page) return;
        setFocusMap((map) => {
            const next = { ...map };
            if (on) next[page.moduleId] = true; else delete next[page.moduleId];
            return next;
        });
    };
    // F (when no field has the focus) toggles Focus mode on a page that offers it; Esc leaves it.
    const keyState = React.useRef({});
    keyState.current = { focusable, focused, setFocused };
    useEffect(() => {
        const onKey = (event) => {
            const { focusable: can, focused: on, setFocused: set } = keyState.current;
            const action = focusKeyAction(event, { focusable: can, focused: on });
            if (!action) return;
            event.preventDefault();
            set(action === 'toggle' ? !on : false);
        };
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);

    // Fetch all users and roles for developer mode
    useEffect(() => {
        if (isRealDeveloper) {
            const fetchUsersAndRoles = async () => {
                try {
                    // always as the real developer, even if a preview is already running
                    const usersRes = await api.get('/users', { __realToken: true });
                    setAllUsers(usersRes.data || []);

                    const rolesRes = await api.get('/files/available-roles', { __realToken: true });
                    if (rolesRes.data.success) {
                        setAvailableRoles(rolesRes.data.roles || []);
                    }
                } catch (err) {
                    console.error('Error fetching users and roles:', err);
                }
            };
            fetchUsersAndRoles();
        }
    }, [isRealDeveloper]);

    return (
        <div className={styles.appRoot}>
            {/* Impossible to miss: a preview is read-only and lives in this tab only */}
            <ViewAsBar viewAs={viewAs} viewedUser={viewedUser} onReset={stopViewAs} />

            {/* Header: navy, 32 px, one line. Hidden (not removed) in Focus mode, so nothing in it loses its state. */}
            <header className={`${styles.appHeader} ${focused ? styles.hidden : ''}`} data-testid="app-header">
                <div className={styles.headerBrand}>
                    {/* Faculty Logo in top left */}
                    {facultyLogoUrl && facultyLogoUrl !== failedLogoUrl ? (
                        <img
                            src={facultyLogoUrl}
                            alt="Faculty Logo"
                            className={styles.headerLogo}
                            onError={() => {
                                console.error('Faculty logo failed to load');
                                setFailedLogoUrl(facultyLogoUrl);
                            }}
                        />
                    ) : (
                        <div className={styles.headerLogoFallback}>{appConfig.appName}</div>
                    )}
                    <h1 className={styles.headerTitle}>{appConfig.bannerTitle}</h1>
                </div>

                {/* Announcement Banner in Header: a gold pill, cycles through every active announcement, forever */}
                <AnnouncementBanner announcements={announcements} />

                <div className={styles.headerRight}>
                    {focusable && (
                        <button type="button" className={styles.headerButton} onClick={() => setFocused(true)}
                            title="Focus mode: hide the header, the menu and the tabs (F key; Esc leaves it)" aria-label="Focus mode">
                            <span aria-hidden="true">⤢</span> Focus
                        </button>
                    )}
                    <Link to="/search" className={styles.headerButton} title="Search" aria-label="Search">
                        <span aria-hidden="true">⌕</span>
                    </Link>
                    {appConfig.version && (
                        <span className={styles.headerVersion}>
                            v{appConfig.version}{appConfig.commitCount ? `.${appConfig.commitCount}` : ''}
                        </span>
                    )}
                    <UserBadge user={userData?.user} />
                    <button type="button" className={styles.headerButton} onClick={onLogout}>
                        Log Out
                    </button>
                </div>
            </header>

            {/* The one box of "Request a feature or change" (its button is part of every help "?") */}
            <RequestHost savedClassName={styles.requestSaved} />

            {/* Config Error Warning */}
            {configError && !focused && (
                <div style={{
                    backgroundColor: 'var(--warn-soft)',
                    borderBottom: '2px solid var(--accent)',
                    padding: '6px 12px',
                    color: 'var(--status-warn)',
                    fontWeight: 'bold',
                    textAlign: 'center'
                }}>
                    ⚠ Configuration Error: APP_NAME or APP_BANNER_TITLE not set in backend .env file. Please configure these values.
                </div>
            )}

            <ShellProvider focus={focused} viewer={!!(page && page.viewer)}>
                {focused && <FocusBar label={page.label} onExit={() => setFocused(false)} />}

                {/* Main Content */}
                <div className={styles.appBody}>
                    {/* The left menu */}
                    <div className={focused ? styles.hidden : undefined} style={{ display: focused ? undefined : 'flex' }}>
                        <Sidebar
                            userData={userData}
                            isDeveloper={isRealDeveloper}
                            activeModules={activeModules}
                            viewAsRole={viewAsRole}
                            setViewAsRole={setViewAsRole}
                            viewAsUser={viewAsUser}
                            setViewAsUser={setViewAsUser}
                            availableRoles={availableRoles}
                            allUsers={allUsers}
                            folded={folded}
                            onToggleFold={() => setFolded(!folded)}
                        />
                    </div>

                    {/* Routed content - swaps here, shell above never unmounts. The box takes the rest of the row and
                        may be narrower than what is in it (minWidth 0), so a wide table scrolls here instead of widening the
                        whole page. A page is stacked in it from the top, whether it returns one element or several. */}
                    <div className={styles.appPage}>
                        <Outlet context={{ userData, isDeveloper, activeModules, modulesLoaded, accessiblePages }} />
                    </div>

                    {/* The help side panel (coreApi.ui.HelpIcon / HelpTip): stays open across pages */}
                    <HelpPanel />
                </div>
            </ShellProvider>
        </div>
    );
}

// Focus mode's two marks: a 3 px brand line at the very top and a small pill (module - project - exit) that brings the
// bars back. Esc does the same. The project is the one the page's ProjectTabs reports (shellContext.js).
function FocusBar({ label, onExit }) {
    const { projectLabel } = useShell();
    return (
        <>
            <div className={styles.focusLine} data-testid="focus-line" />
            <div className={styles.focusPill} data-testid="focus-pill" role="group" aria-label="Focus mode">
                <span className={styles.focusPillName}>{label}</span>
                {projectLabel && <span className={styles.focusPillProject}>{projectLabel}</span>}
                <button type="button" className={styles.focusPillExit} onClick={onExit} title="Leave Focus mode (Esc)">⤡ exit</button>
            </div>
        </>
    );
}

export default Layout;
