# MFF-core

The foundational repository of the Modular Facility Framework (MFF) — an open-source, modular facility management platform.

## Overview

MFF-core is the minimum required to run any MFF deployment: authentication, user/group management, preferences, announcements, notifications, comments, tickets, file upload/download, and the module registry that lets independent feature modules (chemicals inventory, cluster monitoring, imaging, booking systems, etc.) register themselves without any of this code knowing about them. It contains no domain-specific features — those live in separate module repositories.

## Project Structure

```
.
├── App_backend/                # Node.js/Express backend API
├── App_frontend/               # React frontend application
├── services/                   # systemd service files for deployment
├── docs/                       # Additional documentation
└── README.md                   # This file
```

## Quick Start

### Prerequisites

Common to both development and production:
- Node.js 20.x (see `.nvmrc`; run `nvm use` if you use nvm)
- MariaDB/MySQL database
- npm

Production only:
- Apache2 (or nginx) with a domain and, for a real deployment, an SSL certificate — see [Running in Production](#running-in-production) below for the actual install/setup steps

### Installation (both modes)

1. **Install MariaDB** (if not already installed):
   ```bash
   sudo apt update
   sudo apt install -y mariadb-server
   sudo systemctl enable --now mariadb
   sudo mysql_secure_installation   # optional but recommended — sets root password, removes test DB/anonymous users
   ```
   Confirm it's running: `sudo systemctl status mariadb`.

2. **Clone the repository:**
   ```bash
   git clone git@github.com:ModularFacilityFramework/MFF-core.git
   cd MFF-core
   ```

3. **Switch to the required Node version** (this repo needs Node 20 — `npm install` will refuse to run on anything older or newer, per `engines` in each `package.json` and `.npmrc`'s `engine-strict=true`):
   ```bash
   nvm install    # installs the version pinned in .nvmrc if you don't have it yet
   nvm use        # switches this shell to it, reading .nvmrc
   node -v        # confirm: v20.x
   ```
   No `nvm`? Install Node 20.x directly for your OS instead.

4. **Install dependencies:**
   ```bash
   # Backend
   cd App_backend
   npm install

   # Frontend
   cd ../App_frontend
   npm install

   cd ..
   ```

### Configuration (both modes)

5. **Configure the backend** — there is only one `.env` file in the whole app, in `App_backend/`. The frontend has none; it fetches its runtime config from the backend's `/api/config` at startup.
   ```bash
   cd App_backend
   cp .env.example .env
   nano .env
   ```

   Edit the `.env` file with your settings:
   - Database credentials (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`)
   - `BACKEND_PORT`, `API_BASE_PATH`
   - Application name and branding (`APP_NAME`, `APP_BANNER_TITLE`)
   - SMTP settings for email
   - JWT secrets — generate secure random strings, e.g. `openssl rand -base64 48`
   - `DATA_ENCRYPTION_KEY` — generate a 32-byte base64 key: `openssl rand -base64 32`
   - `SUPERUSER_ROLE` — **`developer` in development** (convenient while testing), **empty/unset in production** (a standing bypass of every permission check is a real risk once real data depends on it)
   - In production also set: `CORS_ORIGINS` (your real frontend origin — leaving this empty allows any site to call the API), `FRONTEND_URL` (your real HTTPS URL, used in password-reset emails), `NODE_ENV=production`

   See `App_backend/.env.example` for every available option, and [docs/configuration.md](docs/configuration.md) for the full reference.

6. **Set up the database:**
   ```bash
   cd App_backend/install
   node setup-database.js
   ```
   Reads DB credentials from `../.env`, creates the database/user (requires sudo), and imports `schema.sql`.

7. **Create the first admin user:**
   ```bash
   cd App_backend/install
   node create-admin-user.js
   ```
   Prompts for username/name/email/password and a role (`developer`, `administrator`, `facility_manager`, `facility_staff`, `facility_superuser`, `facility_user`) — this is the account you'll log in with first.

Everything above is identical for development and production. What differs is how the two processes are actually run — covered below.

## Running in Production

Production has two real differences from development: the frontend is **built once** into static files instead of running a dev server, and Apache sits in front of everything to terminate HTTPS and reverse-proxy to the backend. There is no frontend systemd service in production — Apache serves the built files directly, which is both simpler and how CRA apps are meant to be deployed.

### Step 1 — Install Apache and enable required modules

```bash
sudo apt update
sudo apt install -y apache2
sudo a2enmod proxy proxy_http headers ssl rewrite
sudo systemctl enable --now apache2
```

### Step 2 — Set up the backend as a systemd service

```bash
cp services/mff-backend-prod.service.example services/mff-core-backend.service
nano services/mff-core-backend.service   # set User=, WorkingDirectory=
sudo cp services/mff-core-backend.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mff-core-backend.service
sudo systemctl status mff-core-backend.service
```

### Step 3 — Build the frontend

The frontend has no server component in production — `npm run build` compiles it into static HTML/CSS/JS that Apache serves directly.

If you're deploying at the domain root (`https://yourdomain.com/`):
```bash
cd App_frontend
npm run build
```

If you're deploying under a subpath (e.g. `https://yourdomain.com/mff-core`), `PUBLIC_URL` and `REACT_APP_BASENAME` must be set **at build time** — CRA bakes them into the compiled output, they can't be changed afterward without rebuilding:
```bash
cd App_frontend
PUBLIC_URL=/mff-core REACT_APP_BASENAME=/mff-core npm run build
```

Re-run this build (and nothing else on the frontend side) every time you deploy an update — there's no frontend service to restart.

### Step 4 — Configure the Apache virtual host

Edit your HTTPS vhost (typically `/etc/apache2/sites-available/yourdomain-ssl.conf`) and add, inside `<VirtualHost *:443>`:

```apache
# Backend API
ProxyPass /api http://localhost:BACKEND_PORT/api
ProxyPassReverse /api http://localhost:BACKEND_PORT/api

# Public branding assets (favicon, login logo, faculty logo) — served by the
# backend at a fixed path outside API_BASE_PATH, not under /api
ProxyPass /public-files http://localhost:BACKEND_PORT/public-files
ProxyPassReverse /public-files http://localhost:BACKEND_PORT/public-files

# Frontend — static build, served directly by Apache (no proxy, no Node process)
Alias / /path/to/mff-core/App_frontend/build/
<Directory /path/to/mff-core/App_frontend/build>
    Options -Indexes +FollowSymLinks
    AllowOverride None
    Require all granted
    # React Router: unmatched paths fall back to index.html
    FallbackResource /index.html
</Directory>
```

Replace `/api` with your real `API_BASE_PATH` if you changed it from the default, and `BACKEND_PORT` with the value from `.env`. If deploying under a subpath, adjust the `Alias`/`ProxyPass` paths and `<Directory>` to match, and make sure they match what you built with in Step 3.

```bash
sudo apache2ctl configtest
sudo systemctl reload apache2
```

**SSL**: this assumes a certificate is already configured for your domain (e.g. via `certbot`/Let's Encrypt). Testing locally without a real domain? Skip SSL for the initial functional test — use a plain `<VirtualHost *:80>` block with the same `ProxyPass`/`Alias` rules, confirm everything works over HTTP first, then add SSL before exposing it beyond localhost.

### Verifying it works

```bash
curl http://localhost:BACKEND_PORT/api/health     # {"status":"ok",...}
curl http://localhost/api/config                  # through Apache — JSON config
```

Then open the site in a browser and log in with the admin user from step 5 of Installation.

### Deploying an update

```bash
git pull
cd App_backend && npm install && cd ..            # only if dependencies changed
cd App_frontend && npm install && npm run build && cd ..   # only if frontend changed
sudo systemctl restart mff-core-backend.service    # only if backend changed
sudo systemctl reload apache2                      # only if the vhost config changed
```

## Running in Development

No Apache/nginx needed — you talk to the backend and frontend dev servers directly.

### Option A — plain terminals (simplest, for coding on your own machine)

```bash
# Terminal 1
cd App_backend
npm start          # or: npm run dev (nodemon, restarts on file changes)

# Terminal 2
cd App_frontend
npm start           # CRA dev server, hot-reload
```

The frontend dev server needs to reach the backend, which runs on a different port. `App_frontend/package.json` already has `"proxy": "http://localhost:5000"` — CRA forwards any request it doesn't recognize as a static asset to that target. `5000` is the suggested dev `BACKEND_PORT`; if you use a different one, update that `proxy` field to match.

Open `http://localhost:3000` (CRA's default dev port) and log in with the admin user you created above.

### Option B — always-on dev server via systemd

Useful for a shared dev box everyone can hit, instead of a laptop-only `npm start`.

```bash
cp services/mff-backend-dev.service.example services/mff-core-backend-dev.service
cp services/mff-frontend-dev.service.example services/mff-core-frontend-dev.service
# edit User=, WorkingDirectory=, and the frontend's Environment=PORT= in both files
sudo cp services/mff-core-backend-dev.service services/mff-core-frontend-dev.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now mff-core-backend-dev.service mff-core-frontend-dev.service
sudo systemctl status mff-core-backend-dev.service mff-core-frontend-dev.service
```

Logs: `sudo journalctl -u mff-core-backend-dev -n 50 --no-pager` (same pattern for the frontend unit).

## Troubleshooting

**Backend service won't start:**
```bash
sudo systemctl status mff-core-backend.service
sudo journalctl -u mff-core-backend -n 100 --no-pager
```
- Verify `App_backend/.env` exists and has real values (`cat App_backend/.env`) — the app refuses to start without `JWT_ACCESS_SECRET`/`JWT_REFRESH_SECRET`/`DATA_ENCRYPTION_KEY` set correctly.
- Check the port isn't already in use: `sudo ss -tlnp | grep :BACKEND_PORT`.
- Confirm `npm install` has been run in `App_backend/`.

**Frontend dev service won't start (development, Option B):** same checks as above, against `App_frontend/` and its own port.

**Production: site loads but API calls fail (404/CORS):**
- Confirm the backend is actually reachable directly: `curl http://localhost:BACKEND_PORT/api/health`.
- Check `CORS_ORIGINS` in `.env` includes your real frontend origin.
- Check Apache error logs: `sudo tail -f /var/log/apache2/error.log`.
- Confirm proxy modules are enabled: `apache2ctl -M | grep proxy`.

**Production: routes other than `/` 404 on refresh:** the `FallbackResource /index.html` directive is missing or misplaced in the `<Directory>` block — React Router needs unmatched paths to fall back to `index.html`.

**Production: branding images/logos broken:** confirm the `/public-files` `ProxyPass` block is present — it's easy to miss since it's outside `API_BASE_PATH` and wasn't in earlier versions of this doc.

## Architecture

- **Backend**: Node.js/Express REST API with MariaDB
  - JWT-based authentication with refresh token rotation and MFA
  - File upload/download handling, encrypted at rest
  - Email notifications via SMTP
  - Role-based access control
  - Module registry endpoint (`/api/modules`) and centralized config endpoint (`/api/config`)

- **Frontend**: React single-page application
  - React Router for client-side routing
  - Context API for state management
  - Lazy-loaded components for performance
  - Responsive design with custom CSS modules
  - Configuration fetched dynamically from backend (no frontend `.env` needed)

## Documentation

- [Backend README](App_backend/README.md) - Backend API documentation and setup
- [Frontend README](App_frontend/README.md) - Frontend development guide
- [API Documentation](docs/api.md) - Complete API reference
- [Database Schema](docs/db-schema.md) - Database tables, naming convention, and relationships
- [Configuration Reference](docs/configuration.md) - Every environment variable, in detail
- [Developer Setup](docs/dev-setup.md) - Local dev environment, linting, tests
- [Administrator Guide](docs/admin-guide.md) - Managing users, roles, and day-to-day operation
- [User Guide](docs/user-guide.md) - End-user walkthrough
- [Backup & Recovery](docs/backup-recovery.md) - Database and file backup scripts
- [Troubleshooting](docs/troubleshooting.md) - Common issues and fixes
- [Release Process](docs/release-process.md) - Versioning and release steps

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and release notes.

## License

[Add your license information here]
