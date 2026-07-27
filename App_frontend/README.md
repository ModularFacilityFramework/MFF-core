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
│       │   └── ProtectedRoute.js
│       ├── config/
│       │   └── appConfig.js       # Fetches config from /api/config at startup
│       ├── context/
│       │   └── AuthContext.js     # Auth state, login/logout/MFA flow
│       ├── hooks/
│       │   └── useRoles.js
│       ├── styles/
│       │   └── AppLayout.module.css
│       ├── App.js                 # Root component, router
│       ├── Dashboard.js
│       ├── LoginPage.js           # Includes MFA challenge screen
│       ├── RegisterPage.js        # Includes post-registration MFA setup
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
│           └── PreferencesTab.js  # Includes MFA management (Security tab)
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

## Deployment as a Systemd Service

1. Copy and configure the example service file:
   ```bash
   cp ../services/mff-frontend-port.service.example /etc/systemd/system/your-app-frontend.service
   sudo nano /etc/systemd/system/your-app-frontend.service
   ```
2. Reload and enable:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable your-app-frontend.service
   sudo systemctl start your-app-frontend.service
   sudo systemctl status your-app-frontend.service
   ```

## Further Documentation

- [User Guide](../docs/user-guide.md)
- [Developer Setup](../docs/dev-setup.md)
- [Troubleshooting](../docs/troubleshooting.md)
