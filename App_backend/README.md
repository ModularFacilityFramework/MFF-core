# Backend

Node.js/Express backend for MFF-core, following a modular architecture: config, middleware, models, routes, services.

## Project Structure

This whole repo is MFF-core, so `src/` is organized as one `core/` tree, with a `setup/` subfolder for the users/groups/roles/MFA/preferences domain. A future module adds its own `src/core/<moduleName>/` folder, sibling to `setup/`, following the same convention.

```
App_backend/
├── install/
│   ├── schema.sql             # Canonical database schema — no migrations, this is the single source of truth
│   ├── setup-database.js      # Creates the database/user and imports schema.sql
│   └── create-admin-user.js   # Interactive first admin creation
├── src/
│   └── core/
│       ├── config/
│       │   ├── app.js            # Application configuration from .env
│       │   └── database.js       # Database connection pool
│       ├── db/
│       │   └── index.js
│       ├── middleware/
│       │   ├── auth.js           # JWT authentication + role-based access control
│       │   └── bigIntSerializer.js
│       ├── routes/               # core-domain routes
│       │   ├── authRoutes.js
│       │   ├── announcementsRoutes.js
│       │   ├── notificationsRoutes.js
│       │   ├── commentsRoutes.js
│       │   ├── ticketsRoutes.js
│       │   ├── fileRoutes.js
│       │   ├── sharesRoutes.js
│       │   ├── reportsRoutes.js
│       │   ├── searchRoutes.js
│       │   └── emailRoutes.js
│       ├── setup/
│       │   └── routes/           # setup-domain routes: users, groups, roles, MFA, preferences
│       │       ├── userRoutes.js
│       │       ├── passwordRoutes.js
│       │       ├── mfaRoutes.js
│       │       ├── groupsRoutes.js
│       │       ├── preferencesRoutes.js
│       │       └── pageAccessRoutes.js
│       ├── services/
│       │   ├── cache.js
│       │   ├── cryptoService.js  # AES-256-GCM encryption (secrets + file contents)
│       │   ├── emailService.js
│       │   ├── fileService.js
│       │   ├── jwtService.js
│       │   └── logger.js
│       ├── templates/
│       │   └── emailTemplates.js
│       ├── utils/
│       │   └── validator.js
│       └── index.js              # Application entry point
├── uploads/                  # Private, authenticated, encrypted-at-rest file storage
├── public-uploads/           # Public, unauthenticated branding assets (favicon, logos)
├── .env.example
├── package.json
└── README.md
```

## Key Components

- **`config/app.js`** — central configuration loaded from `.env`, with validation (throws at startup if required secrets are missing)
- **`config/database.js`** — MariaDB connection pool
- **`middleware/auth.js`** — JWT authentication; attaches `req.user = { id, username, roles }` (the single source of truth for roles on a request); `checkRole()` for role-based access control
- **`services/cryptoService.js`** — AES-256-GCM encryption, used for MFA secrets and for encrypting uploaded files at rest
- **`services/fileService.js`** — multer upload handling (in-memory, encrypted to disk), public/private uploads directory management

## Database

One MariaDB database, shared by core and every installed module. `install/schema.sql` is the single source of truth for every table — there are no migrations; changing the schema means editing `schema.sql` directly.

Every core table is prefixed `core_` or `setup_`, matching the same domain split as the route files above (`setup_users`, `setup_roles`, `core_tickets`, `core_file_uploads`, etc.). A module prefixes its own tables with its module ID (e.g. `chem_`, `slurm_`) and ships its own one-time setup script. See `MFF-Core_db-schema.md` (in the `MFF-docs` repo — see [Further Documentation](#further-documentation)) for the full table list, columns, and relationships.

## API Endpoints

All endpoints are prefixed by `API_BASE_PATH` (default `/api`). See `MFF-Core_api.md` (in the `MFF-docs` repo — see [Further Documentation](#further-documentation)) for the complete reference. Summary by area:

- **Auth**: register, login (with MFA challenge), refresh, logout, password reset, `/auth/me`
- **MFA**: TOTP setup/enrollment, recovery codes, email OTP, disable
- **Users**: list/get/update/delete, status management
- **Groups**: CRUD, archive/restore
- **Preferences**: per-user preferences, branding assets (favicon/login logo/facility logo/profile picture)
- **Page access**: role/group-based page visibility configuration
- **Announcements**: public list, authenticated management
- **Notifications**: per-user list, mark as read
- **Comments**: per-entity threaded comments
- **Tickets**: support tickets, staff assignment/response
- **Files**: upload, list, download (authenticated + authorized), delete, per-file role tags
- **Shares**: entity sharing between users
- **Reports**: admin summaries and CSV export
- **Search**: cross-entity search
- **Email**: send via local mail command

All protected endpoints require `Authorization: Bearer <accessToken>`.

## Running the Application

1. Install dependencies:
   ```bash
   npm install
   ```

2. Copy `.env.example` to `.env` and configure it — see `.env.example` for every variable and its purpose.

3. Set up the database and first admin user:
   ```bash
   cd install
   node setup-database.js
   node create-admin-user.js
   ```
   `create-admin-user.js` prompts for a username/password and role — this is the first user available to log in after installation.

4. Start the server:
   ```bash
   npm start
   ```

## Deployment as a Systemd Service

Use `mff-backend-dev.service.example` for development (`NODE_ENV=development`) or `mff-backend-prod.service.example` for production (`NODE_ENV=production`, `Restart=always`) — see the root [README](../README.md#running-in-production) for the full production walkthrough, including Apache setup.

1. Copy and configure the example service file:
   ```bash
   cp ../services/mff-backend-prod.service.example /etc/systemd/system/your-app-backend.service
   sudo nano /etc/systemd/system/your-app-backend.service
   ```
2. Reload and enable:
   ```bash
   sudo systemctl daemon-reload
   sudo systemctl enable your-app-backend.service
   sudo systemctl start your-app-backend.service
   sudo systemctl status your-app-backend.service
   ```

## Further Documentation

The documentation lives in the separate `MFF-docs` repo, not in this one. `docs` at the root of this repo is only a link to `../MFF-docs/docs`, so it resolves once `MFF-docs` is checked out alongside this repo (in the same parent folder). Files there:

- `docs/MFF-Core_api.md` - API Reference
- `docs/MFF-Core_db-schema.md` - Database Schema
- `docs/MFF-Core_user-guide.md` - User Guide
- `docs/MFF-Core_admin-guide.md` - Administrator Guide
- `docs/MFF-Core_troubleshooting.md` - Troubleshooting
- `docs/MFF-Core_release-process.md` - Release Process
- `docs/MFF-Core_backup-recovery.md` - Backup & Recovery
- `docs/MFF-Core_dev-setup.md` - Developer Setup
