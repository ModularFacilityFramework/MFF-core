import React, { useState, useEffect } from 'react';
import { Outlet } from 'react-router-dom';
import api, { buildFileUrl, buildPublicAssetUrl } from '../api/client';
import Sidebar from './Sidebar.js';
import { getConfig } from '../config/appConfig';
import { getModules, onModulesChanged } from '../config/modules';
import { nsKey } from '../config/storageKeys';
import { onAnnouncementsChanged, FOCUS_REFETCH_MIN_MS } from '../config/announcementsEvents';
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
    const [currentAnnouncementIndex, setCurrentAnnouncementIndex] = useState(0);
    const [activeModules, setActiveModules] = useState([]);
    const [accessiblePages, setAccessiblePages] = useState({});
    // False until the first (per-user) module list has arrived, so a page can tell
    // "module tabs not loaded yet" apart from "this user has no such module".
    const [modulesLoaded, setModulesLoaded] = useState(false);

    // Developer mode state - lives here (not Sidebar) because accessiblePages
    // below needs it too, and Sidebar/Outlet content are now siblings, not
    // parent/child, so it has to live at the level that's their common parent.
    const [viewAsRole, setViewAsRole] = useState('');
    const [viewAsUser, setViewAsUser] = useState('');
    const [allUsers, setAllUsers] = useState([]);
    const [availableRoles, setAvailableRoles] = useState([]);
    // Facility-wide header logo - hydrated from GET /app-branding below, not from this
    // viewer's own preferences. Lazy-initialized from localStorage (already a built URL,
    // see nsKey('facultyLogo')) only so there's something to paint before that fetch
    // resolves; the fetch below is what keeps it correct for a user who never set it
    // themselves.
    const [facultyLogoUrl, setFacultyLogoUrl] = useState(() => normalizePath(localStorage.getItem(nsKey('facultyLogo'))));

    const isDeveloper = userData?.roles?.some(role =>
        (typeof role === 'string' ? role : role.role) === 'developer'
    );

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
        return onModulesChanged(load);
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

    // Fetch accessible pages (re-fetch when developer mode changes)
    useEffect(() => {
        const fetchAccessiblePages = async () => {
            try {
                const res = await api.get('/page-access');
                if (res.data.success) {
                    const allPages = res.data.pages || [];

                    let rolesToCheck = [];
                    if (viewAsUser && isDeveloper) {
                        const selectedUser = allUsers.find(u => u.id === parseInt(viewAsUser));
                        if (selectedUser && selectedUser.roles) {
                            rolesToCheck = selectedUser.roles.map(r => typeof r === 'string' ? r : r.role);
                        }
                    } else if (viewAsRole && isDeveloper) {
                        rolesToCheck = [viewAsRole];
                    } else {
                        rolesToCheck = (userData?.roles || []).map(r => typeof r === 'string' ? r : r.role);
                    }

                    // developer/administrator/SUPERUSER_ROLE always see everything, same
                    // bypass the backend itself applies (GET /page-access/check,
                    // /my-pages) - read from the API response instead of hardcoding
                    // 'developer' here, so this never drifts from the backend again.
                    const lockedRoles = res.data.lockedRoles || ['developer'];
                    const isBypassed = rolesToCheck.some(role => lockedRoles.includes(role));

                    const pageMap = {};
                    allPages.forEach(page => {
                        if (!page.is_enabled) {
                            pageMap[page.page_key] = false;
                        } else if (isBypassed && !viewAsRole && !viewAsUser) {
                            pageMap[page.page_key] = true;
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
    }, [viewAsRole, viewAsUser, userData, isDeveloper, allUsers]);

    // Fetch all users and roles for developer mode
    useEffect(() => {
        if (isDeveloper) {
            const fetchUsersAndRoles = async () => {
                try {
                    const usersRes = await api.get('/users');
                    setAllUsers(usersRes.data || []);

                    const rolesRes = await api.get('/files/available-roles');
                    if (rolesRes.data.success) {
                        setAvailableRoles(rolesRes.data.roles || []);
                    }
                } catch (err) {
                    console.error('Error fetching users and roles:', err);
                }
            };
            fetchUsersAndRoles();
        }
    }, [isDeveloper]);

    const handleAnnouncementAnimationEnd = () => {
        if (announcements.length > 1) {
            setCurrentAnnouncementIndex((prevIndex) => (prevIndex + 1) % announcements.length);
        }
    };

    return (
        <div className={styles.appRoot}>
            {/* Header */}
            <header className={styles.appHeader}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {/* Faculty Logo in top left */}
                    {facultyLogoUrl ? (
                        <img
                            src={facultyLogoUrl}
                            alt="Faculty Logo"
                            style={{
                                height: '24px',
                                width: 'auto',
                                maxWidth: '70px',
                                objectFit: 'contain',
                                marginRight: '8px'
                            }}
                            onError={(e) => {
                                console.error('Faculty logo failed to load');
                                e.target.style.display = 'none';
                            }}
                        />
                    ) : (
                        <div style={{
                            height: '24px',
                            width: '24px',
                            backgroundColor: '#28a745',
                            borderRadius: '5px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'white',
                            fontSize: '9px',
                            fontWeight: 'bold',
                            marginRight: '8px'
                        }}>
                            {appConfig.appName}
                        </div>
                    )}
                    <h1 style={{ margin: 0, fontSize: '16px', lineHeight: 1.2 }}>{appConfig.bannerTitle}</h1>
                </div>

                {/* Announcement Banner in Header */}
                {announcements.length > 0 && (
                    <div style={{
                        backgroundColor: '#e7f3ff',
                        border: '1px solid #007bff',
                        borderRadius: '4px',
                        padding: '4px 10px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        minHeight: '24px',
                        maxWidth: '600px',
                        flex: 1,
                        margin: '0 12px',
                        overflow: 'hidden',
                        position: 'relative'
                    }}>
                        {announcements[currentAnnouncementIndex]?.image_file_id && announcements[currentAnnouncementIndex]?.file_name && (
                            <img
                                src={buildFileUrl(announcements[currentAnnouncementIndex]?.file_name)}
                                alt="Announcement"
                                style={{
                                    maxHeight: '18px',
                                    maxWidth: '40px',
                                    objectFit: 'contain',
                                    borderRadius: '3px',
                                    flexShrink: 0
                                }}
                            />
                        )}
                        <div style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            position: 'relative',
                            height: '14px'
                        }}>
                            <div
                                style={{
                                    fontSize: '12px',
                                    fontWeight: 'bold',
                                    color: '#333',
                                    whiteSpace: 'nowrap',
                                    position: 'absolute',
                                    top: 0,
                                    animation: 'scroll-text 15s linear',
                                    willChange: 'transform'
                                }}
                                onAnimationEnd={handleAnnouncementAnimationEnd}
                                key={currentAnnouncementIndex}
                            >
                                {announcements[currentAnnouncementIndex]?.content}
                            </div>
                        </div>
                        {announcements.length > 1 && (
                            <div style={{ fontSize: '9px', color: '#666', whiteSpace: 'nowrap', flexShrink: 0 }}>
                                {currentAnnouncementIndex + 1}/{announcements.length}
                            </div>
                        )}
                        <style>{`
                            @keyframes scroll-text {
                                from {
                                    transform: translateX(600px);
                                }
                                to {
                                    transform: translateX(-100%);
                                }
                            }
                        `}</style>
                    </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    {appConfig.version && (
                        <span style={{ fontSize: '11px', color: '#999' }}>
                            v{appConfig.version}{appConfig.commitCount ? `.${appConfig.commitCount}` : ''}
                        </span>
                    )}
                    <button
                        onClick={onLogout}
                        style={{
                            padding: '5px 10px',
                            fontSize: '13px',
                            backgroundColor: '#dc3545',
                            color: 'white',
                            border: 'none',
                            borderRadius: '4px',
                            cursor: 'pointer'
                        }}
                    >
                        Log Out
                    </button>
                </div>
            </header>

            {/* Config Error Warning */}
            {configError && (
                <div style={{
                    backgroundColor: '#fff3cd',
                    borderBottom: '2px solid #ffc107',
                    padding: '12px 20px',
                    color: '#856404',
                    fontWeight: 'bold',
                    textAlign: 'center'
                }}>
                    ⚠ Configuration Error: APP_NAME or APP_BANNER_TITLE not set in backend .env file. Please configure these values.
                </div>
            )}

            {/* Main Content */}
            <div style={{ display: 'flex', flex: 1 }}>
                {/* User Panel - Left Side */}
                <Sidebar
                    userData={userData}
                    isDeveloper={isDeveloper}
                    activeModules={activeModules}
                    viewAsRole={viewAsRole}
                    setViewAsRole={setViewAsRole}
                    viewAsUser={viewAsUser}
                    setViewAsUser={setViewAsUser}
                    availableRoles={availableRoles}
                    allUsers={allUsers}
                />

                {/* Routed content - swaps here, shell above never unmounts */}
                <Outlet context={{ userData, isDeveloper, activeModules, modulesLoaded, accessiblePages }} />
            </div>
        </div>
    );
}

export default Layout;
