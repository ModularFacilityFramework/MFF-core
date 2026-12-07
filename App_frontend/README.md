# Frontend

React frontend for MFF-core. No `.env` of its own — all runtime configuration is fetched from the backend's `/api/config` endpoint at startup.

## Project Structure

This whole repo is MFF-core, so `src/` is organized as one `core/` tree, with a `setup/` subfolder for the users/groups/roles/MFA/preferences domain. A future module adds its own `src/core/<moduleName>/` folder, sibling to `setup/`, following the same convention. `index.js`/`index.css` stay at `src/` root — Create React App hardcodes `src/index.js` as the entry point.

```
App_frontend/
├── public/                   # Static assets (favicon, index.html, manifest)
├── src/
│   ├── index.js               # CRA entry point — fixed location, cannot move
│   ├── index.css
│   └── core/
│       ├── api/
│       │   └── client.js          # Axios instance; auth header, token refresh, file URL builders
│       ├── components/
│       │   ├── ErrorBoundary.js
│       │   ├── Layout.js
│       │   ├── ProtectedRoute.js
│       │   └── Sidebar.js         # Left-hand navigation
│       ├── config/
│       │   ├── appConfig.js       # Fetches config from /api/config at startup
│       │   ├── modules.js         # Fetches the active module list from /api/modules
│       │   └── storageKeys.js
│       ├── context/
│       │   └── AuthContext.js     # Auth state, login/logout/MFA flow
│       ├── hooks/
│       │   ├── useModuleAccess.js
│       │   └── useRoles.js
│       ├── styles/
│       │   ├── AppLayout.module.css
│       │   └── Sidebar.module.css
│       ├── moduleLoader.js
│       ├── moduleSlots.js         # registerDashboardTab / registerMenuPage for modules
│       ├── App.js                 # Root component, router
│       ├── Dashboard.js
│       ├── LoginPage.js           # Includes MFA challenge screen
│       ├── RegisterPage.js        # Includes post-registration MFA setup
│       ├── ForceMfaSetup.js       # Mandatory MFA enrollment screen
│       ├── ResetPasswordPage.js
│       ├── AnnouncementsTab.js
│       ├── Tickets.js
│       ├── FileUploadTab.js
│       ├── CollaborationPage.js
│       ├── SearchPage.js
│       ├── ReportsPage.js
│       ├── Feedback.js
│       └── setup/                 # setup-domain pages
│           ├── UserTab.js
│           ├── UsersManagement.js
│           ├── GroupsTab.js
│           ├── PreferencesTab.js  # Includes MFA management (Security tab)
│           └── access/            # Module access editor (AccessEditor.js, AccessSummary.js, types.js)
├── package.json
└── README.md
```

## Running the Application

1. Install dependencies:
   ```bash
   npm install
   ```

2. Start the dev server:
   ```bash
   npm start
   ```

   No `.env` file is needed — configuration is fetched from the backend at runtime. Set `REACT_APP_API_BASE_PATH` only if you need to override the default API path during local development.

## Deployment

**Development** (always-on dev server, e.g. a shared dev box): run the CRA dev server under systemd via `services/mff-frontend-dev.service.example`.
```bash
cp ../services/mff-frontend-dev.service.example /etc/systemd/system/your-app-frontend-dev.service
sudo nano /etc/systemd/system/your-app-frontend-dev.service
sudo systemctl daemon-reload
sudo systemctl enable --now your-app-frontend-dev.service
```

**Production**: there is no frontend systemd service. Run `npm run build` once per deploy and let Apache serve the resulting `build/` folder directly as static files — no persistent Node process needed for the frontend in production. See the root [README](../README.md#running-in-production) for the full build + Apache vhost walkthrough.

## Further Documentation

The documentation lives in the separate `MFF-Module-Help-Documentation` repo (the Help & documentation module), not in this one. `docs` at the root of this repo is only a link to `../MFF-Module-Help-Documentation/docs`, so it resolves once `MFF-Module-Help-Documentation` is checked out alongside this repo (in the same parent folder). Files there:

- `docs/MFF-Core_user-guide.md` - User Guide
- `docs/MFF-Core_dev-setup.md` - Developer Setup
- `docs/MFF-Core_troubleshooting.md` - Troubleshooting
