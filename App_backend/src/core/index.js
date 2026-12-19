// Before anything else is required: have the files this will load already in memory (services/startupWarm.js).
const startupWarm = require('./services/startupWarm');
if (require.main === module) startupWarm.warm('core');

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const path = require('path');
const { execSync } = require('child_process');
const config = require('./config/app');
const bigIntSerializer = require('./middleware/bigIntSerializer');
const { initializeUploadsDirectory, initializePublicUploadsDirectory, getPublicUploadsDir, setUploadedFileHeaders } = require('./services/fileService');
const { getModules } = require('./services/moduleRegistry');
const { loadModules, loadModulesSteadily, moduleFolders, getDeclaredPagesLive, modulesDir } = require('./services/moduleLoader');
const { createStartupGate } = require('./services/startupGate');
const { createProjectsService } = require('./services/projectsService');
const { createProjectSettingsService } = require('./services/projectSettingsService');
const { createModuleNotifyService, createModulePagesService } = require('./services/moduleNotifyService');
const { createProjectsRouter } = require('./routes/projectsRoutes');
const { createDocsService } = require('./services/docsService');
const { createModuleUpgradeService } = require('./services/moduleUpgrade');
const { createModuleIdentifyService } = require('./services/moduleIdentify');
const { createServiceTokenService, ensureServiceTokenSchema } = require('./services/serviceTokens');
const { createNucleoService, ensureNucleoSchema } = require('./services/nucleoService');
const { createScreensService } = require('./services/screensService');
const { createScreensRouter } = require('./routes/screensRoutes');
const { createHelpRouter } = require('./routes/helpRoutes');
const { createHelpService } = require('./services/helpService');
const { createHelpProviderRegistry } = require('./services/helpProvider');
const { createServerFolders } = require('./services/serverFoldersService');
const { createAppVersionService } = require('./services/appVersionService');
const { trustedOrigins, crossSiteRefusal } = require('./services/crossSite');
const { readAppsSettings, appsCrossSiteRefusal, createAppsListener } = require('./services/appsOrigin');
const { authenticateToken, authenticateTokenFromHeaderOrQuery, authenticateTokenOptional, checkRole, loadUserFromToken, loadUserById, loadActiveUserById } = require('./middleware/auth');
const { filterModulesFor, pageLevelsFor, canActFor, anonymousModules, visiblePages } = require('./services/moduleAccessService');
const pool = require('./config/database');
const { getAllRoles, getRolesForUser } = require('./services/rolesService');
const { getAllUsers } = require('./services/usersService');
const { getUserWorkspacePath } = require('./services/workspaceService');
const { callModule } = require('./services/moduleBridge');
const { createModuleBackgroundService, ensureBackgroundAuditSchema } = require('./services/moduleBackground');
const { signAccessToken } = require('./services/jwtService');

// Total commit count on this checkout, shown in the UI next to config.version so a
// deployed build can be traced back to an exact commit. Computed once at startup,
// not per-request. null (not 0) when the checkout isn't a git repo — the frontend
// hides the whole version line in that case rather than showing a misleading "#0".
let gitCommitCount = null;
try {
    gitCommitCount = execSync('git rev-list --count HEAD', {
        cwd: path.join(__dirname, '../../..'),
        encoding: 'utf8'
    }).trim();
} catch (err) {
    console.warn('Could not determine git commit count (not a git checkout?):', err.message);
}

// Import routes
const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./setup/routes/userRoutes');
const fileRoutes = require('./routes/fileRoutes');

// Initialize Express app
const app = express();

// Trust the first proxy hop (Apache/nginx in front of this app in every documented
// deployment). Without this, Express ignores X-Forwarded-For entirely, which makes
// express-rate-limit refuse to start (it throws ERR_ERL_UNEXPECTED_X_FORWARDED_FOR
// specifically to stop IP-based rate limiting from silently trusting a spoofable
// header) and would make any other client-IP logic see the proxy's IP for every
// request instead of the real client. Harmless with no proxy in front (dev/no-op).
app.set('trust proxy', 1);

// Apply middleware
const allowedOrigins = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
app.use(cors((req, done) => {
    const { origin } = req.headers;
    if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) return done(null, { origin: true, exposedHeaders: ['Server-Timing'] });
    // A sandboxed page (a module's report, say) sends "Origin: null" on its own scripts and fetches. A read of a
    // module's public route needs no sign-in, so it goes through; core adds no CORS header, so the module decides
    // who may read the answer. Everything else from an unlisted origin is still refused.
    if (origin === 'null' && require('./services/moduleAccessService').isPublicModuleRead(req, config.apiBasePath, getModules())) {
        return done(null, { origin: false });
    }
    return done(new Error('Not allowed by CORS'));
}));
app.use(helmet({
    contentSecurityPolicy: false // can be fine-tuned per app pages
}));
// A module's sandboxed report keeps its own frames and new tabs (services/sandboxedPages.js).
app.use(require('./services/sandboxedPages').sandboxedPageHeaders({
    hasSecretUrl: (req) => require('./services/moduleAccessService').isSecretUrlModuleRead(req, config.apiBasePath, getModules())
}));
// Another program's calls to a module's internal routes (services/serviceTokens.js). Their bodies are left unread here:
// they may be large, and are parsed only after the service token has been checked.
const serviceTokenService = createServiceTokenService({
    run: (sql, params) => runSql(sql, params),
    loadActiveUser: loadActiveUserById,
    canAccess: (user, moduleId) => require('./services/moduleAccessService').canAccess(user, moduleId),
    apiBasePath: config.apiBasePath,
    logger: require('./services/logger').getLogger('service-tokens')
});
const jsonBody = express.json({ limit: '1mb' });
app.use((req, res, next) => (serviceTokenService.isServicePath(req) ? next() : jsonBody(req, res, next)));
app.use(bigIntSerializer);

// Rate limiting for auth endpoints
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 100, standardHeaders: true, legacyHeaders: false });
app.use(`${config.apiBasePath}/auth`, authLimiter);

// Structured request logging
const { requestLogger } = require('./services/logger');
app.use(requestLogger());

// While the modules are still loading, after the server has started to listen (services/startupGate.js)
const startup = createStartupGate({ apiBasePath: config.apiBasePath });
app.use(startup.middleware);

// Initialize uploads directory
initializeUploadsDirectory()
    .then(() => {
        console.log('Uploads directory initialized');
    })
    .catch((err) => {
        console.error('Error initializing uploads directory:', err);
    });

// Initialize and serve the public (unauthenticated) uploads directory — branding
// assets only (favicon, login logo, faculty logo). Never put private files here.
//
// Mounted under this deployment's own apiBasePath, not at the bare server root. A
// server hosting more than one MFF-core deployment behind one Apache vhost (several
// checkouts, each with its own subpath API_BASE_PATH, same pattern as /pandda2-inspect)
// can only have ONE unambiguous proxy rule for an unprefixed path like plain
// /public-files - so it inevitably routes to just one of them, and every other
// deployment's branding assets silently 404 forever, no matter what's on their disk.
// Nesting this under apiBasePath means it's automatically covered by whatever proxy
// rule already forwards that deployment's own API calls (which, by construction, is
// already unique per deployment) - no separate Apache rule needed at all anymore.
initializePublicUploadsDirectory()
    .then(() => {
        console.log('Public uploads directory initialized');
    })
    .catch((err) => {
        console.error('Error initializing public uploads directory:', err);
    });
app.use(`${config.apiBasePath}/public-files`, express.static(getPublicUploadsDir(), { setHeaders: setUploadedFileHeaders }));

// Apply routes
app.use(`${config.apiBasePath}/auth`, authRoutes);
app.use(`${config.apiBasePath}/users`, userRoutes);
app.use(`${config.apiBasePath}/files`, fileRoutes);
// Search routes
const searchRoutes = require('./routes/searchRoutes');
app.use(`${config.apiBasePath}/search`, searchRoutes);
// Preferences routes
const preferencesRoutes = require('./setup/routes/preferencesRoutes');
app.use(`${config.apiBasePath}`, preferencesRoutes);
// Reports routes
const reportsRoutes = require('./routes/reportsRoutes');
app.use(`${config.apiBasePath}/reports`, reportsRoutes);
// Comments routes
const commentsRoutes = require('./routes/commentsRoutes');
app.use(`${config.apiBasePath}/comments`, commentsRoutes);
// Password reset routes under auth namespace
const passwordRoutes = require('./setup/routes/passwordRoutes');
app.use(`${config.apiBasePath}/auth`, passwordRoutes);
// MFA routes under auth namespace
const mfaRoutes = require('./setup/routes/mfaRoutes');
app.use(`${config.apiBasePath}/auth`, mfaRoutes);
// Shares routes
const sharesRoutes = require('./routes/sharesRoutes');
app.use(`${config.apiBasePath}/shares`, sharesRoutes);
// Groups routes
const groupsRoutes = require('./setup/routes/groupsRoutes');
app.use(`${config.apiBasePath}/groups`, groupsRoutes);
// Tickets routes
const ticketsRoutes = require('./routes/ticketsRoutes');
app.use(`${config.apiBasePath}/tickets`, ticketsRoutes);
// Per-user page state (selected tab, filters, drafts ...)
const directoryRoutes = require('./routes/directoryRoutes');
app.use(`${config.apiBasePath}/directory`, directoryRoutes);

const pageStateRoutes = require('./routes/pageStateRoutes');
app.use(`${config.apiBasePath}/page-state`, pageStateRoutes);
// Announcements routes
const announcementsRoutes = require('./routes/announcementsRoutes');
app.use(`${config.apiBasePath}/announcements`, announcementsRoutes);
// Shared tags, suppliers and user feedback
const { createTagsService } = require('./services/tagsService');
const { createSuppliersService } = require('./services/suppliersService');
const { createFeedbackService } = require('./services/feedbackService');
const tagsService = createTagsService(pool);
const suppliersService = createSuppliersService(pool);
const equipmentGroups = require('./services/equipmentGroupsService').createEquipmentGroups({ pool, superuserRole: config.superuserRole });
// One Lab item, with Lab's own name: asked as the given person, else as an active administrator (a short token, core's own).
async function equipmentItem(id, user) {
    const number = Number(id);
    if (!Number.isInteger(number) || number < 1) return null;
    let who = user && Number.isInteger(Number(user.id)) ? { id: Number(user.id), username: user.username } : null;
    if (!who) {
        const [admin] = await pool.query(`SELECT u.id, u.username FROM setup_users u JOIN setup_user_roles ur ON ur.user_id = u.id
            JOIN setup_roles r ON r.id = ur.role_id WHERE u.status = 'active' AND r.role IN ('administrator', 'developer') ORDER BY u.id LIMIT 1`);
        who = admin ? { id: Number(admin.id), username: admin.username } : null;
    }
    if (!who) return null;
    const token = signAccessToken({ sub: who.id, username: who.username }, { expiresIn: '2m' });
    const result = await callModule(`Bearer ${token}`, 'lab', 'GET', `/external/equipment/${number}`);
    if (!(result.ok && result.data && result.data.name)) return null;
    // the item's room: Lab keeps the room's number (core's list of rooms); core says its name. Lab's own text is used only when
    // Lab sent no number (or core no longer has the room).
    const data = result.data;
    const raw = data.roomId !== undefined ? data.roomId : data.room_id;
    const found = raw === null || raw === undefined || raw === '' ? null : await rooms.item(raw);
    const said = typeof data.roomName === 'string' ? data.roomName : (typeof data.room === 'string' ? data.room : (data.room && data.room.name) || '');
    return { id: number, name: data.name, roomId: found ? found.id : null, roomName: found ? found.name : (said || null) };
}
const feedbackService = createFeedbackService({
    db: pool,
    sendMail: require('./services/emailService').sendLocalMail,
    link: () => require('./utils/emailLinks').linkText('Support page', require('./utils/emailLinks').supportUrl()),
    appName: config.appName
});
app.use(`${config.apiBasePath}/tags`, require('./routes/tagsRoutes').createTagsRouter({ service: tagsService, authenticate: authenticateToken }));
app.use(`${config.apiBasePath}/suppliers`, require('./routes/suppliersRoutes').createSuppliersRouter({ service: suppliersService, authenticate: authenticateToken, checkRole }));
// Equipment groups (Users & Groups); Lab is asked for its equipment as the signed-in user
app.use(`${config.apiBasePath}/equipment-groups`, require('./setup/routes/equipmentGroupsRoutes').createEquipmentGroupsRouter({
    service: equipmentGroups, authenticate: authenticateToken, checkRole, logger: require('./services/logger').getLogger('equipment'),
    callLab: (authorization, path) => callModule(authorization, 'lab', 'GET', path),
    computersOf: (groupId) => require('./services/linuxRegisterService').equipmentComputers(groupId)
}));
// The one list of rooms (Users & Groups -> Rooms); a module keeps a room's number and asks core for the name
const rooms = require('./services/roomsService').createRooms({ pool });
app.use(`${config.apiBasePath}/rooms`, require('./setup/routes/roomsRoutes').createRoomsRouter({
    service: rooms, authenticate: authenticateToken, checkRole, logger: require('./services/logger').getLogger('rooms')
}));
// "Request a feature or change" (header button) and Support -> Requests; REQ-<id> in a pulled commit marks a request done
const requests = require('./services/requestsService').createRequests({
    pool, git: require('./services/moduleUpdateAll').defaultGit, appName: config.appName,
    sendMail: (to, subject, body) => require('./services/emailService').sendLocalMail(to, subject, body),
    link: () => { const l = require('./utils/emailLinks'); const url = l.supportUrl(); return url ? `Open Support to see it: ${url}\n\n` : ''; },
    logger: require('./services/logger').getLogger('requests')
});
require('./services/requestsService').setShared(requests);
app.use(`${config.apiBasePath}/requests`, require('./routes/requestsRoutes').createRequestsRouter({
    service: requests, authenticate: authenticateToken, superuserRole: config.superuserRole, logger: require('./services/logger').getLogger('requests')
}));
app.use(`${config.apiBasePath}/feedback`, require('./routes/feedbackRoutes').createFeedbackRouter({ service: feedbackService, authenticate: authenticateToken, checkRole }));
// Page Access routes
const pageAccessRoutes = require('./setup/routes/pageAccessRoutes');
app.use(`${config.apiBasePath}/page-access`, pageAccessRoutes);
app.use(`${config.apiBasePath}/resources`, require('./setup/routes/resourcesRoutes'));
// Modules management routes (install/update — developer/administrator only)
const modulesManagementRoutes = require('./setup/routes/modulesManagementRoutes');
app.use(`${config.apiBasePath}/modules-management`, modulesManagementRoutes);
// Database management routes (apply schema / backup, core + every module — developer/administrator only)
const databaseManagementRoutes = require('./setup/routes/databaseManagementRoutes');
app.use(`${config.apiBasePath}/database-management`, databaseManagementRoutes);
// Predetermined-mode tester generation (download .xlsx — developer/administrator only)
const predeterminedTestersRoutes = require('./setup/routes/predeterminedTestersRoutes');
app.use(`${config.apiBasePath}/predetermined-testers`, predeterminedTestersRoutes);

// Auto-discover and mount installed modules (see services/moduleLoader.js). A
// module is a folder under App_frontend/src/core/ containing
// module.manifest.json — nothing here needs editing per module, installing
// one is a plain `git clone` straight to that path (or via the
// modules-management endpoints above). coreApi is a deliberately curated
// subset of what core itself has access to: no JWT secrets, no raw config —
// a module authenticates only via authenticateToken/checkRole, never by
// handling tokens itself. A module's own request handler already gets the
// *current* user for free from authenticateToken (req.user = {id, username,
// roles}) - getUserRoles(req.user) is the documented way to read that user's role
// names; listRoles/listUsers below are for the different case of asking
// what roles/users exist system-wide, not tied to one request. callModule
// is the generic "reach another installed module" primitive for the "all
// cross-module communication goes through core" rule - it never hardcodes
// which modules exist; a module passes whatever moduleId it wants to reach
// and its own caller's token, and gets back { ok, status, data, error },
// never a thrown exception. getUserWorkspacePath(user) hands back a per-user,
// on-disk directory a module can read/write job data into - core never looks
// inside it, and never throws (unconfigured/this-user-not-permitted both come
// back as { active: false, reason }, same convention as callModule). Access is
// per-individual-user (setup_users.workspace_storage_enabled, toggled in Users
// & Groups admin management), not role-based.
// The apps origin (services/appsOrigin.js): a second port for module paths flagged "origin": "apps", so that a proxied
// application never runs on MFF's own origin. null unless both settings are in .env; a bad pair stops the start here.
const appsSettings = readAppsSettings({
    appsOrigin: process.env.APPS_ORIGIN, appsPort: process.env.APPS_BACKEND_PORT, backendPort: config.port,
    frontendUrl: config.frontendUrl, corsOrigins: process.env.CORS_ORIGINS
});
const appsListener = appsSettings ? createAppsListener(appsSettings, {
    before: [requestLogger(), bigIntSerializer],
    onError: (err) => require('./services/logger').logger.error({ err }, 'Unhandled error on the apps origin')
}) : null;
app.appsListener = appsListener;

// One 'upgrade' listener per server (attached where listen() is called below): core authenticates and
// checks module access before a module's WebSocket handler gets the socket. See services/moduleUpgrade.js.
const moduleAccess = require('./services/moduleAccessService');
// A module's own sign-in (a cookie or ticket it checks itself), over HTTP and WebSocket: only for this app's own pages.
const ownOrigins = trustedOrigins({ frontendUrl: config.frontendUrl, corsOrigins: process.env.CORS_ORIGINS });
const identifyService = createModuleIdentifyService({
    loadActiveUser: loadActiveUserById,
    trusted: ownOrigins,
    appsOrigin: appsSettings && appsSettings.origin,
    logger: require('./services/logger').getLogger('module-sign-in')
});
const upgradeService = createModuleUpgradeService({
    apiBasePath: config.apiBasePath,
    getModules,
    loadUser: loadUserFromToken,
    loadUserById: loadActiveUserById,
    // a browser always sends Origin on a WebSocket; a client that is not a browser sends none and has no victim's cookie
    refuseCrossSite: (req) => crossSiteRefusal(req, ownOrigins, { safe: true }),
    isAppsOnly: identifyService.isAppsOnly,
    apps: appsSettings && {
        allows: identifyService.allowsOnApps,
        refuseCrossSite: (req) => appsCrossSiteRefusal(req, appsSettings.origin, { safe: true })
    },
    canAccess: moduleAccess.canAccess,
    canAccessPage: moduleAccess.canAccessPage,
    logger: require('./services/logger').logger
});
app.upgradeService = upgradeService;
// Projects: the owner module registers a provider while loading; core serves it to every signed-in user (not behind
// that module's access gate - project membership, decided by the provider, is the control). See services/projectsService.js.
const runSql = async (sql, params) => { let c; try { c = await pool.getConnection(); return await c.query(sql, params); } finally { if (c) c.release(); } };
const projectSettings = createProjectSettingsService({ run: runSql });
const projectsService = createProjectsService({
    loadUserById, loadActiveUserById, canAccessModule: moduleAccess.canAccess, settings: projectSettings,
    getWorkspacePath: (user) => getUserWorkspacePath(pool, user), logger: require('./services/logger').getLogger('projects')
});
app.projectsService = projectsService;
app.use(`${config.apiBasePath}/projects`, createProjectsRouter({
    service: projectsService, settings: projectSettings, authenticateToken, logger: require('./services/logger').getLogger('projects')
}));
// coreApi.notify / hasPage / listPageUsers (services/moduleNotifyService.js), bound to the calling module by moduleLoader.js.
const notifyService = createModuleNotifyService({ run: runSql, sendEmail: require('./services/emailService').sendEmail, logger: require('./services/logger').getLogger('notify') });
const pagesService = createModulePagesService({
    run: runSql,
    loadUserById,
    canAccessPage: moduleAccess.canAccessPage,
    pageLevel: moduleAccess.pageLevel,
    getDeclaredPageKeys: (id) => {
        const m = getModules().find((x) => x.id === id);
        return m ? getDeclaredPagesLive(id, m.declaredPages).map((p) => p.key) : [];
    },
    logger: require('./services/logger').getLogger('notify')
});
const nucleoService = createNucleoService({ run: runSql, logger: require('./services/logger').getLogger('nucleo') });
const screensService = createScreensService({
    nucleo: nucleoService, canAccess: moduleAccess.canAccess, canAccessPage: moduleAccess.canAccessPage, logger: require('./services/logger').getLogger('screens')
});
const screenStatsService = require('./services/screenStatsService').createScreenStatsService({
    authorize: (user, moduleId, app, screen) => screensService.authorize(user, moduleId, app, screen),
    dir: process.env.SCREEN_STATS_DIR || path.join(__dirname, '..', '..', 'logs'),
    logger: require('./services/logger').getLogger('screens')
});
app.use(`${config.apiBasePath}/screens`, createScreensRouter({
    service: screensService, stats: screenStatsService, authenticate: authenticateToken, authenticateFromQuery: authenticateTokenFromHeaderOrQuery,
    logger: require('./services/logger').getLogger('screens')
}));
// The module `help` holds the help (and its staff's articles) and takes what readers say (coreApi.registerHelpProvider).
const helpProvider = createHelpProviderRegistry({ logger: require('./services/logger').getLogger('help') });
app.use(`${config.apiBasePath}/user-help`, createHelpRouter({
    provider: helpProvider,
    service: createHelpService({ source: helpProvider.source, logger: require('./services/logger').getLogger('help') }),
    authenticate: authenticateToken, getModules, canAccess: moduleAccess.canAccess, canAccessPage: moduleAccess.canAccessPage,
    getPageKeys: (id) => {
        const m = getModules().find((x) => x.id === id);
        return m ? getDeclaredPagesLive(id, m.declaredPages).map((p) => p.key) : [];
    },
    logger: require('./services/logger').getLogger('help')
}));
// The modules' routes are mounted here, in this place among core's, whenever they are loaded.
const moduleRoutes = express.Router();
app.use(moduleRoutes);
// coreApi.docs reads the installed help module's docs/ folder first, then this checkout's own docs link (development).
const docsLogger = require('./services/logger').getLogger('docs');
const docsService = createDocsService({
    logger: docsLogger,
    candidates: [
        { label: 'the installed help module', dir: path.join(modulesDir(), 'help', 'docs') },
        { label: "this checkout's docs link", dir: path.join(__dirname, '..', '..', '..', 'docs') }
    ]
});
// The daily report (Daily reports page): built after midnight from each module's part, e-mailed with a PDF
const { createDailyReports } = require('./services/dailyReportService');
const { encryptBuffer, decryptBuffer } = require('./services/cryptoService');
const dailyReports = createDailyReports({
    pool, parts: require('./services/dailyReportParts').getDailyReportParts(), getModules, canAccess: moduleAccess.canAccess,
    loadUser: loadUserById, coreNumbers: require('./services/dailyReportCore').createCoreNumbers({ pool, getModules }),
    renderPdf: (html) => require('./services/pdfService').htmlToPdf(html), sendMail: require('./services/emailService').sendEmail,
    encrypt: encryptBuffer, decrypt: decryptBuffer, superuserRole: config.superuserRole, logger: require('./services/logger').getLogger('daily-report')
});
app.use(`${config.apiBasePath}/daily-reports`, require('./routes/dailyReportsRoutes').createDailyReportsRouter({
    reports: dailyReports, pool, authenticate: authenticateToken, checkRole, superuserRole: config.superuserRole, logger: require('./services/logger').getLogger('daily-report')
}));

// Programs shown inside MFF through core's one proxy: coreApi.createEmbeddedApp (services/embeddedApp.js).
const embeddedService = require('./services/embeddedApp').createEmbeddedAppService({
        apiBasePath: config.apiBasePath, getAppsOrigin: () => (appsSettings ? appsSettings.origin : null), authenticateToken,
        // MFF's own sign-in for a person who starts a program from their own computer: the page "open-app" of the web app
        getSignInUrl: () => {
            try { return `${new URL(config.frontendUrl).origin}${String(process.env.PUBLIC_URL_PATH || '').replace(/\/+$/, '')}/open-app`; } catch (_) { return null; }
        },
        apps: appsListener, upgrade: upgradeService, loadActiveUser: loadActiveUserById,
        canAccess: moduleAccess.canAccess, canAccessPage: moduleAccess.canAccessPage,
        refuseCrossSite: appsSettings ? (req) => appsCrossSiteRefusal(req, appsSettings.origin) : null,
        refuseCrossSiteSocket: appsSettings ? (req) => appsCrossSiteRefusal(req, appsSettings.origin, { safe: true }) : null,
        logger: require('./services/logger').getLogger('embedded-app')
});
app.use(`${config.apiBasePath}/open-app`, require('./routes/openAppRoutes').createOpenAppRouter({
    embedded: embeddedService, authenticate: authenticateToken, logger: require('./services/logger').getLogger('embedded-app')
}));

const moduleCoreApi = {
    _upgrade: upgradeService,
    _identify: identifyService,
    _embedded: embeddedService,
    _apps: appsListener,
    // The public address of the apps origin ("http(s)://host[:port]"), or null when this deployment has none. A module
    // with "origin": "apps" routes builds their URL from it, and keeps that feature off when it is not a string.
    appsOrigin: appsSettings ? appsSettings.origin : null,
    _serviceTokens: serviceTokenService,
    // Jobs on Nucleo (services/nucleoService.js; NUCLEO_* in App_backend/.env). A module gets coreApi.nucleo, bound to
    // its own id, never the address or the token.
    _nucleo: nucleoService,
    // coreApi.secrets (services/moduleSecretsService.js), bound to the calling module by moduleLoader.js.
    _secrets: require('./services/moduleSecretsService').createModuleSecretsService({
        run: runSql, encrypt: require('./services/cryptoService').encrypt, decrypt: require('./services/cryptoService').decrypt,
        logger: require('./services/logger').getLogger('secrets')
    }),
    // Screens generated from a program's .ui files (services/screensService.js): the routes are mounted below.
    _screens: screensService,
    // The server's folders under /home (services/serverFoldersService.js). A module gets coreApi.serverFolders.
    _serverFolders: createServerFolders({
        canAccessPage: moduleAccess.canAccessPage, authenticate: authenticateToken,
        logger: require('./services/logger').getLogger('folders')
    }),
    _projects: projectsService,
    _help: helpProvider,
    _updateSteps: require('./services/moduleUpdateSteps').getUpdateSteps(),
    _dailyReport: require('./services/dailyReportParts').getDailyReportParts(),
    // The shared tag list and the suppliers (services/tagsService.js, suppliersService.js): a module keeps ids only.
    tags: tagsService.forModules,
    suppliers: suppliersService.forModules,
    // Equipment groups (Users & Groups): who may use which equipment, and whether it has to be booked. forUser(user),
    // mayUse(user, keyOrEquipmentId), groups(), members(groupId), groupsOf(user), groupsUsing(equipmentId), setBookingNeeded(equipmentId, on, by).
    // item(id, user?) -> { id, name } or null: one Lab item's name, asked of Lab as that person (or as an active administrator
    // when none is given); null when Lab does not have it or cannot be asked.
    // equipment.adminsOf(equipmentId) -> { users: [{ id, name }], groups: [{ id, name }], computers: [{ id, name }] }: who administers
    // that Lab item (people first name first): its own list together with the Administrators box of its attached Windows computers.
    // equipment.setAdmins(equipmentId, { userIds, groupIds }, by): afterwards exactly these administer it, in the list and in the
    // Administrators box of each attached Windows computer (applied there); 403 for others than an administrator or developer
    // where a computer is attached, 409 for a person or group that is gone, history with `by`.
    equipment: { ...equipmentGroups.forModules, item: equipmentItem,
        adminsOf: (equipmentId) => require('./services/linuxRegisterService').equipmentAdmins(equipmentId),
        setAdmins: (equipmentId, input, by) => require('./services/linuxRegisterService').setEquipmentAdmins(equipmentId, input, by) },
    // windowsComputers.apply(machineId, byUser): re-works that Windows computer's users (its equipment groups and the
    // Administrators box), then plan and apply, as a save of the boxes does; the same result as a save gives.
    // The one list of rooms. rooms.list() -> [{ id, name }]; rooms.item(id) -> { id, name } or null; rooms.ensure(names) adds each
    // name not there yet (a module with rooms of its own brings them in once) and gives back those rooms as [{ id, name }].
    // Keep the room's id, never its name; ask core for the name.
    rooms: rooms.forModules,
    // windowsComputers.access(machineId) -> { id, name, groups: [{ id, kind, name, level, memberNames }], users: [{ id, name, signIn }],
    // admins: [{ id, name, signIn }] }: who has access to that computer, read from core (names first name first).
    windowsComputers: { access: (machineId) => require('./services/linuxRegisterService').windowsAccess(machineId), apply: (machineId, by) => require('./services/linuxRegisterService').applyWindows(machineId, by)
        .then((result) => ({ ...result, message: require('./services/windowsAnswer').windowsMessage(result.notDone) })) },
    _notify: notifyService,
    _pages: pagesService,
    authenticateToken,
    authenticateTokenFromHeaderOrQuery,
    checkRole,
    pool,
    // The one staff check (services/staffAccess.js): isStaff(req.user) is developer, administrator, facility_manager or
    // facility_staff; isAdministrator(req.user) is developer, administrator (and SUPERUSER_ROLE); staffRoles is the list, for checkRole().
    isStaff: (user) => require('./services/staffAccess').isStaff(user, config.superuserRole),
    isAdministrator: (user) => require('./services/staffAccess').isAdministrator(user, config.superuserRole),
    staffRoles: require('./services/staffAccess').STAFF_ROLES.slice(),
    listRoles: () => getAllRoles(pool),
    getUserRoles: (user) => getRolesForUser(user, pool),
    listUsers: () => getAllUsers(pool),
    // A group's PIs (users, primary first): [{ user_id, is_primary, username, name, email, ... }] / { [groupId]: [...] }
    getGroupPis: (groupId) => require('./services/groupPisService').getGroupPis(pool, groupId),
    listGroupPis: () => require('./services/groupPisService').listGroupPis(pool),
    // Every group, archived ones included and marked: [{ id, group_name, archived_at }] (archived_at null = active)
    listGroups: () => require('./services/groupsService').listGroups(pool),
    // Every job position a user can hold, in the order core shows them: [{ id, name }] (a user has one, or none: job_position_id)
    listJobPositions: () => require('./services/jobPositionsService').listJobPositions(pool),
    // The modules this user may use right now (module access applied): [{ id, label, version }]. For a module that
    // wants to know, on the server, whether another module's item can be opened by this user.
    getModulesForUser: async (user) => (await moduleAccess.filterModulesFor(user, getModules()))
        .map((m) => ({ id: m.id, label: m.label, version: m.version })),
    // Every date a module's server writes for people (e-mails, exports, messages) is day month year: formatDate /
    // formatDateTime / formatDateShort ... (utils/dates.js, the same functions as the web app's coreApi.dates).
    dates: require('./utils/dates'),
    // Chart data helper: rows -> [{key,name,value}] for the shared DrillDownPie (utils/chartData.js)
    toChartSlices: require('./utils/chartData').toChartSlices,
    chartResponse: require('./utils/chartData').chartResponse,
    getUserWorkspacePath: (user) => getUserWorkspacePath(pool, user),
    // Work inside a project: the OWNER's folder, for somebody who may write in it (services/projectsService.js).
    getProjectWorkspace: (userOrId, projectId, options) => projectsService.workspace(userOrId, projectId, options),
    // Read-only shared documentation (services/docsService.js): available() / list() / read(name). Never a path.
    docs: docsService,
    callModule,
    // Internal (stripped by moduleLoader.js, never reaches a module): the background identity service. A module only
    // gets callModuleAsUser / getUserWorkspacePathForUserId bound to its own id. See services/moduleBackground.js.
    _background: createModuleBackgroundService({
        run: runSql,
        getModuleList: () => getModules(),
        canActFor,
        canAccessPage: moduleAccess.canAccessPage,
        callModule,
        signToken: signAccessToken,
        getWorkspacePath: (user) => getUserWorkspacePath(pool, user)
    }),
    apiBasePath: config.apiBasePath,
    config: {
        apiBasePath: config.apiBasePath,
        appName: config.appName,
        bannerTitle: config.bannerTitle,
        superuserRole: config.superuserRole,
        nodeEnv: config.nodeEnv
    }
};
// Run directly, the server listens first and loads them afterwards (at the end of this file).
if (require.main !== module) loadModules(moduleRoutes, moduleCoreApi);

// Module registry endpoint (no auth required — the frontend needs it before login
// to know what to render). Returns [] until a module is installed under src/core/.
// With a valid token the list is filtered to the modules that user may access (see
// moduleAccessService.js), so a module they cannot use never reaches their sidebar,
// tab bar or routes. With NO token it is the full list. A token that is expired or refused
// gets 401, never the full list (the frontend renews it and asks again), and any failure to
// build the list is a 503, never an unfiltered answer. Each entry's
// own "declaredPages" is re-read from that module's module.manifest.json on every
// request (getDeclaredPagesLive, falling back to the startup snapshot on any read/parse
// error) rather than frozen at startup, so adding/editing a declared page takes effect on
// the next request, not only after a full backend restart; "pages" is added per caller -
// null (no restriction) when logged out, since there's no user to check page grants
// against, same as the whole-module list itself being unfiltered.
app.get(`${config.apiBasePath}/modules`, authenticateTokenOptional, async (req, res) => {
    try {
        // A module (or page) that restricts itself (coreApi.registerAccessRestriction) is not even named to a caller
        // it refuses, and never to one who is not signed in.
        const modules = req.user ? await filterModulesFor(req.user, getModules()) : anonymousModules(getModules());
        const withPages = await Promise.all(modules.map(async (m) => {
            const declaredPages = await visiblePages(req.user, m.id, getDeclaredPagesLive(m.id, m.declaredPages));
            const pageLevels = req.user ? await pageLevelsFor(req.user, m.id, declaredPages.map((p) => p.key)) : null;
            return {
                ...m,
                declaredPages,
                pages: pageLevels && declaredPages.map((p) => p.key).filter((key) => pageLevels[key]),
                pageLevels
            };
        }));
        res.json(withPages);
    } catch (err) {
        console.error('Could not build the module list:', err.message);
        res.status(503).json({ error: 'The module list is unavailable. Try again shortly.' });
    }
});

// Health check endpoint
app.get(`${config.apiBasePath}/health`, (req, res) => {
    const loading = startup.state();
    res.json({ status: 'ok', timestamp: new Date(), ...(loading ? { starting: true, modulesLoaded: loading.done, modules: loading.total } : {}) });
});

// Which version of the web app is being served, so that pages left open reload themselves after an update
// (services/appVersionService.js). No sign-in.
const appVersion = createAppVersionService({
    buildDir: path.join(__dirname, '../../../App_frontend/build'),
    revision: gitCommitCount,
    modules: getModules,
    job: () => require('./services/moduleFinalizeJob').getFinalizeJob().get()
});
app.get(`${config.apiBasePath}/app-version`, (req, res) => {
    res.set('Cache-Control', 'no-store');
    // while starting, a page must neither reload nor take the half-loaded modules for a new version
    res.json({ ...appVersion.get(), ...(startup.starting() ? { updating: true } : {}) });
});

// Public configuration endpoint (no auth required)
// Serves all frontend configuration from backend .env
app.get(`${config.apiBasePath}/config`, (req, res) => {
    try {
        const appName = config.appName;
        const bannerTitle = config.bannerTitle;

        // Log warning if config is missing
        if (!appName) {
            console.warn('⚠ WARNING: APP_NAME not set in .env file');
        }
        if (!bannerTitle) {
            console.warn('⚠ WARNING: APP_BANNER_TITLE not set in .env file');
        }

        console.log('Config endpoint called - appName:', appName, 'bannerTitle:', bannerTitle);

        const apiBasePath = config.apiBasePath || '/api';

        res.json({
            appName: appName,
            bannerTitle: bannerTitle,
            apiBasePath: apiBasePath,
            version: config.version,
            commitCount: gitCommitCount,
            deploymentMode: config.deploymentMode,
            REACT_APP_UPLOADS_BASE_PATH: process.env.REACT_APP_UPLOADS_BASE_PATH || `${apiBasePath}/files`,
            REACT_APP_FILE_DOWNLOAD_PATH: process.env.REACT_APP_FILE_DOWNLOAD_PATH || `${apiBasePath}/files`,
            REACT_APP_API_BASE_PATH: process.env.REACT_APP_API_BASE_PATH || apiBasePath
        });
    } catch (err) {
        console.error('Error fetching config:', err);
        res.status(500).json({ error: 'Failed to fetch configuration' });
    }
});

// Optional Prometheus metrics
if (process.env.ENABLE_METRICS === 'true') {
    const client = require('prom-client');
    client.collectDefaultMetrics();
    app.get(`${config.apiBasePath}/metrics`, async (req, res) => {
        try {
            res.set('Content-Type', client.register.contentType);
            res.end(await client.register.metrics());
        } catch (err) {
            res.status(500).end(err.message);
        }
    });
}

// A request body the JSON parser refused: 400 / 413 with the reason, and the body itself never logged
// (middleware/bodyErrors.js). Everything else goes on to the handler below.
app.use(require('./middleware/bodyErrors').createBodyErrorHandler({
    logger: require('./services/logger').logger, redactUrl: require('./services/logger').redactUrl
}));

// Error handling middleware
app.use((err, req, res, next) => {
    const { logger } = require('./services/logger');
    logger.error({ err }, 'Unhandled error');
    res.status(500).json({
        success: false,
        message: 'An unexpected error occurred',
        error: process.env.NODE_ENV === 'production' ? undefined : err.message
    });
});

// Start the server — only when run directly (`node src/core/index.js`), not when
// require()'d (e.g. by tests via supertest, which binds its own ephemeral server
// around the exported app). Otherwise the real listener stays open and prevents
// the process — and test runners like Jest — from ever exiting cleanly.
if (require.main === module) {
    // SIGTERM / Ctrl-C end what core and the modules started, then this process, within seconds
    require('./services/shutdown').getShutdown().install();
    const PORT = config.port || 3000;
    const { logger } = require('./services/logger');

    // Verifies config.deploymentMode (DEPLOYMENT_MODE in .env) against what's
    // actually recorded in core_deployment_mode before accepting any traffic -
    // see docs/MFF-Core_predetermined-mode.md. This is what makes "switching
    // modes requires a fresh install" a real, enforced fact instead of just a
    // documented convention: an .env edit alone can never flip a live
    // deployment's mode, since the database's own recorded value always wins.
    (async () => {
        let conn;
        try {
            conn = await pool.getConnection();

            // A deployment that predates this feature (including current
            // production) never gets core_deployment_mode created just by a
            // plain `git pull` + rebuild - schema.sql is only actually
            // re-applied via install/setup-database.js or the Database
            // Management "Apply Schema" button, neither of which a normal
            // code deploy runs automatically. Confirmed live: a real
            // production restart hit ER_NO_SUCH_TABLE here and crash-looped
            // instead of self-healing, because this used to assume the table
            // already existed. CREATE TABLE IF NOT EXISTS makes this self-
            // heal step fully self-contained - it never depends on schema.sql
            // having been separately applied first.
            await conn.query(`
                CREATE TABLE IF NOT EXISTS core_deployment_mode (
                    id TINYINT NOT NULL PRIMARY KEY DEFAULT 1,
                    mode ENUM('standard','predetermined') NOT NULL,
                    set_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);

            const rows = await conn.query('SELECT mode FROM core_deployment_mode WHERE id = 1');

            if (rows.length === 0) {
                // No row at all - either a predetermined install whose
                // setup-database.js run somehow skipped the insert (shouldn't
                // happen), or the far more common case: the table above was
                // just created fresh (or existed but was empty) on a
                // deployment that predates this feature. Every such
                // deployment already IS a standard deployment - config.
                // deploymentMode already defaults to 'standard' with no .env
                // change needed, so recording that now requires zero action
                // and changes no behavior.
                await conn.query('INSERT INTO core_deployment_mode (id, mode) VALUES (1, ?)', [config.deploymentMode]);
                logger.warn(
                    { mode: config.deploymentMode },
                    'core_deployment_mode had no row (pre-existing deployment) - recorded current DEPLOYMENT_MODE as this database\'s permanent mode'
                );
            } else if (rows[0].mode !== config.deploymentMode) {
                logger.fatal(
                    { recordedMode: rows[0].mode, configuredMode: config.deploymentMode },
                    'DEPLOYMENT_MODE in .env does not match the mode this database was installed with. Switching deployment mode requires a fresh install (new database), not an .env edit. Refusing to start.'
                );
                process.exitCode = 1;
                process.exit(1);
                return;
            }
        } catch (err) {
            logger.fatal({ err }, 'Failed to verify deployment mode at startup');
            process.exitCode = 1;
            process.exit(1);
            return;
        } finally {
            if (conn) conn.release();
        }

        // An earlier module Install appended `App_frontend/src/core/<id>/` lines to the tracked .gitignore, which makes
        // core's next `git pull` abort. Move exactly those lines to .git/info/exclude and restore the file (anything
        // else in a modified .gitignore is a person's edit and is left alone). Idempotent; never blocks startup.
        try {
            const r = require('./services/moduleInstallHygiene').repairCoreGitignore(path.join(__dirname, '..', '..', '..'));
            if (r.repaired) logger.warn({ moved: r.moved }, 'Restored the tracked .gitignore: module ignore lines moved to .git/info/exclude');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not check the tracked .gitignore');
        }
        // Every installed module folder (and the Claude-file backups) goes into .git/info/exclude, so none of them
        // shows up as untracked noise in core's checkout. Idempotent; never blocks startup.
        try {
            const repoRoot = path.join(__dirname, '..', '..', '..');
            const r = require('./services/moduleInstallHygiene').excludeInstalledModules(repoRoot, path.join(repoRoot, 'App_frontend', 'src', 'core'));
            if (r.patterns.length) logger.warn({ added: r.patterns }, 'Added installed module folders / Claude backups to .git/info/exclude');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not update .git/info/exclude');
        }

        // Refresh tokens are stored as digests: convert any stored in clear.
        try {
            await require('./services/tokenDigest').digestStoredTokens(pool);
        } catch (err) {
            logger.error({ err }, 'Could not convert the stored refresh tokens: those sign-ins will have to be made again');
        }

        // Account type (standard / no_login) and registration_pending on setup_users: add them to a deployment
        // that predates them (idempotent; the one-time backfill keeps today's approval list). Never blocks startup.
        try {
            const r = await require('./services/accountsService').ensureAccountSchema(pool);
            if (r.addedType || r.addedPending) logger.warn(r, 'Added setup_users.account_type / registration_pending');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the account type schema');
        }

        // Registrations matched to a no-login record, and the merge log: create the two tables on a deployment that
        // predates them. Never blocks startup.
        try {
            await require('./services/accountMergeService').ensureRegistrationSchema(pool);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the registration / merge-log tables');
        }

        // Group PIs (setup_group_pis): create on a deployment that predates it, link groups whose free-text PI email matches
        // a user, keep exactly one primary per group. Idempotent, never blocks startup.
        try {
            const r = await require('./services/groupPisService').ensureGroupPisSchema(pool);
            if (r.created || r.backfilled || r.repaired) logger.warn(r, 'Group PIs: table ensured / groups linked / primaries repaired');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the group PIs schema');
        }

        // Audit table of background (no-request) module calls (core_module_background_audit): create on a deployment that
        // predates it, prune rows older than 180 days. Never blocks startup.
        try {
            const r = await ensureBackgroundAuditSchema(pool);
            if (r.pruned) logger.info(r, 'Pruned old background-call audit rows');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the background audit schema');
        }

        // Facility-wide branding slots (core_app_branding): create on a deployment that predates it and copy what is live
        // today (the most recent app logo / favicon / login logo) into it, once. Never blocks startup.
        try {
            const r = await require('./services/brandingService').ensureBrandingSchema(pool);
            if (r.created) logger.warn(r, 'Created core_app_branding and copied the live branding into it');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the branding schema');
        }

        // Service tokens table (core_service_tokens): create on a deployment that predates it. Never blocks startup.
        try {
            await ensureServiceTokenSchema(runSql);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the service tokens schema');
        }

        // Nucleo jobs table (core_nucleo_jobs): create on a deployment that predates it. Never blocks startup.
        try {
            await ensureNucleoSchema(runSql);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the Nucleo jobs schema');
        }

        // Module secrets table (core_module_secrets): create on a deployment that predates it. Never blocks startup.
        try {
            await require('./services/moduleSecretsService').ensureModuleSecretsSchema(runSql);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the module secrets schema');
        }

        // Per-user page state table (core_page_state): create on a deployment that predates it. Never blocks startup.
        try {
            await require('./services/pageStateService').ensurePageStateSchema(pool);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the page state schema');
        }

        // Files attached to announcements (core_announcement_files): create on a deployment that predates it.
        try {
            await require('./services/announcementFiles').ensureAnnouncementFilesSchema(pool);
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the announcement files schema');
        }

        // Shared tags, suppliers and feedback: create on a deployment that predates them. Each on its own.
        for (const [name, ensure] of [
            ['tags', require('./services/tagsService').ensureTagsSchema],
            ['suppliers', require('./services/suppliersService').ensureSuppliersSchema],
            ['feedback', require('./services/feedbackService').ensureFeedbackSchema],
            ['blocked user names', require('./services/reservedNames').ensureReservedNamesSchema],
            ['user name changes', require('./services/usernameChange').ensureUsernameChangeSchema],
            ['storage grants', require('./services/resourcesService').ensureStorageGrantSchema],
            ['Equipment groups', require('./services/equipmentGroupsService').ensureEquipmentSchema],
            ['Rooms', require('./services/roomsService').ensureRoomsSchema],
            ['Requests', require('./services/requestsService').ensureRequestsSchema],
            ['Daily reports', require('./services/dailyReportService').ensureDailyReportSchema],
            ['Linux accounts', require('./services/linuxRegisterService').ensureLinuxSchema],
            ['job access', require('./services/jobAccessService').ensureJobSchema]
        ]) {
            try {
                await ensure(pool);
            } catch (err) {
                logger.warn({ err: err.message }, `Could not ensure the ${name} schema`);
            }
        }

        // Page access levels (none / read / write): add them to the grants made before they existed, then keep what
        // each page of a module already in use gave to everyone, for the day that module starts using levels.
        try {
            const levels = require('./services/pageLevels');
            if ((await levels.ensurePageLevelSchema(pool)).migrated) logger.warn('Page access grants now have a level: the existing ones are "write" (a copy is kept in the *_before_levels tables)');
            moduleAccess.invalidate();
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the page access level schema');
        }

        // Job positions (setup_job_positions + setup_users.job_position_id): create/seed on a deployment that predates
        // them, idempotent, so a plain pull + restart is enough. Never blocks startup.
        try {
            const r = await require('./services/jobPositionsService').ensureJobPositionsSchema(pool);
            if (r.addedColumn) logger.warn('Added setup_users.job_position_id and the job positions lookup table');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not ensure the job positions schema');
        }

        // One-time, idempotent repair on every start: active users with no stored role get the default role
        // (the Users form used to show "Facility user" for them although nothing was saved - see
        // services/rolesService.js backfillDefaultRoles). Never blocks startup.
        try {
            const changed = await require('./services/rolesService').backfillDefaultRoles(pool);
            if (changed > 0) logger.warn({ users: changed }, `Gave the default role (facility_user) to ${changed} active user(s) that had no role stored`);
            else logger.info('Role backfill: every active user already has a role');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not run the default-role backfill');
        }

        // The apps port first, on 127.0.0.1 only: modules have already been told its address, so without it the backend
        // does not start.
        if (appsListener) {
            try {
                upgradeService.attachApps(await appsListener.listen());
                logger.info({ port: appsListener.port, host: appsListener.host, origin: appsListener.origin }, 'Apps origin listening');
            } catch (err) {
                logger.fatal({ err, port: appsListener.port }, 'Could not listen on APPS_BACKEND_PORT. Refusing to start.');
                process.exit(1);
                return;
            }
        }

        startup.begin();
        const server = app.listen(PORT, () => {
            logger.info({ port: PORT, basePath: config.apiBasePath, seconds: Math.round(process.uptime() * 10) / 10 }, 'Server started');
        });
        upgradeService.attach(server);   // every WebSocket upgrade goes through core's checks (services/moduleUpgrade.js)

        // The modules, now that the server answers. A stop asked for meanwhile ends the loading.
        const shutdown = require('./services/shutdown').getShutdown();
        await startupWarm.warmAsync('modules');
        try {
            if (!await loadModulesSteadily(moduleRoutes, moduleCoreApi, { onProgress: startup.progress, shouldStop: shutdown.isShuttingDown })) return;
        } catch (err) {
            // (a module that fails is skipped by the loader itself: this is core's own list of folders)
            logger.error({ err }, 'Could not load the modules');
        }

        // Needs every module's declared pages
        try {
            const levels = require('./services/pageLevels');
            const pinned = await levels.pinExistingModules(pool, getModules());
            if (pinned.length) logger.warn({ modules: pinned }, 'Kept the page access these modules had before levels');
            moduleAccess.invalidate();
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not keep the page access of the modules');
        }

        // A module Install/Update/Remove ends by restarting this process (see
        // services/moduleFinalizeJob.js) - reconcile its saved state now that the
        // restart has happened, so the admin page can report the final outcome.
        try {
            const recovered = require('./services/moduleFinalizeJob').getFinalizeJob().recoverAfterRestart();
            if (recovered) logger.info({ action: recovered.action, moduleId: recovered.moduleId, status: recovered.status }, 'Module job state recovered');
        } catch (err) {
            logger.warn({ err: err.message }, 'Could not recover module job state');
        }

        startup.ready();
        logger.info({ modules: getModules().length, seconds: Math.round(process.uptime() * 10) / 10 }, 'All modules loaded');
        // Once, now that every module (the help module included) is on disk: where coreApi.docs reads from, or why nowhere.
        docsLogger.info(docsService.describe());

        // the update steps of the modules the last job touched, now that their new code is loaded and served
        require('./services/moduleFinalizeJob').getFinalizeJob().runUpdateSteps()
            .catch((err) => logger.warn({ err: err.message }, 'Could not run the modules\' update steps'));
        // the commits pulled since the last start: every REQ-<id> in them is a request now installed in production
        requests.markCoreSinceLastStart({ dir: path.join(__dirname, '..', '..', '..'), version: `${config.version}${gitCommitCount ? `.${gitCommitCount}` : ''}` })
            .then((done) => { if (done.length) logger.info({ requests: done.map((d) => d.code) }, 'Requests installed with this update'); })
            .catch((err) => logger.warn({ err: err.message }, 'Could not read the requests fixed by this update'));
        require('./services/linuxRegisterService').start();   // compares the machines with the register every few minutes
        const jobAccess = require('./services/jobAccessService');
        require('./services/linuxRegisterService').setBeforeDisable(jobAccess.beforeDisable);   // jobs are blocked first
        require('./services/signOutEvents').register('core', ({ reason }) => {
            if (reason === 'deactivated' || reason === 'deleted') return jobAccess.sync();
        });
        jobAccess.start();
        dailyReports.start();   // after midnight; a midnight missed while MFF was off is made now

        // for the next start
        startupWarm.remember(Object.keys(require.cache), {
            extra: moduleFolders().flatMap((m) => ['module.manifest.json', 'package.json'].map((f) => path.join(m.moduleDir, f)))
        });
    })();
}

module.exports = app;
