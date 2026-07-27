import React, { useState, useEffect } from 'react';
import api, { buildFileUrl, buildPublicAssetUrl } from './api/client';
import UserTab from './setup/UserTab.js';
import PreferencesTab from './setup/PreferencesTab.js';
import FileUploadTab from './FileUploadTab.js';
import Tickets from './Tickets.js';
import Feedback from './Feedback.js';
import AnnouncementsTab from './AnnouncementsTab.js';
import { useRoles } from './hooks/useRoles';
import styles from './styles/AppLayout.module.css';
import { getConfig } from './config/appConfig';
import { getModules } from './config/modules';
import { getDashboardTabs } from './moduleSlots';

function Dashboard({ userData, onLogout }) {
    // All hooks must be called before any early returns
    const [activeTab, setActiveTab] = useState(() => {
        return localStorage.getItem('dashboardActiveTab') || 'setup';
    });
    const [activeSetupTab, setActiveSetupTab] = useState(() => {
        return localStorage.getItem('dashboardActiveSetupTab') || 'preferences';
    });
    const [activeSupportTab, setActiveSupportTab] = useState(() => {
        return localStorage.getItem('dashboardActiveSupportTab') || 'tickets';
    });
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [appConfig, setAppConfig] = useState({ appName: '[LOADING]', bannerTitle: '[LOADING]' });
    const [configError, setConfigError] = useState(false);
    const [announcements, setAnnouncements] = useState([]);
    const [currentAnnouncementIndex, setCurrentAnnouncementIndex] = useState(0);
    const [accessiblePages, setAccessiblePages] = useState({});
    const [activeModules, setActiveModules] = useState([]);

    // Developer mode states
    const [viewAsRole, setViewAsRole] = useState('');
    const [viewAsUser, setViewAsUser] = useState('');
    const [allUsers, setAllUsers] = useState([]);
    const [availableRoles, setAvailableRoles] = useState([]);

    // Use role helper (userData might be null initially, but that's ok for useRoles)
    const { canManageUsers } = useRoles(userData);

    // Check if user is developer
    const isDeveloper = userData?.roles?.some(role =>
        (typeof role === 'string' ? role : role.role) === 'developer'
    );

    // Module-provided dashboard tabs, filtered to modules the backend reports as active.
    // Empty (no tab bar entries, no crash) when no modules are installed.
    const moduleTabs = getDashboardTabs().filter(tab =>
        activeModules.some(m => m.id === tab.moduleId)
    );

    // Fetch app configuration
    useEffect(() => {
        getConfig()
            .then(config => {
                setAppConfig(config);
                // Check if config has error values
                if (config.appName === '[CONFIG ERROR]' || config.bannerTitle === '[CONFIG ERROR]') {
                    setConfigError(true);
                }
            })
            .catch(err => {
                console.error('Failed to load config:', err);
                setConfigError(true);
                // Set error config
                setAppConfig({ appName: '[CONFIG ERROR]', bannerTitle: '[CONFIG ERROR]' });
            });
    }, []);

    // Load custom favicon if saved
    useEffect(() => {
        const updateFavicon = (url) => {
            // Remove existing favicon links
            const existingLinks = document.querySelectorAll('link[rel*="icon"]');
            existingLinks.forEach(link => link.remove());

            // Create new favicon link
            const link = document.createElement('link');
            link.rel = 'icon';
            link.href = url;
            document.head.appendChild(link);

            // Also update apple-touch-icon
            const appleLink = document.createElement('link');
            appleLink.rel = 'apple-touch-icon';
            appleLink.href = url;
            document.head.appendChild(appleLink);
        };

        const loadFavicon = async () => {
            try {
                // Check localStorage first for performance
                const cachedFavicon = localStorage.getItem('faviconUrl');
                if (cachedFavicon) {
                    updateFavicon(cachedFavicon);
                }

                // Fetch latest preferences to ensure sync
                const response = await api.get('/user-preferences');
                if (response.data?.favicon_path) {
                    const url = buildPublicAssetUrl(response.data.favicon_path);

                    if (url !== cachedFavicon) {
                        localStorage.setItem('faviconUrl', url);
                        updateFavicon(url);
                    }
                }
            } catch (err) {
                console.error('Error loading favicon:', err);
            }
        };

        loadFavicon();
    }, []);

    // Fetch active modules (module registry) — [] when none are installed
    useEffect(() => {
        getModules()
            .then(setActiveModules)
            .catch(err => console.error('Failed to load modules:', err));
    }, []);

    // Fetch announcements
    useEffect(() => {
        const fetchAnnouncements = async () => {
            try {
                const res = await api.get('/announcements');
                const activeAnnouncements = res.data || [];
                setAnnouncements(activeAnnouncements);
            } catch (err) {
                console.error('Error fetching announcements:', err);
            }
        };
        fetchAnnouncements();
    }, []);

    // Fetch accessible pages (re-fetch when developer mode changes)
    useEffect(() => {
        const fetchAccessiblePages = async () => {
            try {
                // Get all pages
                const res = await api.get('/page-access');
                if (res.data.success) {
                    const allPages = res.data.pages || [];

                    // Determine which roles to check
                    let rolesToCheck = [];

                    if (viewAsUser && isDeveloper) {
                        // View as specific user - get their roles
                        const selectedUser = allUsers.find(u => u.id === parseInt(viewAsUser));
                        if (selectedUser && selectedUser.roles) {
                            rolesToCheck = selectedUser.roles.map(r => typeof r === 'string' ? r : r.role);
                        }
                    } else if (viewAsRole && isDeveloper) {
                        // View as specific role
                        rolesToCheck = [viewAsRole];
                    } else {
                        // Normal mode - use current user roles
                        rolesToCheck = (userData?.roles || []).map(r => typeof r === 'string' ? r : r.role);
                    }

                    // Developer always sees everything unless explicitly testing
                    const isDev = rolesToCheck.includes('developer');

                    // Filter pages based on roles
                    const pageMap = {};
                    allPages.forEach(page => {
                        if (!page.is_enabled) {
                            pageMap[page.page_key] = false;
                        } else if (isDev && !viewAsRole && !viewAsUser) {
                            // Developer in normal mode sees everything
                            pageMap[page.page_key] = true;
                        } else if (!page.allowed_roles) {
                            // No restrictions - all users can see
                            pageMap[page.page_key] = true;
                        } else {
                            // Check if user has any of the allowed roles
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

    // Switch to next announcement when animation completes
    const handleAnnouncementAnimationEnd = () => {
        if (announcements.length > 1) {
            setCurrentAnnouncementIndex((prevIndex) => {
                return (prevIndex + 1) % announcements.length;
            });
        }
    };


    useEffect(() => {
        const fetchData = async () => {
            try {
                setLoading(true);
                setError('');

                // Check if user can manage users (inline to avoid dependency issues)
                const rolesArr = Array.isArray(userData?.roles) ? userData.roles : [];
                // Support roles as strings or objects with { role }
                const roleName = (r) => (typeof r === 'string' ? r : r?.role);
                const userCanManageUsers = rolesArr.some(r =>
                    ['developer', 'administrator', 'facility_manager', 'facility_staff'].includes(roleName(r))
                );

                // Fetch users if the current user can manage users
                if (userCanManageUsers) {
                    try {
                        const usersRes = await api.get('/users', { cache: true, ttl: 30000 });
                        // Expecting shape { success: true, users: [...] }
                        setUsers(usersRes.data?.users || []);
                    } catch (userError) {
                        console.error('Failed to fetch users:', userError);
                        // Don't set a general error for users - they might not have permission
                        if (userError.response && userError.response.status === 401) {
                            onLogout();
                        }
                    }
                }
            } catch (error) {
                setError('Failed to load data. Please try again.');
                // If unauthorized, logout
                if (error.response && error.response.status === 401) {
                    onLogout();
                }
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, []); // Only run once on mount

    // Save active tab to localStorage when it changes
    useEffect(() => {
        localStorage.setItem('dashboardActiveTab', activeTab);
    }, [activeTab]);

    useEffect(() => {
        localStorage.setItem('dashboardActiveSetupTab', activeSetupTab);
    }, [activeSetupTab]);

    useEffect(() => {
        localStorage.setItem('dashboardActiveSupportTab', activeSupportTab);
    }, [activeSupportTab]);

    // Guard against 'undefined'/'null' string values stored in localStorage
    const normalizePath = (val) => {
        if (!val) return '';
        const s = String(val).trim();
        if (!s || s.toLowerCase() === 'undefined' || s.toLowerCase() === 'null') return '';
        return s;
    };

    // Defensive: if userData is not yet available, show a lightweight loader.
    // Kept after all hooks above so hook call order stays constant across renders.
    if (!userData) {
        return <div style={{ marginTop: '100px', textAlign: 'center' }}>Loading dashboard...</div>;
    }

    return (
        <div className={styles.appRoot}>
            {/* Header */}
            <header className={styles.appHeader}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '15px' }}>
                    {/* Faculty Logo in top left */}
                    {buildPublicAssetUrl(normalizePath(localStorage.getItem('facultyLogo'))) ? (
                        <img
                            src={buildPublicAssetUrl(normalizePath(localStorage.getItem('facultyLogo')))}
                            alt="Faculty Logo"
                            style={{
                                height: '50px',
                                width: 'auto',
                                maxWidth: '120px',
                                objectFit: 'contain',
                                marginRight: '15px'
                            }}
                            onError={(e) => {
                                console.error('Faculty logo failed to load');
                                e.target.style.display = 'none';
                            }}
                        />
                    ) : (
                        <div style={{
                            height: '50px',
                            width: '50px',
                            backgroundColor: '#28a745',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: 'white',
                            fontSize: '14px',
                            fontWeight: 'bold',
                            marginRight: '15px'
                        }}>
                            {appConfig.appName}
                        </div>
                    )}
                    <h1>{appConfig.bannerTitle}</h1>
                </div>

                {/* Announcement Banner in Header */}
                {announcements.length > 0 && (
                    <div style={{
                        backgroundColor: '#e7f3ff',
                        border: '2px solid #007bff',
                        borderRadius: '6px',
                        padding: '10px 15px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '15px',
                        minHeight: '50px',
                        maxWidth: '600px',
                        flex: 1,
                        margin: '0 20px',
                        overflow: 'hidden',
                        position: 'relative'
                    }}>
                        {announcements[currentAnnouncementIndex]?.image_file_id && announcements[currentAnnouncementIndex]?.file_name && (
                            <img
                                src={buildFileUrl(announcements[currentAnnouncementIndex]?.file_name)}
                                alt="Announcement"
                                style={{
                                    maxHeight: '40px',
                                    maxWidth: '80px',
                                    objectFit: 'contain',
                                    borderRadius: '4px',
                                    flexShrink: 0
                                }}
                            />
                        )}
                        <div style={{
                            flex: 1,
                            minWidth: 0,
                            overflow: 'hidden',
                            position: 'relative',
                            height: '20px'
                        }}>
                            <div
                                style={{
                                    fontSize: '16px',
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
                            <div style={{ fontSize: '11px', color: '#666', whiteSpace: 'nowrap', flexShrink: 0 }}>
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
                    <button
                        onClick={onLogout}
                        style={{
                            padding: '8px 16px',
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

                {/* Tab Content - Right Side */}
                <div style={{ flex: 1, padding: '0', display: 'flex', flexDirection: 'column' }}>
                    {/* Tab Navigation */}
                    <div style={{ display: 'flex', borderBottom: '1px solid #ddd' }}>
                        {accessiblePages['setup'] !== false && (
                            <div
                                onClick={() => setActiveTab('setup')}
                                style={{
                                    padding: '15px 25px',
                                    cursor: 'pointer',
                                    backgroundColor: activeTab === 'setup' ? '#f8f9fa' : 'transparent',
                                    borderBottom: activeTab === 'setup' ? '2px solid #007bff' : 'none',
                                    fontWeight: activeTab === 'setup' ? 'bold' : 'normal'
                                }}
                            >
                                Setup
                            </div>
                        )}
                        {accessiblePages['support'] !== false && (
                            <div
                                onClick={() => setActiveTab('support')}
                                style={{
                                    padding: '15px 25px',
                                    cursor: 'pointer',
                                    backgroundColor: activeTab === 'support' ? '#f8f9fa' : 'transparent',
                                    borderBottom: activeTab === 'support' ? '2px solid #007bff' : 'none',
                                    fontWeight: activeTab === 'support' ? 'bold' : 'normal'
                                }}
                            >
                                Support
                            </div>
                        )}
                        {canManageUsers && accessiblePages['users'] !== false && (
                            <div
                                onClick={() => setActiveTab('users')}
                                style={{
                                    padding: '15px 25px',
                                    cursor: 'pointer',
                                    backgroundColor: activeTab === 'users' ? '#f8f9fa' : 'transparent',
                                    borderBottom: activeTab === 'users' ? '2px solid #007bff' : 'none',
                                    fontWeight: activeTab === 'users' ? 'bold' : 'normal'
                                }}
                            >
                                Users & Groups
                            </div>
                        )}
                        {moduleTabs.map(tab => (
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
            </div>
        </div>
    );
}

export default Dashboard;
