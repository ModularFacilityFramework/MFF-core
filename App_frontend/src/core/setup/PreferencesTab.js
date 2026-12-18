import React, { useState, useEffect } from 'react';
import { formatDateTime } from '../dates';
import { userOptionLabel, sortUsersByName } from '../userOptions';
import PeopleBoxes from '../components/PeopleBoxes';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import api, { buildFileUrl, buildPublicAssetUrl, errorMessage } from '../api/client';
import { getConfigSync } from '../config/appConfig';
import { getModules, onModulesChanged } from '../config/modules';
import { useModulesUnreachable } from '../hooks/useModulesStatus';
import AccessSummary, { PageAccessSummary } from './access/AccessSummary';
import AccessEditor from './access/AccessEditor';
import { useRoles, canListUsers } from '../hooks/useRoles';
import { usePageState } from '../hooks/usePageState';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import { nsKey } from '../config/storageKeys';
import { useHoldReload } from '../hooks/useHoldReload';
import { reloadNow } from '../appUpdate';
import { HelpIcon } from '../userHelp/HelpIcon';
import UpdateStepResults from './UpdateStepResults';

const RECIPIENT_BOXES = [{ key: 'in', title: 'Recipients', empty: 'No users selected' }];

// What a module with no grants means: closed to everyone but developer/administrator until an admin opens it.
const MODULE_LOCKED_LABEL = '🔒 Developer/administrator only - grant roles or users to open it';

// A module can narrow itself or a page to its own list of users (coreApi.registerAccessRestriction). The grants shown
// here still apply, but only to those users - an admin must not read them as the whole answer.
const ModuleLimitNote = ({ what }) => (
    <div style={{ width: '100%', fontSize: '11px', color: 'var(--status-warn)', marginTop: '2px' }}>
        ⚠️ The module itself also limits who may use this {what}: someone granted here may still be refused (never a developer or administrator).
    </div>
);

// A private module: the module's own list of accounts is the whole answer, developers and administrators included.
// Nothing about it can be set here.
const PrivateAccess = () => (
    <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>🔒 Private: only the accounts the module names (fixed, no role has it by itself)</span>
);

// For sorting an "Access" column: the names shown as chips; nothing granted is an empty value (sorts last).
const grantedNames = (granted, lockedRoles = []) => [
    ...(granted?.roles || []).filter((r) => !lockedRoles.includes(r.name)),
    ...(granted?.groups || []),
    ...(granted?.users || [])
].map((g) => g.name);
const rolesGranted = (page) => ({ roles: (page.allowed_roles || '').split(',').map(r => r.trim()).filter(Boolean).map(name => ({ name })) });
// A core page only developer/administrator can open: switched off, or a list that names no other role.
const closedToOthers = (page, lockedRoles) => {
    const { roles } = rolesGranted(page);
    return !page.is_enabled || (roles.length > 0 && roles.every((r) => lockedRoles.includes(r.name)));
};
const textColumn = (value) => ({ value, type: 'text' });
// The pages that matched a search, with the pages above them and the pages under them (the list is a tree).
const pagesWithKin = (all, matched) => {
    const byKey = new Map(all.map((p) => [p.page_key, p]));
    const keep = new Set();
    const addUp = (p) => { for (let at = p; at && !keep.has(at.page_key); at = byKey.get(at.parent_key)) keep.add(at.page_key); };
    const addDown = (key) => all.forEach((p) => { if (p.parent_key === key && !keep.has(p.page_key)) { keep.add(p.page_key); addDown(p.page_key); } });
    matched.forEach((p) => { addUp(p); addDown(p.page_key); });
    return all.filter((p) => keep.has(p.page_key));
};
// When a database backup was made, read from its file name ("core_2026-11-30T14-05-09-123Z.sql.gz", a UTC time). The
// name itself is never shown: it holds the date year first.
export const backupTaken = (filename) => {
    const m = /_(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-\d+)?Z\.sql\.gz$/.exec(String(filename));
    return (m && formatDateTime(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`)) || 'date not known';
};

const updateResultText = (m) => (m.status === 'failed' ? `failed (${m.step}): ${m.message}`
    : m.status === 'done' ? `updated${m.message ? ` - ${m.message}` : ''}`
        : m.status === 'running' ? `${m.step}...` : 'waiting');

function PreferencesTab({ userData, accessiblePages = {} }) {
    const { canManageUsers, hasAnyRole } = useRoles(userData);
    const [error, setError] = useState('');

    // Sub-section navigation
    // Remembered per user (pageState.js): the section, the Page Access module tab, the open/closed module editor and
    // the tester form values.
    const [activeSubTab, setActiveSubTab] = usePageState('core.preferences.tab', 'notifications');

    const [preferences, setPreferences] = useState({
        faculty_logo_file_id: null,
        user_image_file_id: null,
        favicon_file_id: null,
        login_logo_file_id: null,
        theme: 'light',
        language: 'en',
        notifications: true,
        auto_save: true,
        default_view: 'facilities',
        ticket_notification_user_ids: '',
        project_info_user_ids: '',
        user_management_user_ids: ''
    });

    // Image handling states
    const [facultyLogo, setFacultyLogo] = useState('');
    const [userImage, setUserImage] = useState('');
    const [favicon, setFavicon] = useState('');
    const [loginLogo, setLoginLogo] = useState('');
    const [userFiles, setUserFiles] = useState([]);
    const [allUsers, setAllUsers] = useState([]);

    // Page access state
    const [pages, setPages] = useState([]);
    const [loadingPages, setLoadingPages] = useState(false);
    // The access editors open in a dialog over the page (the user's rule 4a); which one is open is remembered per user,
    // so the dialog is still open after a reload.
    const [corePageEditing, setCorePageEditing] = usePageState('core.preferences.corePageEditing', null, (v) => v === null || typeof v === 'number');
    // developer/administrator (+ SUPERUSER_ROLE) - always has access, shown as locked
    // chips everywhere access is displayed. Picked up from whichever access-related
    // fetch runs first (fetchPages or fetchAccessSummary both carry it).
    const [lockedRoles, setLockedRoles] = useState([]);

    // Handle sub-tab changes
    const handleSubTabChange = (subTab) => {
        setActiveSubTab(subTab);
    };

    const fetchAllUsers = async () => {
        try {
            const response = await api.get('/users');
            const users = Array.isArray(response.data) ? response.data : (response.data?.users || []);
            setAllUsers(users);
        } catch (err) {
            console.error('Error fetching users:', err);
            setAllUsers([]);
        }
    };

    const fetchUserFiles = async () => {
        try {
            const response = await api.get('/files', { cache: true, ttl: 60000 });

            // Get all files and filter for images
            const allFiles = response.data || [];
            const imageFiles = allFiles.filter(file => {
                // Check multiple possible fields for image type
                const hasImageCategory = file.file_category === 'image';
                const hasImageType = file.file_type && file.file_type.startsWith('image/');
                const hasImageMimetype = file.mimetype && file.mimetype.startsWith('image/');
                const hasImageExtension = file.original_name && /\.(jpg|jpeg|png|gif|svg|webp|ico|bmp)$/i.test(file.original_name);

                return hasImageCategory || hasImageType || hasImageMimetype || hasImageExtension;
            });

            setUserFiles(imageFiles);
            setError('');
        } catch (err) {
            console.error('Error fetching user files:', err);
            if (err.response?.status !== 404) {
                setError(`Failed to load user files (${err.response ? `server answered ${err.response.status}` : 'no answer from the server'}). Reload the page to try again.`);
            }
            setUserFiles([]);
        }
    };

    const fetchUserPreferences = async () => {
        try {
            const response = await api.get('/user-preferences');
            const prefs = response.data;

            // Faculty logo / favicon / login logo are facility-wide branding, not this
            // viewer's own preferences (see GET /app-branding, GET /login-logo on the
            // backend) - fetched separately here so the Appearance tab shows what's
            // actually active for everyone, not just whatever this admin's own
            // setup_user_preferences row happens to hold (which may be nothing, even
            // while a different admin's branding is the one actually live).
            let branding = { faviconPath: null, facultyLogoPath: null, loginLogoPath: null };
            try {
                const brandingRes = await api.get('/app-branding');
                branding = brandingRes.data || branding;
            } catch (brandingErr) {
                console.error('Error fetching app branding:', brandingErr);
            }
            const loginLogoPath = branding.loginLogoPath || null;

            setPreferences({
                // The three facility-wide slots come from GET /app-branding (what is live for everyone, each on its
                // own), so the dropdowns show what is really chosen after a reload. The profile image is this
                // viewer's own preference.
                faculty_logo_file_id: branding.faculty_logo_file_id || null,
                user_image_file_id: prefs.user_image_file_id,
                favicon_file_id: branding.favicon_file_id || null,
                login_logo_file_id: branding.login_logo_file_id || null,
                theme: prefs.theme || 'light',
                language: prefs.language || 'en',
                notifications: prefs.notifications !== undefined ? prefs.notifications : true,
                auto_save: prefs.auto_save !== undefined ? prefs.auto_save : true,
                default_view: prefs.default_view || 'facilities',
                ticket_notification_user_ids: prefs.ticket_notification_user_ids || '',
                project_info_user_ids: prefs.project_info_user_ids || '',
                user_management_user_ids: prefs.user_management_user_ids || ''
            });

            localStorage.removeItem(nsKey('facultyLogo'));
            localStorage.removeItem(nsKey('facilityLogo'));
            localStorage.removeItem(nsKey('userImage'));
            localStorage.removeItem(nsKey('faviconUrl'));
            localStorage.removeItem(nsKey('loginLogoUrl'));
            setFacultyLogo('');
            setUserImage('');
            setFavicon('');
            setLoginLogo('');

            if (branding.facultyLogoPath) {
                const url = buildPublicAssetUrl(branding.facultyLogoPath);
                setFacultyLogo(url);
                localStorage.setItem(nsKey('facultyLogo'), url);
            }

            if (prefs.user_image_path) {
                const url = buildFileUrl(prefs.user_image_path);
                setUserImage(url);
                localStorage.setItem(nsKey('userImage'), prefs.user_image_path);   // the path; never a URL with a token
            }

            if (branding.faviconPath) {
                const url = buildPublicAssetUrl(branding.faviconPath);
                setFavicon(url);
                localStorage.setItem(nsKey('faviconUrl'), url);
                updateFavicon(url);
            }

            if (loginLogoPath) {
                const url = buildPublicAssetUrl(loginLogoPath);
                setLoginLogo(url);
                localStorage.setItem(nsKey('loginLogoUrl'), url);
            }

            setError('');
        } catch (err) {
            setError('Failed to load user preferences');
            console.error('Error fetching user preferences:', err);
        }
    };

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

    // the one request key per facility-wide slot (PUT /app-branding is partial: only the keys sent are written)
    const BRANDING_KEY = { faculty: 'faculty_logo_file_id', favicon: 'favicon_file_id', login: 'login_logo_file_id' };

    const handleFileSelection = async (type, fileId) => {
        const selectedFile = userFiles.find(file => file.id === parseInt(fileId));
        if (selectedFile) {
            const updatedPreferences = { ...preferences };

            if (type === 'faculty') {
                updatedPreferences.faculty_logo_file_id = parseInt(fileId);
                const url = buildPublicAssetUrl(selectedFile.file_name || selectedFile.file_path);
                setFacultyLogo(url);
                localStorage.setItem(nsKey('facultyLogo'), url);
            } else if (type === 'user') {
                updatedPreferences.user_image_file_id = parseInt(fileId);
                const url = buildFileUrl(selectedFile.file_name || selectedFile.file_path);
                setUserImage(url);
                localStorage.setItem(nsKey('userImage'), selectedFile.file_name || selectedFile.file_path);
            } else if (type === 'favicon') {
                updatedPreferences.favicon_file_id = parseInt(fileId);
                const url = buildPublicAssetUrl(selectedFile.file_name || selectedFile.file_path);
                setFavicon(url);
                localStorage.setItem(nsKey('faviconUrl'), url);
                updateFavicon(url);
            } else if (type === 'login') {
                updatedPreferences.login_logo_file_id = parseInt(fileId);
                const url = buildPublicAssetUrl(selectedFile.file_name || selectedFile.file_path);
                setLoginLogo(url);
                localStorage.setItem(nsKey('loginLogoUrl'), url);
            }

            setPreferences(updatedPreferences);

            // Auto-save the preference. Facility-wide branding (faculty/favicon/login)
            // goes through the admin-only /app-branding endpoint, never /user-preferences
            // - see saveAppBranding's own comment for why.
            // ONLY the slot that was chosen is sent: the others are never part of the request, so they cannot be
            // changed or cleared by it.
            if (type === 'faculty' || type === 'favicon' || type === 'login') {
                await saveAppBranding({ [BRANDING_KEY[type]]: updatedPreferences[BRANDING_KEY[type]] });
            } else {
                await savePreferences(updatedPreferences);
            }

            // Trigger a page refresh to update the dashboard (except for favicon and login logo)
            if (type !== 'favicon' && type !== 'login') {
                window.location.reload();
            }
        }
    };

    const handleRemoveImage = async (type) => {
        const updatedPreferences = { ...preferences };

        if (type === 'faculty') {
            updatedPreferences.faculty_logo_file_id = null;
            setFacultyLogo('');
            localStorage.removeItem(nsKey('facultyLogo'));
        } else if (type === 'user') {
            updatedPreferences.user_image_file_id = null;
            setUserImage('');
            localStorage.removeItem(nsKey('userImage'));
        } else if (type === 'favicon') {
            updatedPreferences.favicon_file_id = null;
            setFavicon('');
            localStorage.removeItem(nsKey('faviconUrl'));
            // Reset to default favicon
            const { apiBasePath } = getConfigSync();
            const defaultFavicon = `${window.location.origin}${apiBasePath || ''}/favicon.ico`;
            updateFavicon(defaultFavicon);
        } else if (type === 'login') {
            updatedPreferences.login_logo_file_id = null;
            setLoginLogo('');
            localStorage.removeItem(nsKey('loginLogoUrl'));
        }

        setPreferences(updatedPreferences);

        // Auto-save the preference (see handleFileSelection's comment above re: branding)
        if (type === 'faculty' || type === 'favicon' || type === 'login') {
            await saveAppBranding({ [BRANDING_KEY[type]]: null });   // clears only this slot
        } else {
            await savePreferences(updatedPreferences);
        }

        // Trigger a page refresh to update the dashboard (except for favicon and login logo)
        if (type !== 'favicon' && type !== 'login') {
            window.location.reload();
        }
    };

    // Facility-wide branding (app logo, favicon, login logo) - restricted server-side to
    // admin-capable roles, since every user reads these back globally (GET /app-branding,
    // GET /login-logo), not just the person who set them.
    const saveAppBranding = async (branding) => {
        try {
            const res = await api.put('/app-branding', branding);
            if (res.data?.copyErrors?.length) {
                // The ids saved fine, but the server could not publish the actual file into
                // the public uploads directory it's served from - the preview here would be
                // lying if it showed success. getMostRecentBrandingFile's self-heal retries
                // this on the next load, but say so now rather than pretending it worked.
                setError(`Saved, but the selected file could not be published (${res.data.copyErrors.join(', ')}) - it may still appear broken until this is retried.`);
                return false;
            }
            setError('');
            return true;
        } catch (err) {
            if (err.response?.status === 403) {
                setError('Only administrators can change the app logo, favicon, or login logo.');
            } else {
                setError('Failed to save branding. Please try again.');
            }
            console.error('Error saving app branding:', err);
            return false;
        }
    };

    const savePreferences = async (prefsToSave = preferences) => {
        try {
            await api.put('/user-preferences', prefsToSave);
            setError('');
            return true;
        } catch (err) {
            setError('Failed to save preferences. Please try again.');
            console.error('Error saving preferences:', err);
            return false;
        }
    };

    const fetchPages = async () => {
        setLoadingPages(true);
        try {
            const response = await api.get('/page-access');
            if (response.data.success) {
                setPages(response.data.pages || []);
                setLockedRoles(response.data.lockedRoles || []);
            }
        } catch (err) {
            console.error('Error fetching pages:', err);
        } finally {
            setLoadingPages(false);
        }
    };

    useEffect(() => {
        // Fetch user preferences, files, and all users on component mount
        fetchUserPreferences();
        fetchUserFiles();
    }, []);

    // The list of accounts (for the notification recipient pickers) is only asked for when the server allows it.
    const mayListUsers = canListUsers(userData);
    useEffect(() => {
        if (mayListUsers) fetchAllUsers(); else setAllUsers([]);
    }, [mayListUsers]);

    useEffect(() => {
        // Fetch pages when Page Access tab is active
        if (activeSubTab === 'pageAccess') {
            fetchPages();
        }
    }, [activeSubTab]);

    // ─── Modules (status + install/update for developer/administrator) ────────
    const [modulesList, setModulesList] = useState([]);
    // true once the backend has really answered with a list (even an empty one). A failed fetch (timeout, backend
    // restarting after an Install/Update) is NOT an answer: it must never read as "no modules installed".
    const [modulesKnown, setModulesKnown] = useState(false);
    const modulesUnreachable = useModulesUnreachable();
    const CANT_REACH = "Can't reach the server \u2014 retrying\u2026";
    const [modulesLoading, setModulesLoading] = useState(false);
    const [availableModules, setAvailableModules] = useState([]);
    const [skippedRepos, setSkippedRepos] = useState([]);
    const [availableLoading, setAvailableLoading] = useState(false);
    const [discoveryError, setDiscoveryError] = useState('');
    const [moduleActionError, setModuleActionError] = useState('');
    const [moduleActionMessage, setModuleActionMessage] = useState('');
    const [moduleActionBusy, setModuleActionBusy] = useState('');
    const [moduleResetBackup, setModuleResetBackup] = useState(null);
    const [moduleActionCommand, setModuleActionCommand] = useState('');
    const [commandCopied, setCommandCopied] = useState(false);
    const canManageModules = hasAnyRole(['developer', 'administrator']);

    // Per-module access (who may see a module): { <moduleId>: {users, groups, roles} } for every
    // module with at least one grant, and which module's editor is open.
    const [accessSummary, setAccessSummary] = useState({});
    // the module whose access is being edited (from the Modules tab or from the module's own tab on the Access tab)
    const [accessEditing, setAccessEditing] = usePageState('core.preferences.moduleAccessEditing', null, (v) => v === null || typeof v === 'string');

    // ─── Access tab (Setup -> Preferences -> 🔐 Access): 'core' or an installed module's
    // id - which inner tab is selected. Only an installed module gets one (modulesList,
    // already fetched for the Modules tab).
    // a remembered module tab is only honoured while that module is still in the list (once the list is known)
    const [accessModuleTab, setAccessModuleTab] = usePageState('core.preferences.accessModuleTab', 'core',
        (v) => v === 'core' || !modulesKnown || modulesList.some((m) => m.id === v));
    const [modulePages, setModulePages] = useState([]);
    const [modulePagesSummary, setModulePagesSummary] = useState({});
    // what everyone else with the module has on each page: { pageKey: 'none' | 'read' | 'write' }
    const [modulePagesEveryone, setModulePagesEveryone] = useState({});
    const [modulePagesLoading, setModulePagesLoading] = useState(false);
    // the page of a module whose access is being edited: 'moduleId:pageKey'
    const [pageEditing, setPageEditing] = usePageState('core.preferences.modulePageEditing', null, (v) => v === null || typeof v === 'string');

    useEffect(() => {
        if (activeSubTab !== 'pageAccess' || !accessModuleTab || accessModuleTab === 'core') return;
        setModulePagesLoading(true);
        api.get(`/modules-management/${accessModuleTab}/pages`)
            .then(res => {
                setModulePages(res.data?.pages || []);
                setModulePagesSummary(res.data?.summary || {});
                setModulePagesEveryone(res.data?.everyone || {});
                setLockedRoles(res.data?.lockedRoles || []);
            })
            .catch(() => { setModulePages([]); setModulePagesSummary({}); setModulePagesEveryone({}); })
            .finally(() => setModulePagesLoading(false));
    }, [activeSubTab, accessModuleTab]);

    const fetchAccessSummary = () => {
        if (!canManageModules) return;
        api.get('/modules-management/access-summary')
            .then(res => {
                setAccessSummary(res.data?.summary || {});
                setLockedRoles(res.data?.lockedRoles || []);
            })
            .catch(() => setAccessSummary({}));
    };

    // Install/Update/Remove end with a background job on the backend (rebuild the
    // frontend, then restart the backend) - see services/moduleFinalizeJob.js. This
    // follows it to the end, including across the backend restarting itself (requests
    // fail for a few seconds, which is expected), then reloads for the new bundle.
    const [moduleJob, setModuleJob] = useState(null);
    const [moduleJobWaiting, setModuleJobWaiting] = useState(false);
    const [noAnswer, setNoAnswer] = useState(false);
    // how long the present step has been going: a long build is never a silent wait
    const stepKey = `${moduleJob?.status || ''}:${moduleJob?.current?.id || ''}:${moduleJob?.current?.step || ''}`;
    const [stepSeconds, setStepSeconds] = useState(0);
    useEffect(() => {
        setStepSeconds(0);
        if (!moduleJobWaiting) return undefined;
        const since = Date.now();
        const timer = setInterval(() => setStepSeconds(Math.floor((Date.now() - since) / 1000)), 1000);
        return () => clearInterval(timer);
    }, [stepKey, moduleJobWaiting]);
    // This page reloads itself when its own job ends well; a failure it has to keep on screen is not reloaded away.
    useHoldReload(moduleJobWaiting || !!(moduleJob && (moduleActionError || moduleActionCommand)), 'the result of a module update is on this page');

    // Installed modules whose last update is NOT finished (a failed step, or packages / built site / running code behind
    // the module's checkout) - shown as such, never as "up to date"; Update all and Update retry them.
    const [moduleProblems, setModuleProblems] = useState([]);
    const fetchModuleHealth = () => {
        if (!canManageModules) return;
        api.get('/modules-management/health', { cache: false })
            .then((res) => setModuleProblems(res.data?.modules || []))
            .catch(() => { /* unknown (server restarting): keep what is shown */ });
    };
    const problemOf = (id) => moduleProblems.find((m) => m.id === id);
    const problemText = (p) => p.reasons.map((r) => r.message).join('; ');
    const problemBadge = (p) => (
        <span title={problemText(p)} style={{ display: 'inline-block', marginLeft: '6px', padding: '1px 6px', borderRadius: '3px', fontSize: '11px', backgroundColor: 'var(--danger)', color: 'var(--on-chrome)' }}>
            Update failed - retry needed
        </span>
    );

    const availableStatus = (mod) => {
        if (!mod.alreadyCloned) return 'Not installed';
        if (problemOf(mod.id)) return `Not loaded: ${problemText(problemOf(mod.id))}`;
        return mod.pendingRestart ? 'Cloned & provisioned — restart backend to register' : 'Cloned, not registered';
    };

    // Sorting of every table on this page (each with its own remembered column and direction).
    const updateResultsTable = useSortedRows(moduleJob?.modules || [], {
        module: textColumn((m) => m.label || m.id),
        version: textColumn((m) => m.to),
        result: textColumn(updateResultText)
    }, { rememberAs: 'core.preferences.updateResultsTable' });
    // The search box above each long list (rule 4b); what is left is then sorted.
    const installedSearch = useSearchedRows(modulesList, {
        rememberAs: 'core.preferences.installedModulesTable',
        fields: ['label', 'id', 'version', (m) => (m.requires || []).join(' '), (m) => grantedNames(accessSummary[m.id], lockedRoles).join(' ')]
    });
    const installedTable = useSortedRows(installedSearch.rows, {
        module: textColumn((m) => m.label),
        id: textColumn((m) => m.id),
        version: textColumn((m) => m.version),
        requirements: textColumn((m) => m.requires),
        access: textColumn((m) => grantedNames(accessSummary[m.id], lockedRoles))
    }, { rememberAs: 'core.preferences.installedModulesTable' });
    const availableSearch = useSearchedRows(availableModules, {
        rememberAs: 'core.preferences.availableModulesTable',
        fields: ['label', 'id', 'repo', availableStatus, (m) => (m.requires || []).join(' ')]
    });
    const availableTable = useSortedRows(availableSearch.rows, {
        module: textColumn((m) => m.label),
        id: textColumn((m) => m.id),
        status: textColumn(availableStatus),
        requirements: textColumn((m) => m.requires)
    }, { rememberAs: 'core.preferences.availableModulesTable' });
    const modulePagesSearch = useSearchedRows(modulePages, {
        rememberAs: 'core.preferences.modulePagesTable',
        fields: ['label', 'key', (page) => grantedNames(modulePagesSummary[page.key], lockedRoles).join(' ')]
    });
    const modulePagesTable = useSortedRows(modulePagesSearch.rows, {
        page: textColumn((page) => page.label),
        access: textColumn((page) => grantedNames(modulePagesSummary[page.key], lockedRoles))
    }, { rememberAs: 'core.preferences.modulePagesTable' });
    // a tree: a page that matches is shown with the pages above it and under it, so it is still in its place
    const corePagesSearch = useSearchedRows(pages, {
        rememberAs: 'core.preferences.corePagesTable',
        fields: ['page_name', 'page_key', (page) => grantedNames(rolesGranted(page), lockedRoles).join(' ')]
    });
    const shownCorePages = corePagesSearch.searching ? pagesWithKin(pages, corePagesSearch.rows) : pages;
    // a tree: pages are sorted among the pages that share their parent
    const corePagesTable = useSortedRows(shownCorePages, {
        page: textColumn((page) => page.page_name),
        access: textColumn((page) => grantedNames(rolesGranted(page), lockedRoles))
    }, { rememberAs: 'core.preferences.corePagesTable' });

    // A job that ended badly changes what is unfinished.
    useEffect(() => {
        if (!moduleJobWaiting && moduleJob) fetchModuleHealth();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [moduleJobWaiting]);

    useEffect(() => {
        if (!canManageModules) return;
        api.get('/modules-management/job', { cache: false }).then((res) => {
            const job = res.data?.job;
            if (job && ['updating', 'building', 'swapping', 'restarting', 'finishing'].includes(job.status)) {
                setModuleJob(job);
                setModuleJobWaiting(true);
            } else if (job && (job.failedSteps || []).length > 0) {
                setModuleJob(job);   // what could not be done stays readable until the next job
            }
        }).catch(() => {});
    }, [canManageModules]);

    useEffect(() => {
        if (!moduleJobWaiting) return undefined;
        let cancelled = false;
        let downSince = null;
        let timer;
        const poll = async () => {
            try {
                const res = await api.get('/modules-management/job', { cache: false });
                if (cancelled) return;
                downSince = null;
                setNoAnswer(false);
                const job = res.data?.job;
                if (job) setModuleJob(job);
                if (job && job.status === 'done' && job.gitCheck && job.gitCheck.clean === false) {
                    // Finished, but a tracked file was left modified: stay on screen so it is read, not flashed past.
                    setModuleJobWaiting(false);
                    setModuleActionMessage('');
                    setModuleActionError(`${job.gitCheck.message} The update itself finished.`);
                    return;
                }
                if (job && job.status === 'done' && (job.failedModules || []).length > 0) {
                    // Update all finished and rebuilt, but some modules failed: stay on screen so the results are read.
                    setModuleJobWaiting(false);
                    setModuleActionMessage('');
                    setModuleActionError(`The others are updated and the site was rebuilt, but ${job.failedModules.length} module(s) failed: ${job.failedModules.join(', ')}. See the results below.`);
                    return;
                }
                if (job && job.status === 'done' && (job.failedSteps || []).length > 0) {
                    // work a module does after the update failed: it stays on screen to be read
                    setModuleJobWaiting(false);
                    setModuleActionMessage('');
                    setModuleActionError(`The update is installed, but not all the work after it was done (${job.failedSteps.join(', ')}). See the results below.`);
                    return;
                }
                if (job && job.status === 'done') {
                    reloadNow();
                    return;
                }
                if (job && (job.status === 'failed' || job.status === 'needs_manual_restart')) {
                    setModuleJobWaiting(false);
                    if (job.status === 'failed') {
                        setModuleActionMessage('');
                        setModuleActionError(job.error || 'The build failed.');
                    } else {
                        setModuleActionMessage('The frontend was rebuilt. The backend could not restart itself here - run this to finish:');
                        setModuleActionCommand(job.command || '');
                    }
                    return;
                }
            } catch (_) {
                if (cancelled) return;
                downSince = downSince || Date.now();
                setNoAnswer(true);
                // only a restart that was coming is called one: a poll that fails during the build is not
                setModuleJob((j) => (j && ['swapping', 'restarting'].includes(j.status) ? { ...j, status: 'restarting' } : j));
                if (Date.now() - downSince > 180000) {
                    setModuleJobWaiting(false);
                    setModuleActionError('The backend did not come back within 3 minutes - check the service.');
                    return;
                }
            }
            timer = setTimeout(poll, 3000);
        };
        timer = setTimeout(poll, 2000);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [moduleJobWaiting]);

    const startModuleJobPolling = (job) => {
        if (!job) return;
        setModuleJob(job);
        setModuleJobWaiting(true);
    };
    const MODULE_STEP = { backup: 'backing up its database', pull: 'downloading', npm: 'installing its packages', schema: 'updating its database' };
    const moduleJobLabel = (job) => {
        const modules = job?.modules || [];
        const at = job?.status === 'updating' ? modules.findIndex((m) => m.id === job.current?.id) : -1;
        if (at >= 0) return `Installing ${modules[at].label || modules[at].id} (${at + 1} of ${modules.length}): ${MODULE_STEP[job.current.step] || 'working'}...`;
        return ({
            updating: 'Updating the modules (backup, pull, schema)...',
            building: 'Building the frontend (takes a few minutes)...',
            swapping: 'Switching the site to the new build...',
            restarting: 'Restarting the backend...',
            finishing: 'Finishing the update (work the modules do after it)...',
            done: 'Reloading the page...'
        }[job?.status] || 'Working...');
    };
    const elapsed = (seconds) => (seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`);

    const [dbStatus, setDbStatus] = useState(null);
    const [dbStatusLoading, setDbStatusLoading] = useState(false);
    const [dbActionBusy, setDbActionBusy] = useState('');
    const [dbActionError, setDbActionError] = useState('');
    const [dbActionResult, setDbActionResult] = useState(null);

    const fetchDbStatus = () => {
        if (!canManageModules) return;
        setDbStatusLoading(true);
        api.get('/database-management/status')
            .then(res => setDbStatus(res.data))
            .catch(err => setDbActionError(err.response?.data?.message || err.message))
            .finally(() => setDbStatusLoading(false));
    };

    useEffect(() => {
        if (activeSubTab === 'database') {
            fetchDbStatus();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeSubTab]);

    // Predetermined-mode tester generation - only ever shown/reachable on a deployment
    // whose /api/config already reports deploymentMode: 'predetermined' (the backend
    // route re-checks this itself too; this is just so the tab doesn't appear at all on
    // a normal deployment). See docs/MFF-Core_predetermined-mode.md.
    const isPredeterminedMode = getConfigSync().deploymentMode === 'predetermined';
    // "Add testers" opens a dialog (rule 4a): its two fields and whether it is open are kept per user; Cancel, x and
    // Escape drop what was typed.
    const [testerFormOpen, setTesterFormOpen] = usePageState('core.preferences.testerFormOpen', false, (v) => typeof v === 'boolean');
    const [testerCount, setTesterCount, resetTesterCount] = usePageState('core.preferences.testerCount', 10);
    const [testerRole, setTesterRole, resetTesterRole] = usePageState('core.preferences.testerRole', 'facility_user');
    const [testerBusy, setTesterBusy] = useState(false);
    const [testerError, setTesterError] = useState('');
    const [resetBusy, setResetBusy] = useState(false);
    const [resetError, setResetError] = useState('');

    const downloadTestersXlsx = async (endpoint, body, setBusy, setError) => {
        setBusy(true);
        setError('');
        try {
            const res = await api.post(endpoint, body, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([res.data], {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            }));
            const a = document.createElement('a');
            a.href = url; a.download = 'predetermined-testers.xlsx'; a.click();
            URL.revokeObjectURL(url);
            return true;
        } catch (err) {
            // err.response.data is a Blob here (responseType: 'blob' applies to error
            // responses too) - the backend's JSON error body has to be read back out of it.
            if (err.response?.data instanceof Blob) {
                try {
                    const text = await err.response.data.text();
                    setError(JSON.parse(text).message || 'Request failed.');
                } catch (_) {
                    setError('Request failed.');
                }
            } else {
                setError(err.response?.data?.message || err.message);
            }
        } finally {
            setBusy(false);
        }
        return false;
    };

    const closeTesterForm = () => {
        resetTesterCount();
        resetTesterRole();
        setTesterError('');
        setTesterFormOpen(false);
    };

    const handleGenerateTesters = async () => {
        const count = parseInt(testerCount, 10);
        if (!Number.isInteger(count) || count < 1) {
            setTesterError('Count must be a positive number.');
            return;
        }
        if (await downloadTestersXlsx('/predetermined-testers/generate', { count, role: testerRole }, setTesterBusy, setTesterError)) closeTesterForm();
    };

    const handleResetTesterPasswords = () => {
        downloadTestersXlsx('/predetermined-testers/reset-passwords', {}, setResetBusy, setResetError);
    };

    // Whether tester### accounts can currently log in - toggled independently of the rest
    // of the app, only ever touching tester### usernames (see predeterminedUsers.js), never
    // any other account.
    const [testerLoginsEnabled, setTesterLoginsEnabled] = useState(null);
    const [testerLoginsBusy, setTesterLoginsBusy] = useState(false);
    const [testerLoginsError, setTesterLoginsError] = useState('');

    const fetchTesterLoginsStatus = () => {
        if (!isPredeterminedMode) return;
        api.get('/predetermined-testers/logins-status')
            .then(res => setTesterLoginsEnabled(!!res.data?.enabled))
            .catch(err => setTesterLoginsError(err.response?.data?.message || err.message));
    };

    useEffect(() => {
        if (activeSubTab === 'testers') {
            fetchTesterLoginsStatus();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeSubTab]);

    const handleToggleTesterLogins = () => {
        const nextEnabled = !testerLoginsEnabled;
        setTesterLoginsBusy(true);
        setTesterLoginsError('');
        api.post('/predetermined-testers/logins', { enabled: nextEnabled })
            .then(res => setTesterLoginsEnabled(!!res.data?.enabled))
            .catch(err => setTesterLoginsError(err.response?.data?.message || err.message))
            .finally(() => setTesterLoginsBusy(false));
    };

    const fetchInstalledModules = () => {
        setModulesLoading(true);
        // Always bypasses config/modules.js's page-load cache: Layout.js/App.js
        // may have already populated it earlier in this page load (before this
        // tab was ever opened), and the whole point of this admin tab - and
        // especially the Sync button - is showing current server state, not
        // whatever was true when the page first loaded.
        getModules(true)
            // getModules() is what THIS user may use: a module that restricts itself to other accounts is not in it.
            // Whoever manages modules gets every installed one (the user list stands in if that request fails).
            .then(list => (canManageModules
                ? api.get('/modules-management/installed')
                    .then(res => (Array.isArray(res.data?.modules) ? res.data.modules : list))
                    .catch(() => list)
                : list))
            .then(list => { setModulesList(list); setModulesKnown(true); })
            .catch(() => { /* unknown: keep the list we have; core retries and tells us when the server is back */ })
            .finally(() => setModulesLoading(false));
        fetchAccessSummary();
        fetchModuleHealth();
    };

    // The server came back after being unreachable (config/modules.js announces it): re-read the list on its own.
    useEffect(() => {
        if (activeSubTab !== 'modules' && activeSubTab !== 'pageAccess') return undefined;
        return onModulesChanged(() => fetchInstalledModules());
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeSubTab]);

    const fetchAvailableModules = () => {
        if (!canManageModules) return;
        setAvailableLoading(true);
        setDiscoveryError('');
        api.get('/modules-management/available')
            .then(res => {
                setAvailableModules(res.data?.available || []);
                setSkippedRepos(res.data?.skippedRepos || []);
                setDiscoveryError(res.data?.discoveryError || '');
            })
            .catch(err => {
                // never leave an earlier list on screen as if it were this one
                setAvailableModules([]);
                setSkippedRepos([]);
                setDiscoveryError(err.response?.data?.error || err.response?.data?.message || err.message);
            })
            .finally(() => setAvailableLoading(false));
    };

    useEffect(() => {
        if (activeSubTab === 'modules') {
            fetchInstalledModules();
            fetchAvailableModules();
        } else if (activeSubTab === 'pageAccess') {
            // The Access tab's module tab strip needs modulesList too (one tab per
            // installed module) - it just doesn't need the "available to install" list.
            fetchInstalledModules();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeSubTab]);

    // Install/Update's git-failure responses put the real reason in a
    // separate `error` field (e.g. { message: 'git pull failed', error:
    // <git stderr> }) alongside the generic `message` - without this, only
    // the generic message ever reached the user, hiding the actual git
    // output the backend already had.
    const formatActionError = (err) => errorMessage(err);

    const handleModuleInstall = async (moduleId, repo) => {
        setModuleActionBusy(moduleId);
        setModuleActionError('');
        setModuleActionMessage('');
        setModuleActionCommand('');
        try {
            const res = await api.post(`/modules-management/${moduleId}/install`, repo ? { repo } : {});
            setModuleActionMessage(res.data?.message || `Installed '${moduleId}'.`);
            setModuleActionCommand(res.data?.command || '');
            startModuleJobPolling(res.data?.job);
            fetchInstalledModules();
            fetchAvailableModules();
        } catch (err) {
            setModuleActionError(formatActionError(err));
        } finally {
            setModuleActionBusy('');
        }
    };

    const handleModuleUpdate = async (moduleId) => {
        setModuleActionBusy(moduleId);
        setModuleActionError('');
        setModuleActionMessage('');
        setModuleActionCommand('');
        try {
            const res = await api.post(`/modules-management/${moduleId}/update`);
            setModuleActionMessage(res.data?.message || `Updated '${moduleId}'.`);
            setModuleActionCommand(res.data?.command || '');
            startModuleJobPolling(res.data?.job);
            fetchInstalledModules();
            fetchAvailableModules();
        } catch (err) {
            setModuleActionError(formatActionError(err));
            fetchModuleHealth();
        } finally {
            setModuleActionBusy('');
        }
    };

    // "Update all": starts at once - one background job on the server (backup, pull, schema for every module with an
    // update, then a single build and a single restart; see services/moduleUpdateAll.js). The modules being updated,
    // with versions and commit counts, show in the progress area; nothing to update gives a short inline note.
    const handleUpdateAll = async () => {
        setModuleActionBusy('__all');
        setModuleActionError('');
        setModuleActionMessage('');
        setModuleActionCommand('');
        try {
            const res = await api.post('/modules-management/update-all');
            const unchecked = res.data?.unchecked || [];
            const uncheckedNote = unchecked.length ? ` Could not check: ${unchecked.map((u) => `${u.id} (${u.reason})`).join('; ')}.` : '';
            if (!res.data?.job) {
                setModuleActionMessage(`${res.data?.message || 'Every installed module is already up to date.'}${uncheckedNote}`);
                return;
            }
            setModuleActionMessage(`${res.data?.message || 'Updating the modules.'}${uncheckedNote}`);
            startModuleJobPolling(res.data.job);
        } catch (err) {
            setModuleActionError(formatActionError(err));
        } finally {
            setModuleActionBusy('');
        }
    };

    const handleModuleReset = async (moduleId) => {
        if (!window.confirm(
            `Reset '${moduleId}'? This permanently drops its database and user (a backup is attempted first, ` +
            `if possible) and deletes its cloned folder. This cannot be undone from here.`
        )) return;
        setModuleActionBusy(moduleId);
        setModuleActionError('');
        setModuleActionMessage('');
        setModuleActionCommand('');
        setModuleResetBackup(null);
        try {
            const res = await api.post(`/modules-management/${moduleId}/reset`);
            setModuleActionMessage(res.data?.message || `Reset '${moduleId}'.`);
            if (res.data?.backupFile) setModuleResetBackup({ moduleId, filename: res.data.backupFile });
            fetchAvailableModules();
        } catch (err) {
            setModuleActionError(formatActionError(err));
        } finally {
            setModuleActionBusy('');
        }
    };

    const handleModuleRemove = async (moduleId) => {
        if (!window.confirm(
            `Remove '${moduleId}'? This is currently active - removing it permanently drops its database and ` +
            `user (a backup is attempted first, if possible) and deletes its cloned folder. It will need a ` +
            `full fresh Install to come back. This cannot be undone from here.`
        )) return;
        setModuleActionBusy(moduleId);
        setModuleActionError('');
        setModuleActionMessage('');
        setModuleActionCommand('');
        setModuleResetBackup(null);
        try {
            const res = await api.post(`/modules-management/${moduleId}/remove`);
            setModuleActionMessage(res.data?.message || `Removed '${moduleId}'.`);
            setModuleActionCommand(res.data?.command || '');
            startModuleJobPolling(res.data?.job);
            if (res.data?.backupFile) setModuleResetBackup({ moduleId, filename: res.data.backupFile });
            fetchInstalledModules();
            fetchAvailableModules();
        } catch (err) {
            setModuleActionError(formatActionError(err));
        } finally {
            setModuleActionBusy('');
        }
    };

    const handleCopyCommand = async () => {
        try {
            await navigator.clipboard.writeText(moduleActionCommand);
            setCommandCopied(true);
            setTimeout(() => setCommandCopied(false), 2000);
        } catch (_) {
            alert('Copy failed - select the command text and copy it manually');
        }
    };

    const handleDownloadBackup = async (moduleId, filename) => {
        try {
            const res = await api.get(`/modules-management/${moduleId}/download-backup/${filename}`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement('a');
            a.href = url; a.download = filename; a.click();
            URL.revokeObjectURL(url);
        } catch (_) {
            alert('Download failed');
        }
    };

    // Defense-in-depth only - the backend's own refusal on Install stays
    // authoritative. This just avoids a pointless click-and-fail round trip
    // by disabling the button when the same check would fail server-side.
    const hasUnmetRequirements = (mod) => Boolean(mod.requirementsError) || (mod.missingRequirements?.length > 0);

    // target is 'core' or a module id.
    const handleApplySchema = async (target) => {
        setDbActionBusy(target);
        setDbActionError('');
        setDbActionResult(null);
        try {
            const url = target === 'core'
                ? '/database-management/core/apply-schema'
                : `/database-management/modules/${target}/apply-schema`;
            const res = await api.post(url);
            setDbActionResult({ target, ...res.data });
            fetchDbStatus();
        } catch (err) {
            setDbActionError(formatActionError(err));
        } finally {
            setDbActionBusy('');
        }
    };

    const handleDbBackup = async (target) => {
        setDbActionBusy(target);
        setDbActionError('');
        setDbActionResult(null);
        try {
            const url = target === 'core'
                ? '/database-management/core/backup'
                : `/database-management/modules/${target}/backup`;
            const res = await api.post(url);
            setDbActionResult({ target, ...res.data });
            fetchDbStatus();
        } catch (err) {
            setDbActionError(formatActionError(err));
        } finally {
            setDbActionBusy('');
        }
    };

    const handleDownloadDbBackup = async (target, filename) => {
        try {
            const url = target === 'core'
                ? `/database-management/core/download-backup/${filename}`
                : `/modules-management/${target}/download-backup/${filename}`;
            const res = await api.get(url, { responseType: 'blob' });
            const blobUrl = URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement('a');
            a.href = blobUrl; a.download = filename; a.click();
            URL.revokeObjectURL(blobUrl);
        } catch (_) {
            alert('Download failed');
        }
    };

    const renderDbActionResult = () => {
        if (!dbActionResult) return null;
        const { columnsAdded = [], columnsSkipped = [], errors = [], problems = [] } = dbActionResult;
        return (
            <div style={{ marginTop: '10px', padding: '10px 12px', border: '1px solid var(--line)', borderRadius: '4px', backgroundColor: 'var(--surface-alt)', fontSize: '13px' }}>
                <div style={{ marginBottom: '6px' }}>{dbActionResult.message}</div>
                {columnsAdded.length > 0 && (
                    <div style={{ color: 'var(--status-ok)' }}>
                        Columns added: {columnsAdded.map(c => `${c.table}.${c.column}`).join(', ')}
                    </div>
                )}
                {columnsSkipped.length > 0 && (
                    <div style={{ color: 'var(--status-warn)' }}>
                        {columnsSkipped.map((c, i) => (
                            <div key={i}>Skipped {c.table}.{c.column}: {c.reason}</div>
                        ))}
                    </div>
                )}
                {errors.length > 0 && (
                    <div style={{ color: 'var(--danger)' }}>
                        {errors.map((e, i) => (
                            <div key={i}>Error on {e.table}.{e.column}: {e.error}</div>
                        ))}
                    </div>
                )}
                {problems.length > 0 && (
                    <div role="alert" style={{ color: 'var(--danger)' }}>
                        {problems.map((problem) => <div key={problem}>{problem}</div>)}
                    </div>
                )}
            </div>
        );
    };

    const renderDatabaseCard = (target, label, status) => (
        <div key={target} style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '15px', marginBottom: '15px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                <h4 style={{ margin: 0 }}>{label}</h4>
                <span style={{ fontSize: '13px', color: status.reachable ? 'var(--status-ok)' : 'var(--danger)' }}>
                    {status.reachable ? `Reachable — ${status.tableCount} table(s)` : `Unreachable${status.error ? `: ${status.error}` : ''}`}
                </span>
            </div>
            <div style={{ fontSize: '13px', color: 'var(--ink-muted)', marginBottom: '10px' }}>
                Last backup: {status.lastBackup ? backupTaken(status.lastBackup) : 'never'}
                {status.lastBackup && (
                    <button
                        onClick={() => handleDownloadDbBackup(target, status.lastBackup)}
                        style={{ marginLeft: '8px', padding: '2px 8px', backgroundColor: 'var(--info)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '11px' }}
                    >
                        Download
                    </button>
                )}
            </div>
            <button
                onClick={() => handleApplySchema(target)}
                disabled={dbActionBusy === target || !status.reachable}
                style={{ padding: '4px 10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
            >
                {dbActionBusy === target ? 'Applying...' : 'Apply Schema'}
            </button>
            <button
                onClick={() => handleDbBackup(target)}
                disabled={dbActionBusy === target || !status.reachable}
                style={{ padding: '4px 10px', marginLeft: '6px', backgroundColor: 'var(--neutral)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
            >
                {dbActionBusy === target ? 'Backing up...' : 'Backup'}
            </button>
            {dbActionResult?.target === target && renderDbActionResult()}
        </div>
    );

    const renderDatabaseSection = () => (
        <div>
            <p style={{ color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '15px' }}>
                Apply schema.sql (new tables and new columns — never drops or modifies existing data) and take
                backups for core's own database and every installed module's own database.
            </p>
            {dbActionError && <div style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '10px' }}>{dbActionError}</div>}
            {dbStatusLoading || !dbStatus ? (
                <div style={{ textAlign: 'center', padding: '20px' }}>Loading database status...</div>
            ) : (
                <>
                    {renderDatabaseCard('core', 'Core', dbStatus.core)}
                    {dbStatus.modules.map(mod => renderDatabaseCard(mod.id, mod.label, mod))}
                </>
            )}
        </div>
    );

    const renderTestersSection = () => (
        <div>
            <div style={{
                display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '20px',
                padding: '12px 16px', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--line)', borderRadius: '6px'
            }}>
                <label style={{ position: 'relative', display: 'inline-block', width: '46px', height: '26px', flexShrink: 0 }}>
                    <input
                        type="checkbox"
                        checked={!!testerLoginsEnabled}
                        disabled={testerLoginsBusy || testerLoginsEnabled === null}
                        onChange={handleToggleTesterLogins}
                        style={{ opacity: 0, width: 0, height: 0 }}
                    />
                    <span style={{
                        position: 'absolute', inset: 0, borderRadius: '26px', transition: '0.2s',
                        backgroundColor: testerLoginsEnabled ? 'var(--status-ok)' : 'var(--ink-muted)',
                        cursor: (testerLoginsBusy || testerLoginsEnabled === null) ? 'default' : 'pointer'
                    }}>
                        <span style={{
                            position: 'absolute', top: '3px', left: testerLoginsEnabled ? '23px' : '3px',
                            width: '20px', height: '20px', borderRadius: '50%', backgroundColor: 'var(--surface)', transition: '0.2s'
                        }} />
                    </span>
                </label>
                <div>
                    <div style={{ fontWeight: 'bold', fontSize: '14px' }}>
                        Tester logins: {testerLoginsEnabled === null ? 'checking...' : (testerLoginsEnabled ? 'Open' : 'Closed')}
                    </div>
                    <div style={{ fontSize: '13px', color: 'var(--ink-muted)' }}>
                        Turns sign-in on/off for every <code>tester###</code> account at once — nobody else's account is
                        affected. Closed testers see "Account is not active" at login, exactly as a suspended account
                        would.
                    </div>
                </div>
            </div>
            {testerLoginsError && <div style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '15px' }}>{testerLoginsError}</div>}

            <p style={{ color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '15px' }}>
                Bulk-create a batch of predetermined test accounts (<code>tester001</code>, <code>tester002</code>, ...)
                and download them as a single Excel file — one row per account with its QR code (login link +
                username + password) and the plain login link, plus a blank Email column for you to fill in and
                send out yourself. Numbering continues from the highest existing <code>tester###</code> account, so
                running this again adds a further batch rather than overwriting the first.
            </p>
            <button type="button" className="mff-btn mff-btn-primary" onClick={() => setTesterFormOpen(true)}>Add testers</button>
            {testerFormOpen && (
                <Dialog title="Add testers" onClose={closeTesterForm} width={480}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeTesterForm} disabled={testerBusy}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={handleGenerateTesters} disabled={testerBusy}>
                                {testerBusy ? 'Generating...' : 'Generate & Download Excel'}
                            </button>
                        </>
                    )}>
                    {testerError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '10px' }}>{testerError}</div>}
                    <label className="mff-toolbar">Number of testers
                        <input className="mff-input" type="number" min="1" value={testerCount} onChange={(e) => setTesterCount(e.target.value)} />
                    </label>
                    <label className="mff-toolbar">Role
                        <input className="mff-input" type="text" value={testerRole} onChange={(e) => setTesterRole(e.target.value)} />
                    </label>
                </Dialog>
            )}

            <hr style={{ margin: '25px 0', border: 'none', borderTop: '1px solid var(--line)' }} />

            <p style={{ color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '15px' }}>
                Already have <code>tester###</code> accounts whose original password was never saved anywhere?
                Passwords are stored as a one-way hash, so the old one can't be recovered — this resets every
                existing tester's password to a new random one and downloads the same Excel for them. No accounts
                are created or deleted; only their passwords change, so any existing sign-in with the old password
                stops working the moment this runs.
            </p>
            {resetError && <div style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '10px' }}>{resetError}</div>}
            <button
                onClick={handleResetTesterPasswords}
                disabled={resetBusy}
                style={{
                    padding: '9px 18px',
                    backgroundColor: resetBusy ? 'var(--neutral)' : 'var(--danger)',
                    color: 'var(--on-chrome)',
                    border: 'none',
                    borderRadius: '4px',
                    cursor: resetBusy ? 'default' : 'pointer'
                }}
            >
                {resetBusy ? 'Resetting...' : 'Reset Passwords & Download Excel'}
            </button>
        </div>
    );

    const renderModulesSection = () => (
        <div>
            <p style={{ color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '15px' }}>
                Modules currently registered with this MFF-core installation. A module appears here once it is
                installed and reports itself active — there is no separate activation step.
            </p>

            {canManageModules && (
                <div style={{ marginBottom: '10px', display: 'flex', gap: '10px', alignItems: 'center' }}>
                    <button
                        onClick={() => { fetchInstalledModules(); fetchAvailableModules(); }}
                        style={{ padding: '6px 14px', backgroundColor: 'var(--neutral)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}
                    >
                        🔄 Sync
                    </button>
                    <button
                        onClick={handleUpdateAll}
                        disabled={moduleJobWaiting || moduleActionBusy !== '' || (modulesList.length === 0 && moduleProblems.length === 0)}
                        style={{ padding: '6px 14px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}
                        title="Update every installed module that has a new version or an unfinished update: database backup, git pull, packages, schema sync, then one build and one restart"
                    >
                        {moduleActionBusy === '__all' ? 'Checking...' : '⬆ Update all'}
                    </button>
                    {moduleActionMessage && <span style={{ color: 'var(--status-ok)', fontSize: '13px' }}>{moduleActionMessage}</span>}
                    {moduleActionError && <span style={{ color: 'var(--danger)', fontSize: '13px' }}>{moduleActionError}</span>}
                    {moduleResetBackup && (
                        <button
                            onClick={() => handleDownloadBackup(moduleResetBackup.moduleId, moduleResetBackup.filename)}
                            style={{ padding: '4px 10px', backgroundColor: 'var(--info)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                        >
                            Download backup ({backupTaken(moduleResetBackup.filename)})
                        </button>
                    )}
                </div>
            )}

            {canManageModules && !moduleJobWaiting && moduleProblems.length > 0 && (
                <div role="alert" data-testid="module-problems" style={{ marginBottom: '15px', backgroundColor: 'var(--danger-soft)', border: '1px solid var(--danger)', borderRadius: '4px', padding: '10px 12px', color: 'var(--danger)', fontSize: '13px' }}>
                    <div style={{ fontWeight: 'bold', marginBottom: '4px' }}>
                        {moduleProblems.length === 1 ? '1 module has' : `${moduleProblems.length} modules have`} an update that did not finish. “Update all” (or the module's own Update) installs, builds and restarts again.
                    </div>
                    <ul style={{ margin: 0, paddingLeft: '18px' }}>
                        {moduleProblems.map((p) => (
                            <li key={p.id}><strong>{p.label || p.id}</strong>{p.registered === false ? ' (not loaded)' : ''}: {problemText(p)}</li>
                        ))}
                    </ul>
                </div>
            )}

            {moduleJob && (moduleJobWaiting || moduleJob.action === 'update-all' || (moduleJob.steps || []).length > 0) && (
                <div style={{
                    marginBottom: '15px', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--line)',
                    borderRadius: '4px', padding: '10px 12px'
                }}>
                    <div style={{ fontSize: '13px', fontWeight: 'bold', marginBottom: '6px' }}>
                        {moduleJobWaiting ? (
                            <span role="status">
                                <span>{moduleJobLabel(moduleJob)}</span>{' '}
                                <span style={{ fontWeight: 'normal', color: 'var(--ink-muted)' }}>
                                    {elapsed(stepSeconds)}{noAnswer ? ' - no answer from the server, trying again' : ''}
                                </span>
                            </span>
                        ) : `${moduleJob.action === 'update-all' ? 'Update all' : 'Module update'} - result${moduleJob.finishedAt ? ` (${formatDateTime(moduleJob.finishedAt)})` : ''}`}
                    </div>
                    {moduleJob.action === 'update-all' && (moduleJob.modules || []).length > 0 && (
                        <table data-testid="update-all-results" style={{ fontSize: '12px', borderCollapse: 'collapse', marginBottom: '8px' }}>
                            <thead>
                                <tr>
                                    {[['module', 'Module'], ['version', 'Version'], ['result', 'Result']].map(([column, title]) => (
                                        <SortHeader key={column} table={updateResultsTable} column={column} style={{ textAlign: 'left', padding: '2px 10px 2px 0' }}>{title}</SortHeader>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {updateResultsTable.rows.map((m) => (
                                    <tr key={m.id}>
                                        <td style={{ padding: '2px 10px 2px 0', fontWeight: 'bold' }}>{m.label || m.id}</td>
                                        <td style={{ padding: '2px 10px 2px 0', color: 'var(--ink-muted)' }}>{m.from || '?'} → {m.to || '?'}{m.behind ? `, ${m.behind} new commit${m.behind === 1 ? '' : 's'}` : ''}{m.retry ? ', retrying an unfinished update' : ''}</td>
                                        <td style={{ padding: '2px 10px 2px 0', color: m.status === 'failed' ? 'var(--danger)' : m.status === 'done' ? 'var(--status-ok)' : 'var(--ink-muted)' }}>
                                            {updateResultText(m)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <UpdateStepResults steps={moduleJob.steps} />
                    {(moduleJob.log || []).length > 0 && (
                        <pre style={{
                            margin: 0, maxHeight: '160px', overflow: 'auto', fontSize: '11px',
                            backgroundColor: 'var(--chrome)', color: 'var(--on-chrome)', borderRadius: '4px', padding: '8px'
                        }}>
                            {(moduleJob.log || []).slice(-15).join('\n')}
                        </pre>
                    )}
                </div>
            )}

            {moduleActionCommand && (
                <div style={{
                    marginBottom: '15px', display: 'flex', alignItems: 'center', gap: '8px',
                    backgroundColor: 'var(--chrome)', color: 'var(--on-chrome)', borderRadius: '6px', padding: '10px 12px'
                }}>
                    <code style={{ flex: 1, fontFamily: 'monospace', fontSize: '13px', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                        {moduleActionCommand}
                    </code>
                    <button
                        onClick={handleCopyCommand}
                        title="Copy command"
                        style={{
                            padding: '5px 10px', backgroundColor: commandCopied ? 'var(--status-ok)' : 'var(--chrome)', color: 'var(--on-chrome)',
                            border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', flexShrink: 0
                        }}
                    >
                        {commandCopied ? '✓ Copied' : '📋 Copy'}
                    </button>
                </div>
            )}

            {modulesUnreachable && (
                <div role="status" style={{ padding: '8px 12px', marginBottom: '10px', backgroundColor: 'var(--warn-soft)', border: '1px solid var(--status-warn)', borderRadius: '4px', color: 'var(--ink)' }}>{CANT_REACH}</div>
            )}
            {!modulesKnown ? (
                <div style={{ textAlign: 'center', padding: '20px' }}>{modulesUnreachable ? CANT_REACH : 'Loading modules...'}</div>
            ) : modulesLoading ? (
                <div style={{ textAlign: 'center', padding: '20px' }}>Loading modules...</div>
            ) : modulesList.length === 0 ? (
                <div style={{ padding: '20px', color: 'var(--ink-muted)', fontStyle: 'italic', border: '1px solid var(--line)', borderRadius: '4px' }}>
                    No modules installed.
                </div>
            ) : (
                <>
                <SearchBox search={installedSearch} placeholder="Search installed modules" />
                {!installedSearch.rows.length ? <div style={{ padding: '12px', color: 'var(--ink-muted)' }}>No installed module matches.</div> : (
                <div style={{ border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead style={{ backgroundColor: 'var(--surface-alt)' }}>
                            <tr>
                                <SortHeader table={installedTable} column="module" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Module</SortHeader>
                                <SortHeader table={installedTable} column="id" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>ID</SortHeader>
                                <SortHeader table={installedTable} column="version" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Version</SortHeader>
                                <SortHeader table={installedTable} column="requirements" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Requirements</SortHeader>
                                {canManageModules && <SortHeader table={installedTable} column="access" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Access</SortHeader>}
                                {canManageModules && <th style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Actions</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {installedTable.rows.map(mod => (
                                <React.Fragment key={mod.id}>
                                    <tr>
                                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>{mod.label}</td>
                                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>{mod.id}</td>
                                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                            {mod.version}
                                            {canManageModules && problemOf(mod.id) && problemBadge(problemOf(mod.id))}
                                        </td>
                                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>
                                            {mod.requires && mod.requires.length > 0 ? mod.requires.join(', ') : '—'}
                                        </td>
                                        {canManageModules && (
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                    {mod.private ? <PrivateAccess /> : (
                                                        <>
                                                            <AccessSummary granted={accessSummary[mod.id]} lockedRoles={lockedRoles} emptyLabel={MODULE_LOCKED_LABEL} />
                                                            {mod.restrictedByModule && <ModuleLimitNote what="module" />}
                                                            <button
                                                                onClick={() => setAccessEditing(mod.id)}
                                                                aria-label={`Edit access of ${mod.label}`}
                                                                style={{ padding: '4px 10px', backgroundColor: 'var(--chart-5)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                                title="Choose which roles, groups and users can see this module"
                                                            >
                                                                Edit access
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        )}
                                        {canManageModules && (
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                <button
                                                    onClick={() => handleModuleUpdate(mod.id)}
                                                    disabled={moduleJobWaiting || moduleActionBusy === mod.id}
                                                    style={{ padding: '4px 10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                >
                                                    {moduleActionBusy === mod.id ? 'Updating...' : 'Update'}
                                                </button>
                                                <button
                                                    onClick={() => handleModuleRemove(mod.id)}
                                                    disabled={moduleJobWaiting || moduleActionBusy === mod.id}
                                                    style={{ padding: '4px 10px', marginLeft: '6px', backgroundColor: 'var(--danger)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                    title="Uninstall this module: drops its database/user and deletes its cloned folder"
                                                >
                                                    {moduleActionBusy === mod.id ? 'Removing...' : 'Remove'}
                                                </button>
                                            </td>
                                        )}
                                    </tr>
                                </React.Fragment>
                            ))}
                        </tbody>
                    </table>
                </div>
                )}
                </>
            )}

            {canManageModules && (
                <div style={{ marginTop: '25px' }}>
                    <h4 style={{ marginBottom: '10px' }}>Available to install</h4>
                    <p style={{ color: 'var(--ink-muted)', fontSize: '13px', marginBottom: '10px' }}>
                        Read live from the ModularFacilityFramework GitHub org — a repo removed there stops showing up here automatically.
                    </p>
                    {discoveryError && (
                        <div style={{ padding: '12px', marginBottom: '10px', color: 'var(--ink)', backgroundColor: 'var(--warn-soft)', border: '1px solid var(--status-warn)', borderRadius: '4px', fontSize: '13px' }}>
                            Could not list modules from GitHub: {discoveryError}
                        </div>
                    )}
                    {availableLoading ? (
                        <div style={{ textAlign: 'center', padding: '20px' }}>Loading...</div>
                    ) : availableModules.length === 0 ? (
                        <div style={{ padding: '20px', color: 'var(--ink-muted)', fontStyle: 'italic', border: '1px solid var(--line)', borderRadius: '4px' }}>
                            {discoveryError ? 'Nothing to show — see the error above.' : 'Nothing available — every module repo on GitHub is already installed.'}
                        </div>
                    ) : (
                        <>
                        <SearchBox search={availableSearch} placeholder="Search modules to install" />
                        {!availableSearch.rows.length ? <div style={{ padding: '12px', color: 'var(--ink-muted)' }}>No module to install matches.</div> : (
                        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                <thead style={{ backgroundColor: 'var(--surface-alt)' }}>
                                    <tr>
                                        <SortHeader table={availableTable} column="module" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Module</SortHeader>
                                        <SortHeader table={availableTable} column="id" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>ID</SortHeader>
                                        <SortHeader table={availableTable} column="status" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Status</SortHeader>
                                        <SortHeader table={availableTable} column="requirements" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Requirements</SortHeader>
                                        <th style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {availableTable.rows.map(mod => (
                                        <tr key={mod.repo || mod.id}>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {mod.label}
                                                {mod.repo && <div style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>repo: {mod.repo}</div>}
                                                {mod.duplicateId && (
                                                    <span style={{ display: 'inline-block', marginTop: '2px', padding: '1px 6px', borderRadius: '3px', fontSize: '11px', backgroundColor: 'var(--warn-soft)', color: 'var(--ink)' }}
                                                        title="More than one repo in the org declares this module id; only one can be installed (they share one folder)">
                                                        duplicate id
                                                    </span>
                                                )}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)', color: 'var(--ink-muted)' }}>{mod.id}</td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)', color: !mod.alreadyCloned ? 'var(--ink-muted)' : mod.pendingRestart ? 'var(--status-warn)' : 'var(--danger)' }}>
                                                {mod.alreadyCloned && problemOf(mod.id) ? <>Not loaded{problemBadge(problemOf(mod.id))}<div style={{ fontSize: '11px', color: 'var(--danger)' }}>{problemText(problemOf(mod.id))}</div></> : availableStatus(mod)}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {mod.requirementsError ? (
                                                    <span style={{ padding: '2px 6px', borderRadius: '3px', fontSize: '11px', backgroundColor: 'var(--warn-soft)', color: 'var(--ink)' }}>
                                                        Requirements unknown
                                                    </span>
                                                ) : !mod.requires || mod.requires.length === 0 ? (
                                                    '—'
                                                ) : (
                                                    mod.requires.map((r) => {
                                                        const satisfied = !mod.missingRequirements?.includes(r);
                                                        return (
                                                            <span
                                                                key={r}
                                                                style={{
                                                                    display: 'inline-block', padding: '2px 6px', margin: '1px 3px 1px 0',
                                                                    borderRadius: '3px', fontSize: '11px', color: 'var(--on-chrome)',
                                                                    backgroundColor: satisfied ? 'var(--status-ok)' : 'var(--danger)'
                                                                }}
                                                            >
                                                                {r}
                                                            </span>
                                                        );
                                                    })
                                                )}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {mod.alreadyCloned ? (
                                                    <>
                                                    <button
                                                        onClick={() => handleModuleUpdate(mod.id)}
                                                        disabled={moduleJobWaiting || moduleActionBusy === mod.id}
                                                        style={{ padding: '4px 10px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                        title="This module's folder already exists (from an earlier failed/partial attempt) - retry via Update, not Install"
                                                    >
                                                        {moduleActionBusy === mod.id ? 'Updating...' : 'Retry (Update)'}
                                                    </button>
                                                    <button
                                                        onClick={() => handleModuleReset(mod.id)}
                                                        disabled={moduleJobWaiting || moduleActionBusy === mod.id}
                                                        style={{ padding: '4px 10px', marginLeft: '6px', backgroundColor: 'var(--danger)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                        title="Drop this module's database/user and delete its cloned folder, so Install can start clean"
                                                    >
                                                        {moduleActionBusy === mod.id ? 'Resetting...' : 'Reset'}
                                                    </button>
                                                    </>
                                                ) : (
                                                    <button
                                                        onClick={() => handleModuleInstall(mod.id, mod.repo)}
                                                        disabled={moduleJobWaiting || moduleActionBusy === mod.id || hasUnmetRequirements(mod)}
                                                        style={{ padding: '4px 10px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                        title={
                                                            mod.requirementsError ? `Requirements could not be checked: ${mod.requirementsError}`
                                                                : mod.missingRequirements?.length > 0 ? `Missing: ${mod.missingRequirements.join(', ')}`
                                                                : undefined
                                                        }
                                                    >
                                                        {moduleActionBusy === mod.id ? 'Installing...' : 'Install'}
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        )}
                        </>
                    )}
                    {skippedRepos.length > 0 && (
                        <div style={{ marginTop: '8px', fontSize: '12px', color: 'var(--ink-muted)' }}>
                            Other repos in the organisation (no usable module.manifest.json on the default branch): {skippedRepos.map((r) => r.repo).join(', ')}
                        </div>
                    )}
                </div>
            )}
        </div>
    );

    const canRemoveUser = (field, userId) => {
        // For all notification fields, check if user has developer/admin/facility_manager role
        const user = allUsers.find(u => String(u.id) === String(userId));
        if (user) {
            const userRoles = Array.isArray(user.roles) ? user.roles : [];
            const roleNames = userRoles.map(r => typeof r === 'string' ? r : r.role).filter(Boolean);
            // Cannot remove users with developer, administrator, or facility_manager roles
            return !roleNames.some(role => ['developer', 'administrator', 'facility_manager'].includes(role));
        }
        return true;
    };

    const handleUserSelection = async (field, userId) => {
        const currentIds = preferences[field] ? preferences[field].split(',').filter(id => id) : [];
        const userIdStr = String(userId);

        let updatedIds;
        if (currentIds.includes(userIdStr)) {
            // Check if user can be removed
            if (!canRemoveUser(field, userId)) {
                return; // Don't allow removal
            }
            // Remove user
            updatedIds = currentIds.filter(id => id !== userIdStr);
        } else {
            // Add user
            currentIds.push(userIdStr);
            updatedIds = currentIds;
        }

        const updatedPreferences = {
            ...preferences,
            [field]: updatedIds.join(',')
        };

        setPreferences(updatedPreferences);

        // Auto-save immediately
        await savePreferences(updatedPreferences);
    };

    // Who is told of each thing: the boxes of names, saved at once. Those who cannot be removed are locked.
    const renderUserSelectionSection = (title, description, field) => {
        const selectedIds = preferences[field] ? preferences[field].split(',').filter(id => id) : [];
        const selectedUsers = sortUsersByName(allUsers.filter(user => selectedIds.includes(String(user.id))));
        const chip = (user) => ({ type: 'user', id: Number(user.id), label: userOptionLabel(user), fixed: !canRemoveUser(field, user.id) });

        return (
            <div role="group" aria-label={title} style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '8px', backgroundColor: 'var(--surface-alt)' }}>
                <h4 style={{ margin: '0 0 10px' }}>{title}</h4>
                <p style={{ margin: '0 0 15px 0', fontSize: '14px', color: 'var(--ink-muted)' }}>{description}</p>
                <PeopleBoxes boxes={RECIPIENT_BOXES} outTitle="Not a recipient" readOnly={!canManageUsers}
                    choices={sortUsersByName(allUsers).map(user => ({ type: 'user', id: Number(user.id), name: userOptionLabel(user) }))}
                    value={{ in: selectedUsers.map(chip) }}
                    onChange={(value, { item }) => handleUserSelection(field, item.id)} />
            </div>
        );
    };

    // Render sub-navigation
    const renderSubNavigation = () => (
        <div style={{
            display: 'flex',
            borderBottom: '1px solid var(--line)',
            marginBottom: '0',
            backgroundColor: 'var(--surface-alt)'
        }}>
            {accessiblePages['setup_preferences_notifications'] !== false && (
                <div
                    onClick={() => handleSubTabChange('notifications')}
                    style={{
                        padding: '10px 20px',
                        cursor: 'pointer',
                        backgroundColor: activeSubTab === 'notifications' ? 'var(--surface)' : 'transparent',
                        fontWeight: activeSubTab === 'notifications' ? 'bold' : 'normal',
                        border: activeSubTab === 'notifications' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeSubTab === 'notifications' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    📧 Notifications
                </div>
            )}
            {accessiblePages['setup_preferences_appearance'] !== false && (
                <div
                    onClick={() => handleSubTabChange('appearance')}
                    style={{
                        padding: '10px 20px',
                        cursor: 'pointer',
                        backgroundColor: activeSubTab === 'appearance' ? 'var(--surface)' : 'transparent',
                        fontWeight: activeSubTab === 'appearance' ? 'bold' : 'normal',
                        border: activeSubTab === 'appearance' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeSubTab === 'appearance' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    🎨 Appearance
                </div>
            )}
            {accessiblePages['setup_preferences_features'] !== false && (
                <div
                    onClick={() => handleSubTabChange('pageAccess')}
                    style={{
                        padding: '10px 20px',
                        cursor: 'pointer',
                        backgroundColor: activeSubTab === 'pageAccess' ? 'var(--surface)' : 'transparent',
                        fontWeight: activeSubTab === 'pageAccess' ? 'bold' : 'normal',
                        border: activeSubTab === 'pageAccess' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeSubTab === 'pageAccess' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    🔐 Access
                </div>
            )}
            <div
                onClick={() => handleSubTabChange('modules')}
                style={{
                    padding: '10px 20px',
                    cursor: 'pointer',
                    backgroundColor: activeSubTab === 'modules' ? 'var(--surface)' : 'transparent',
                    fontWeight: activeSubTab === 'modules' ? 'bold' : 'normal',
                    border: activeSubTab === 'modules' ? '1px solid var(--line)' : 'none',
                    borderBottom: activeSubTab === 'modules' ? 'none' : '1px solid var(--line)'
                }}
            >
                🧩 Modules
            </div>
            {canManageModules && (
                <div
                    onClick={() => handleSubTabChange('database')}
                    style={{
                        padding: '10px 20px',
                        cursor: 'pointer',
                        backgroundColor: activeSubTab === 'database' ? 'var(--surface)' : 'transparent',
                        fontWeight: activeSubTab === 'database' ? 'bold' : 'normal',
                        border: activeSubTab === 'database' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeSubTab === 'database' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    🗄️ Database
                </div>
            )}
            {canManageModules && isPredeterminedMode && (
                <div
                    onClick={() => handleSubTabChange('testers')}
                    style={{
                        padding: '10px 20px',
                        cursor: 'pointer',
                        backgroundColor: activeSubTab === 'testers' ? 'var(--surface)' : 'transparent',
                        fontWeight: activeSubTab === 'testers' ? 'bold' : 'normal',
                        border: activeSubTab === 'testers' ? '1px solid var(--line)' : 'none',
                        borderBottom: activeSubTab === 'testers' ? 'none' : '1px solid var(--line)'
                    }}
                >
                    🧪 Testers
                </div>
            )}
            <div
                onClick={() => handleSubTabChange('security')}
                style={{
                    padding: '10px 20px',
                    cursor: 'pointer',
                    backgroundColor: activeSubTab === 'security' ? 'var(--surface)' : 'transparent',
                    fontWeight: activeSubTab === 'security' ? 'bold' : 'normal',
                    border: activeSubTab === 'security' ? '1px solid var(--line)' : 'none',
                    borderBottom: activeSubTab === 'security' ? 'none' : '1px solid var(--line)'
                }}
            >
                🔒 Security
            </div>
        </div>
    );

    // Render Notifications subsection
    const renderNotificationsSection = () => (
        <div>

            {renderUserSelectionSection(
                '🎫 Ticket Notifications',
                'Users who will receive email notifications when new support tickets or feedback are sent',
                'ticket_notification_user_ids'
            )}

            {renderUserSelectionSection(
                '📋 Project Information Recipients',
                'Users who will receive project updates and information',
                'project_info_user_ids'
            )}

            {renderUserSelectionSection(
                '👥 User Registration & Management',
                'Users responsible for managing user registrations and account management',
                'user_management_user_ids'
            )}
        </div>
    );

    // Render Appearance subsection
    const renderAppearanceSection = () => (
        <div>

                {/* App Logo Upload */}
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '8px', backgroundColor: 'var(--surface-alt)' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '15px' }}>App Logo</h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px' }}>
                        {facultyLogo ? (
                            <img
                                src={facultyLogo}
                                alt="App Logo Preview"
                                style={{
                                    height: '60px',
                                    width: 'auto',
                                    maxWidth: '150px',
                                    objectFit: 'contain',
                                    border: '1px solid var(--line)',
                                    borderRadius: '4px'
                                }}
                            />
                        ) : (
                            <div style={{
                                height: '60px',
                                width: '60px',
                                backgroundColor: 'var(--brand)',
                                borderRadius: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--on-chrome)',
                                fontSize: '16px',
                                fontWeight: 'bold'
                            }}>
                                {process.env.REACT_APP_NAME || 'App'}
                            </div>
                        )}
                        <div>
                            <p style={{ margin: 0, fontSize: '14px', color: 'var(--ink-muted)' }}>
                                Select a logo from your uploaded files
                            </p>
                            <small style={{ color: 'var(--ink-muted)' }}>Choose from files you've uploaded to the system</small>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <select
                            value={preferences.faculty_logo_file_id || ''}
                            onChange={(e) => handleFileSelection('faculty', e.target.value)}
                            style={{
                                padding: '8px 12px',
                                border: '1px solid var(--line)',
                                borderRadius: '4px',
                                backgroundColor: 'var(--surface)',
                                fontSize: '14px',
                                minWidth: '200px'
                            }}
                        >
                            <option value="">Select a file...</option>
                            {userFiles.map(file => (
                                <option key={file.id} value={file.id}>
                                    {file.original_name}
                                </option>
                            ))}
                        </select>
                        {facultyLogo && (
                            <button
                                onClick={() => handleRemoveImage('faculty')}
                                style={{
                                    padding: '8px 16px',
                                    backgroundColor: 'var(--danger)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer'
                                }}
                            >
                                Remove
                            </button>
                        )}
                    </div>
                </div>

                {/* User Profile Image Upload */}
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '8px', backgroundColor: 'var(--surface-alt)' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '15px' }}>Profile Image</h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px' }}>
                        {userImage ? (
                            <img
                                src={userImage}
                                alt="User Profile Preview"
                                style={{
                                    width: '60px',
                                    height: '60px',
                                    borderRadius: '50%',
                                    objectFit: 'cover',
                                    border: '3px solid var(--brand)'
                                }}
                            />
                        ) : (
                            <div style={{
                                width: '60px',
                                height: '60px',
                                borderRadius: '50%',
                                backgroundColor: 'var(--brand)',
                                color: 'var(--on-chrome)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '20px'
                            }}>
                                {userData.user.first_name ? userData.user.first_name.charAt(0) : ''}
                                {userData.user.last_name ? userData.user.last_name.charAt(0) : ''}
                            </div>
                        )}
                        <div>
                            <p style={{ margin: 0, fontSize: '14px', color: 'var(--ink-muted)' }}>
                                Select your profile picture from uploaded files
                            </p>
                            <small style={{ color: 'var(--ink-muted)' }}>Choose from files you've uploaded to the system</small>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <select
                            value={preferences.user_image_file_id || ''}
                            onChange={(e) => handleFileSelection('user', e.target.value)}
                            style={{
                                padding: '8px 12px',
                                border: '1px solid var(--line)',
                                borderRadius: '4px',
                                backgroundColor: 'var(--surface)',
                                fontSize: '14px',
                                minWidth: '200px'
                            }}
                        >
                            <option value="">Select a file...</option>
                            {userFiles.map(file => (
                                <option key={file.id} value={file.id}>
                                    {file.original_name}
                                </option>
                            ))}
                        </select>
                        {userImage && (
                            <button
                                onClick={() => handleRemoveImage('user')}
                                style={{
                                    padding: '8px 16px',
                                    backgroundColor: 'var(--danger)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer'
                                }}
                            >
                                Remove
                            </button>
                        )}
                    </div>
                </div>

                {/* Login Page Logo Upload */}
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '8px', backgroundColor: 'var(--surface-alt)' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '15px' }}>Login Page Logo</h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px' }}>
                        {loginLogo ? (
                            <img
                                src={loginLogo}
                                alt="Login Logo Preview"
                                style={{
                                    maxHeight: '60px',
                                    maxWidth: '150px',
                                    objectFit: 'contain',
                                    border: '1px solid var(--line)',
                                    borderRadius: '4px',
                                    backgroundColor: 'var(--surface)',
                                    padding: '4px'
                                }}
                            />
                        ) : (
                            <div style={{
                                height: '60px',
                                width: '100px',
                                backgroundColor: 'var(--brand)',
                                borderRadius: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--on-chrome)',
                                fontSize: '12px',
                                fontWeight: 'bold',
                                flexDirection: 'column',
                                gap: '2px'
                            }}>
                                <span style={{ fontSize: '20px' }}>🔐</span>
                                <span>Login Logo</span>
                            </div>
                        )}
                        <div>
                            <p style={{ margin: 0, fontSize: '14px', color: 'var(--ink-muted)' }}>
                                Large logo displayed on the login page
                            </p>
                            <small style={{ color: 'var(--ink-muted)' }}>This helps users identify the application. Choose a clear, high-quality image.</small>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <select
                            value={preferences.login_logo_file_id || ''}
                            onChange={(e) => handleFileSelection('login', e.target.value)}
                            style={{
                                padding: '8px 12px',
                                border: '1px solid var(--line)',
                                borderRadius: '4px',
                                backgroundColor: 'var(--surface)',
                                fontSize: '14px',
                                minWidth: '200px'
                            }}
                        >
                            <option value="">Select a file...</option>
                            {userFiles.map(file => (
                                <option key={file.id} value={file.id}>
                                    {file.original_name}
                                </option>
                            ))}
                        </select>
                        {loginLogo && (
                            <button
                                onClick={() => handleRemoveImage('login')}
                                style={{
                                    padding: '8px 16px',
                                    backgroundColor: 'var(--danger)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer'
                                }}
                            >
                                Remove
                            </button>
                        )}
                    </div>
                </div>

                {/* Favicon Upload */}
                <div style={{ marginBottom: '30px', padding: '20px', border: '1px solid var(--line)', borderRadius: '8px', backgroundColor: 'var(--surface-alt)' }}>
                    <h4 style={{ marginTop: 0, marginBottom: '15px' }}>App Favicon</h4>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '15px', marginBottom: '15px' }}>
                        {favicon ? (
                            <img
                                src={favicon}
                                alt="Favicon Preview"
                                style={{
                                    width: '32px',
                                    height: '32px',
                                    objectFit: 'contain',
                                    border: '1px solid var(--line)',
                                    borderRadius: '4px',
                                    backgroundColor: 'var(--surface)'
                                }}
                            />
                        ) : (
                            <div style={{
                                width: '32px',
                                height: '32px',
                                backgroundColor: 'var(--brand)',
                                borderRadius: '4px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--on-chrome)',
                                fontSize: '12px',
                                fontWeight: 'bold'
                            }}>
                                <span style={{ fontSize: '16px' }}>⭐</span>
                            </div>
                        )}
                        <div>
                            <p style={{ margin: 0, fontSize: '14px', color: 'var(--ink-muted)' }}>
                                Select a favicon for the browser tab
                            </p>
                            <small style={{ color: 'var(--ink-muted)' }}>Image will be automatically scaled to 32x32 pixels</small>
                        </div>
                    </div>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <select
                            value={preferences.favicon_file_id || ''}
                            onChange={(e) => handleFileSelection('favicon', e.target.value)}
                            style={{
                                padding: '8px 12px',
                                border: '1px solid var(--line)',
                                borderRadius: '4px',
                                backgroundColor: 'var(--surface)',
                                fontSize: '14px',
                                minWidth: '200px'
                            }}
                        >
                            <option value="">Select a file...</option>
                            {userFiles.map(file => (
                                <option key={file.id} value={file.id}>
                                    {file.original_name}
                                </option>
                            ))}
                        </select>
                        {favicon && (
                            <button
                                onClick={() => handleRemoveImage('favicon')}
                                style={{
                                    padding: '8px 16px',
                                    backgroundColor: 'var(--danger)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: 'pointer'
                                }}
                            >
                                Remove
                            </button>
                        )}
                    </div>
                </div>
        </div>
    );

    // Render the Access tab: an inner tab strip - Core, then one tab per installed
    // module (never an uninstalled one) - each showing that subject's own access.
    const renderAccessSection = () => {
        const gone = modulesKnown && !modulesUnreachable && accessModuleTab !== 'core' && !modulesList.some(m => m.id === accessModuleTab);
        const shownTab = gone ? 'core' : accessModuleTab;
        return (
            <div>
                {modulesUnreachable && (
                    <div role="status" style={{ padding: '8px 12px', marginBottom: '10px', backgroundColor: 'var(--warn-soft)', border: '1px solid var(--status-warn)', borderRadius: '4px', color: 'var(--ink)' }}>{CANT_REACH}</div>
                )}
                <div style={{ display: 'flex', borderBottom: '1px solid var(--line)', marginBottom: '20px', flexWrap: 'wrap' }}>
                    <div
                        onClick={() => setAccessModuleTab('core')}
                        style={{
                            padding: '8px 16px',
                            cursor: 'pointer',
                            backgroundColor: shownTab === 'core' ? 'var(--surface)' : 'transparent',
                            fontWeight: shownTab === 'core' ? 'bold' : 'normal',
                            border: shownTab === 'core' ? '1px solid var(--line)' : 'none',
                            borderBottom: shownTab === 'core' ? 'none' : '1px solid var(--line)',
                            fontSize: '13px'
                        }}
                    >
                        Core
                    </div>
                    {modulesList.map(mod => (
                        <div
                            key={mod.id}
                            onClick={() => setAccessModuleTab(mod.id)}
                            style={{
                                padding: '8px 16px',
                                cursor: 'pointer',
                                backgroundColor: shownTab === mod.id ? 'var(--surface)' : 'transparent',
                                fontWeight: shownTab === mod.id ? 'bold' : 'normal',
                                border: shownTab === mod.id ? '1px solid var(--line)' : 'none',
                                borderBottom: shownTab === mod.id ? 'none' : '1px solid var(--line)',
                                fontSize: '13px'
                            }}
                        >
                            {mod.label}
                        </div>
                    ))}
                </div>
                {shownTab === 'core' ? renderPageAccessSection() : renderModuleAccessPanel(shownTab)}
            </div>
        );
    };

    const renderModuleAccessPanel = (moduleId) => {
        const mod = modulesList.find(m => m.id === moduleId);
        if (!mod) {
            // Only a list the backend really returned can say "not installed"; before that (or while the server is
            // unreachable) the answer is simply not known yet.
            if (!modulesKnown) {
                return <div role="status" style={{ padding: '20px', color: 'var(--status-warn)', fontStyle: 'italic' }}>{modulesUnreachable ? CANT_REACH : 'Loading modules...'}</div>;
            }
            return <div style={{ padding: '20px', color: 'var(--ink-muted)', fontStyle: 'italic' }}>This module is no longer installed.</div>;
        }
        return (
            <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <strong>Module access:</strong>
                    {mod.private ? <PrivateAccess /> : (
                        <>
                            <AccessSummary granted={accessSummary[moduleId]} lockedRoles={lockedRoles} emptyLabel={MODULE_LOCKED_LABEL} />
                            {mod.restrictedByModule && <ModuleLimitNote what="module" />}
                            <button
                                onClick={() => setAccessEditing(moduleId)}
                                aria-label={`Edit access of ${mod.label}`}
                                style={{ padding: '4px 10px', backgroundColor: 'var(--chart-5)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                            >
                                Edit access
                            </button>
                        </>
                    )}
                </div>

                <h4 style={{ marginTop: '24px', marginBottom: '10px' }}>Pages</h4>
                {modulePagesLoading ? (
                    <div style={{ padding: '12px', color: 'var(--ink-muted)' }}>Loading pages...</div>
                ) : mod.declaredPages && mod.declaredPages.length > 0 ? (
                    <>
                    <SearchBox search={modulePagesSearch} placeholder="Search pages" />
                    {!modulePagesSearch.rows.length ? <div style={{ padding: '12px', color: 'var(--ink-muted)' }}>No page matches.</div> : (
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead style={{ backgroundColor: 'var(--surface-alt)' }}>
                                <tr>
                                    <SortHeader table={modulePagesTable} column="page" style={{ padding: '10px 12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Page</SortHeader>
                                    <SortHeader table={modulePagesTable} column="access" style={{ padding: '10px 12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Access</SortHeader>
                                    <th style={{ padding: '10px 12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}></th>
                                </tr>
                            </thead>
                            <tbody>
                                {modulePagesTable.rows.map(page => (
                                    <React.Fragment key={page.key}>
                                        <tr>
                                            <td style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
                                                <strong>{page.label}</strong>
                                                <div style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>{page.key}</div>
                                            </td>
                                            <td style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
                                                {mod.private ? <PrivateAccess /> : (
                                                    <>
                                                        <PageAccessSummary granted={modulePagesSummary[page.key]} lockedRoles={lockedRoles}
                                                            everyone={modulePagesEveryone[page.key] || (page.openByDefault ? 'write' : 'none')} />
                                                        {mod.restrictedPages?.includes(page.key) && <ModuleLimitNote what="page" />}
                                                    </>
                                                )}
                                            </td>
                                            <td style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
                                                {!mod.private && (
                                                    <button
                                                        onClick={() => setPageEditing(`${moduleId}:${page.key}`)}
                                                        aria-label={`Edit access of ${page.label}`}
                                                        style={{ padding: '4px 10px', backgroundColor: 'var(--chart-5)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                                                    >
                                                        Edit access
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    )}
                    </>
                ) : (
                    <div style={{ padding: '12px', color: 'var(--ink-muted)', fontStyle: 'italic' }}>
                        This module has not declared any pages for per-page access control.
                    </div>
                )}
            </div>
        );
    };

    // Render Page Access subsection
    const renderPageAccessSection = () => {
        // Build hierarchy
        const rootPages = corePagesTable.rows.filter(p => !p.parent_key);
        const childPages = (parentKey) => corePagesTable.rows.filter(p => p.parent_key === parentKey);

        const renderPageRow = (page, depth = 0) => {
            const indent = depth * 30;
            const granted = rolesGranted(page);
            return (
                <React.Fragment key={page.id}>
                    <tr style={{ backgroundColor: depth % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)' }}>
                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)', paddingLeft: `${indent + 12}px` }}>
                            <strong>{page.page_name}</strong>
                            <div style={{ fontSize: '11px', color: 'var(--ink-muted)' }}>{page.page_key}</div>
                        </td>
                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <AccessSummary
                                    granted={closedToOthers(page, lockedRoles) ? undefined : granted}
                                    lockedRoles={lockedRoles}
                                    emptyLabel={closedToOthers(page, lockedRoles) ? 'nobody else' : undefined}
                                />
                                <span style={{
                                    padding: '2px 8px', borderRadius: '10px', fontSize: '11px',
                                    backgroundColor: page.is_enabled ? 'var(--ok-soft)' : 'var(--danger-soft)',
                                    color: page.is_enabled ? 'var(--status-ok)' : 'var(--danger)'
                                }}>
                                    {page.is_enabled ? 'Enabled' : 'Disabled'}
                                </span>
                            </div>
                        </td>
                        <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                            <button
                                onClick={() => setCorePageEditing(page.id)}
                                aria-label={`Edit access of ${page.page_name}`}
                                style={{ padding: '4px 10px', backgroundColor: 'var(--chart-5)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}
                            >
                                Edit access
                            </button>
                        </td>
                    </tr>
                    {childPages(page.page_key).map(child => renderPageRow(child, depth + 1))}
                </React.Fragment>
            );
        };

        return (
            <div>
                <p style={{ color: 'var(--ink-muted)', fontSize: '14px', marginBottom: '15px' }}>
                    Control which roles can access specific pages and features in the application.
                    <strong> developer</strong> and <strong>administrator</strong> always have access to every page: that cannot be changed.
                </p>

                {loadingPages ? (
                    <div style={{ textAlign: 'center', padding: '20px' }}>Loading pages...</div>
                ) : (
                    <>
                    <SearchBox search={corePagesSearch} placeholder="Search pages" />
                    {!shownCorePages.length && corePagesSearch.searching ? <div style={{ padding: '12px', color: 'var(--ink-muted)' }}>No page matches.</div> : (
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead style={{ backgroundColor: 'var(--surface-alt)' }}>
                                <tr>
                                    <SortHeader table={corePagesTable} column="page" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Page / Feature</SortHeader>
                                    <SortHeader table={corePagesTable} column="access" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Access</SortHeader>
                                    <th style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rootPages.map(page => renderPageRow(page))}
                            </tbody>
                        </table>
                    </div>
                    )}
                    </>
                )}
            </div>
        );
    };

    // ─── Security (MFA) section ───────────────────────────────────────────────
    const [mfaStatus, setMfaStatus] = useState(null); // { totp_enabled, recovery_codes_remaining }
    const [mfaLoading, setMfaLoading] = useState(false);
    const [mfaError, setMfaError] = useState('');
    const [mfaSetupStep, setMfaSetupStep] = useState('idle'); // 'idle'|'qr'|'confirm'|'recovery'
    const [mfaQr, setMfaQr] = useState('');
    const [mfaSecret, setMfaSecret] = useState('');
    const [mfaCode, setMfaCode] = useState('');
    const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState([]);
    const [mfaCodesCopied, setMfaCodesCopied] = useState(false);

    useEffect(() => {
        if (activeSubTab === 'security' && !mfaStatus) {
            api.get('/auth/mfa/setup/status')
                .then(res => { if (res.data?.success) setMfaStatus(res.data); })
                .catch(() => {});
        }
    }, [activeSubTab, mfaStatus]);

    const mfaStartSetup = async () => {
        setMfaError(''); setMfaLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/init');
            if (res.data?.success) { setMfaQr(res.data.qr); setMfaSecret(res.data.secret); setMfaSetupStep('qr'); }
            else setMfaError(res.data?.message || 'Failed to initialise');
        } catch (err) { setMfaError(err.response?.data?.message || 'Failed to initialise'); }
        finally { setMfaLoading(false); }
    };

    const mfaConfirm = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        setMfaError(''); setMfaLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/confirm', { code: mfaCode.trim() });
            if (res.data?.success) { setMfaRecoveryCodes(res.data.recoveryCodes); setMfaSetupStep('recovery'); setMfaStatus(null); }
            else setMfaError(res.data?.message || 'Invalid code');
        } catch (err) { setMfaError(err.response?.data?.message || 'Invalid code'); }
        finally { setMfaLoading(false); }
    };

    const mfaRegenCodes = async () => {
        if (!window.confirm('Generate 10 new recovery codes? Your existing codes will be invalidated.')) return;
        setMfaError(''); setMfaLoading(true);
        try {
            const res = await api.post('/auth/mfa/setup/regenerate-recovery');
            if (res.data?.success) { setMfaRecoveryCodes(res.data.recoveryCodes); setMfaSetupStep('recovery'); }
            else setMfaError(res.data?.message || 'Failed');
        } catch (err) { setMfaError(err.response?.data?.message || 'Failed'); }
        finally { setMfaLoading(false); }
    };

    const mfaDisable = async () => {
        setMfaError(''); setMfaLoading(true);
        try {
            const res = await api.post('/auth/mfa/disable');
            if (res.data?.success) { setMfaStatus(null); }
            else setMfaError(res.data?.message || 'Failed to disable MFA');
        } catch (err) { setMfaError(err.response?.data?.message || 'Failed to disable MFA'); }
        finally { setMfaLoading(false); }
    };

    // Cancel, x and Escape on the set-up dialog: nothing is kept (the QR code, the secret and the typed code are never
    // saved in the browser).
    const mfaCancelSetup = () => { setMfaSetupStep('idle'); setMfaCode(''); setMfaQr(''); setMfaSecret(''); };

    const mfaFinishSetup = () => {
        setMfaSetupStep('idle'); setMfaStatus(null); setMfaCode(''); setMfaQr(''); setMfaSecret(''); setMfaRecoveryCodes([]);
        api.get('/auth/mfa/setup/status').then(res => { if (res.data?.success) setMfaStatus(res.data); }).catch(() => {});
    };

    const renderSecuritySection = () => (
        <div>
            <h3 style={{ marginTop: 0 }}>Two-Factor Authentication (2FA)<HelpIcon module="core" page="preferences" anchor="two-factor" /></h3>

            {mfaError && <div style={{ color: 'var(--danger)', marginBottom: '12px', fontSize: '14px' }}>{mfaError}</div>}

            {/* Recovery codes: shown once, in a dialog. There is no x or Escape: the codes are not shown again, so it is closed with Done. */}
            {mfaSetupStep === 'recovery' && (
                <Dialog title="Save your recovery codes" width={520}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={() => { navigator.clipboard.writeText(mfaRecoveryCodes.join('\n')).then(() => { setMfaCodesCopied(true); setTimeout(() => setMfaCodesCopied(false), 2000); }); }}>
                                {mfaCodesCopied ? 'Copied!' : 'Copy all codes'}
                            </button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={mfaFinishSetup}>Done — I've saved my codes</button>
                        </>
                    )}>
                    <p style={{ fontSize: '13px', margin: '0 0 12px', color: 'var(--status-warn)' }}>
                        These 10 single-use codes allow you to log in if you lose your authenticator app. Store them safely — you won't see them again.
                    </p>
                    <div style={{ fontFamily: 'monospace', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                        {mfaRecoveryCodes.map((c, i) => (
                            <div key={i} style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px', padding: '6px 10px', fontSize: '14px' }}>{c}</div>
                        ))}
                    </div>
                </Dialog>
            )}

            {/* QR setup */}
            {mfaSetupStep === 'qr' && (
                <Dialog title="Scan QR Code" onClose={mfaCancelSetup} width={480}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={mfaCancelSetup}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={mfaConfirm} disabled={mfaLoading}>
                                {mfaLoading ? 'Verifying...' : 'Enable MFA'}
                            </button>
                        </>
                    )}>
                    <p style={{ fontSize: '14px', color: 'var(--ink-muted)', marginTop: 0 }}>Open your authenticator app and scan this code, then enter the 6-digit code to confirm.</p>
                    <div style={{ textAlign: 'center', margin: '16px 0' }}>
                        <img src={mfaQr} alt="TOTP QR Code" style={{ width: '180px', height: '180px', border: '3px solid var(--brand)', borderRadius: '6px' }} />
                    </div>
                    <details style={{ marginBottom: '16px', fontSize: '13px', color: 'var(--ink-muted)' }}>
                        <summary style={{ cursor: 'pointer' }}>Can't scan? Enter manually</summary>
                        <div style={{ marginTop: '8px', padding: '10px', backgroundColor: 'var(--surface-alt)', borderRadius: '4px', fontFamily: 'monospace', wordBreak: 'break-all' }}>{mfaSecret}</div>
                    </details>
                    <form onSubmit={mfaConfirm}>
                        <input className="mff-input" type="text" inputMode="numeric" placeholder="6-digit code" aria-label="6-digit code" value={mfaCode} onChange={e => setMfaCode(e.target.value)} maxLength={8}
                            style={{ width: '100%', fontSize: '20px', textAlign: 'center', letterSpacing: '6px', boxSizing: 'border-box' }}
                            autoFocus disabled={mfaLoading} />
                    </form>
                </Dialog>
            )}

            {/* Current status card */}
                <div style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '20px' }}>
                    {!mfaStatus ? (
                        <div style={{ color: 'var(--ink-muted)', fontSize: '14px' }}>Loading status...</div>
                    ) : mfaStatus.totp_enabled ? (
                        <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                                <span style={{ fontSize: '24px' }}>✅</span>
                                <div>
                                    <strong>MFA is enabled</strong>
                                    <div style={{ fontSize: '13px', color: 'var(--ink-muted)' }}>{mfaStatus.recovery_codes_remaining} recovery code{mfaStatus.recovery_codes_remaining !== 1 ? 's' : ''} remaining</div>
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                                <button onClick={mfaRegenCodes} disabled={mfaLoading} style={{ padding: '8px 16px', backgroundColor: 'var(--accent)', color: 'var(--on-accent)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}>
                                    {mfaLoading ? '...' : 'Regenerate recovery codes'}
                                </button>
                                <button onClick={mfaDisable} disabled={mfaLoading} style={{ padding: '8px 16px', backgroundColor: 'var(--danger)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px' }}>
                                    {mfaLoading ? '...' : 'Disable MFA'}
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '16px' }}>
                                <span style={{ fontSize: '24px' }}>⚠️</span>
                                <div>
                                    <strong>MFA is not enabled</strong>
                                    <div style={{ fontSize: '13px', color: 'var(--ink-muted)' }}>Your account is protected by password only.</div>
                                </div>
                            </div>
                            <button onClick={mfaStartSetup} disabled={mfaLoading} style={{ padding: '10px 20px', backgroundColor: 'var(--brand)', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '14px' }}>
                                {mfaLoading ? 'Loading...' : 'Set up MFA'}
                            </button>
                        </>
                    )}
                </div>
        </div>
    );

    // The access editors: a dialog over the page. Save closes it; Cancel, x and Escape close it without saving.
    const renderAccessDialogs = () => {
        if (activeSubTab !== 'modules' && activeSubTab !== 'pageAccess') return null;
        const moduleBeing = accessEditing ? modulesList.find((m) => m.id === accessEditing && !m.private) : null;
        const [pageModuleId, ...pageKeyParts] = (pageEditing || '').split(':');
        const pageKeyBeing = pageKeyParts.join(':');
        const pageModule = pageEditing && activeSubTab === 'pageAccess' && pageModuleId === accessModuleTab
            ? modulesList.find((m) => m.id === pageModuleId && !m.private) : null;
        const pageBeing = pageModule ? modulePages.find((pg) => pg.key === pageKeyBeing) : null;
        const corePageBeing = corePageEditing !== null && activeSubTab === 'pageAccess' ? pages.find((pg) => pg.id === corePageEditing) : null;
        return (
            <>
                {canManageModules && moduleBeing && (
                    <Dialog title={`Edit access of ${moduleBeing.label}`} onClose={() => setAccessEditing(null)} width={900}>
                        <AccessEditor
                            mode="module"
                            moduleId={moduleBeing.id}
                            moduleLabel={moduleBeing.label}
                            lockedRoles={lockedRoles}
                            onClose={() => setAccessEditing(null)}
                            onSaved={(message, savedGrant) => {
                                setAccessEditing(null);
                                setModuleActionError('');
                                setModuleActionMessage(message);
                                setAccessSummary(prev => ({ ...prev, [moduleBeing.id]: savedGrant }));
                                fetchAccessSummary();
                            }}
                        />
                    </Dialog>
                )}
                {pageBeing && (
                    <Dialog title={`Edit access of ${pageBeing.label}`} onClose={() => setPageEditing(null)} width={900}>
                        <AccessEditor
                            mode="modulePage"
                            moduleId={pageModule.id}
                            moduleLabel={pageModule.label}
                            pageKey={pageBeing.key}
                            pageLabel={pageBeing.label}
                            openByDefault={pageBeing.openByDefault === true}
                            adminPage={pageBeing.admin === true}
                            lockedRoles={lockedRoles}
                            onClose={() => setPageEditing(null)}
                            onSaved={(message, savedGrant) => {
                                setPageEditing(null);
                                setModulePagesSummary(prev => ({ ...prev, [pageBeing.key]: savedGrant }));
                                api.get(`/modules-management/${pageModule.id}/pages`)
                                    .then(res => {
                                        setModulePagesSummary(res.data?.summary || {});
                                        setModulePagesEveryone(res.data?.everyone || {});
                                    })
                                    .catch(() => {});
                                setModuleActionError('');
                                setModuleActionMessage(message);
                            }}
                        />
                    </Dialog>
                )}
                {corePageBeing && (
                    <Dialog title={`Edit access of ${corePageBeing.page_name}`} onClose={() => setCorePageEditing(null)} width={900}>
                        <AccessEditor
                            mode="corePage"
                            corePageId={corePageBeing.id}
                            corePageLabel={corePageBeing.page_name}
                            onClose={() => setCorePageEditing(null)}
                            onSaved={() => { setCorePageEditing(null); fetchPages(); }}
                        />
                    </Dialog>
                )}
            </>
        );
    };

    return (
        <div>
            {error && <div style={{ color: 'var(--danger)', marginBottom: '15px' }}>{error}</div>}

            {/* Sub-navigation tabs */}
            {renderSubNavigation()}

            {/* Render active subsection */}
            <div style={{ padding: '20px' }}>
                {activeSubTab === 'notifications' && accessiblePages['setup_preferences_notifications'] !== false && renderNotificationsSection()}
                {activeSubTab === 'appearance' && accessiblePages['setup_preferences_appearance'] !== false && renderAppearanceSection()}
                {activeSubTab === 'pageAccess' && accessiblePages['setup_preferences_features'] !== false && renderAccessSection()}
                {activeSubTab === 'modules' && renderModulesSection()}
                {activeSubTab === 'database' && canManageModules && renderDatabaseSection()}
                {activeSubTab === 'testers' && canManageModules && isPredeterminedMode && renderTestersSection()}
                {activeSubTab === 'security' && renderSecuritySection()}
            </div>
            {renderAccessDialogs()}
        </div>
    );
}

export default PreferencesTab;
