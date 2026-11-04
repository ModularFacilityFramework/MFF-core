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

5. **Generate your secrets** — do this before opening `.env`, so you can paste these straight in rather than stopping mid-edit. Run each of these and save the output somewhere temporary:
   ```bash
   openssl rand -base64 48   # JWT_ACCESS_SECRET
   openssl rand -base64 48   # JWT_REFRESH_SECRET (run again — do not reuse the access secret)
   openssl rand -base64 32   # DATA_ENCRYPTION_KEY (must be exactly 32 bytes — always use -base64 32, not 48, for this one)
   ```
   All three are required — the backend refuses to start without them. `DATA_ENCRYPTION_KEY` specifically encrypts MFA secrets and private file contents at rest: **back it up somewhere safe**, since losing it makes every already-encrypted file permanently unrecoverable.

6. **Configure the backend** — there is only one `.env` file in the whole app, in `App_backend/`. The frontend has none; it fetches its runtime config from the backend's `/api/config` at startup.
   ```bash
   cd App_backend
   cp .env.example .env
   nano .env
   ```

   Every variable, in detail, grouped the same way as `App_backend/.env.example` — the same explanations live as comments in that file too, kept in sync deliberately, so whichever one you're looking at is accurate.

   **Database**

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `DB_HOST` | Host of the MariaDB server | | `127.0.0.1` |
   | `DB_USER` | Username for the app's database user | Created by `setup-database.js` — doesn't need to already exist. Letters, digits, underscores only — no hyphens or spaces | pick your own |
   | `DB_PASSWORD` | Password for `DB_USER` | | `openssl rand -base64 24` |
   | `DB_NAME` | Database name | Created by `setup-database.js`. Letters, digits, underscores only — no hyphens or spaces (MariaDB rejects a hyphenated name unless quoted; `setup-database.js` quotes it correctly, but simple names avoid the same risk anywhere else that isn't quoting-safe) | pick your own |
   | `DB_CONNECTION_LIMIT` | Max simultaneous DB connections in the pool | Optional | `5` |

   **Email** — SMTP settings, used for registration confirmations, password resets, ticket notifications, and MFA email OTP codes.

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `SMTP_HOST` | SMTP server hostname | | your provider's host |
   | `SMTP_PORT` | SMTP server port | `587` (STARTTLS, most common) · `465` (implicit TLS) · `25` (unencrypted, rarely usable) | `587` |
   | `SMTP_SECURE` | Connect using implicit TLS from the start | `true`/`false` — typically pairs with port `465` | `false` |
   | `SMTP_AUTH` | Authenticate using `SMTP_USER`/`SMTP_PASS` | `true`/`false` — `false` only for unauthenticated internal relays | `true` |
   | `SMTP_USER` | SMTP auth username | | your provider's credentials |
   | `SMTP_PASS` | SMTP auth password | | your provider's credentials |
   | `SMTP_REJECT_UNAUTHORIZED` | Reject SMTP servers with invalid/self-signed TLS certs | `false` only for internal/test relays with self-signed certs — never for a real provider | `false` in dev, `true` (or unset) in production |
   | `FROM_EMAIL` | "From" address for outbound SMTP mail | | `noreply@your-domain.com` |
   | `SYSTEM_EMAIL` | Contact address shown in some email templates | Optional, defaults to `system@example.com` | your support address |
   | `MAIL_ADMIN_EMAIL` | Receives admin-facing notifications (e.g. new registration alerts) when no other recipients are configured | | an admin's address |

   **Frontend** — branding and config handed to the frontend at runtime via `/api/config`. There is no frontend `.env`; this is the only way it gets configured.

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `APP_NAME` | Application name shown in the UI | | your app's name |
   | `APP_BANNER_TITLE` | Banner/header title | | your app's title |
   | `FACILITY_NAME` | Shown in ticket notification emails | Optional, defaults to "Facility Management" | your facility's name |
   | `REACT_APP_UPLOADS_BASE_PATH` | Frontend default for building upload URLs | Optional, defaults to `${API_BASE_PATH}/files` — only override for unusual proxy setups | leave unset |
   | `REACT_APP_FILE_DOWNLOAD_PATH` | Frontend default for building download URLs | Optional, defaults to `${API_BASE_PATH}/files` — only override for unusual proxy setups | leave unset |

   **Backend** — server operation, storage, and security.

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `NODE_ENV` | Deployment mode | `development` \| `production` — affects log format (pretty vs JSON) and whether API error responses include internal error details | `development` in dev, `production` in prod |
   | `BACKEND_PORT` | Port the backend listens on | Not exposed directly — Apache/nginx proxies to it. Pick any free local port | `5000` (matches `App_frontend/package.json`'s dev-server proxy) |
   | `API_BASE_PATH` | URL path prefix for all API routes | Must match what Apache/nginx proxies to, and what the frontend is built/served with | `/api` |
   | `FRONTEND_URL` | Absolute URL of the frontend | Used to build every link in emails (password reset, registration approval, login, tickets); must include the subpath if deployed under one | `http://localhost:3000` in dev, your real `https://` domain in prod |
   | `CORS_ORIGINS` | Comma-separated list of allowed frontend origins for CORS | Empty/unset allows all origins — fine in dev, a real security gap in production | empty in dev, your real frontend origin(s) in prod |
   | `LOG_LEVEL` | Log verbosity | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal`. Optional | `debug` in dev, `info` in prod if unset |
   | `ENABLE_METRICS` | Expose a Prometheus-format `/metrics` endpoint | `true`/`false`. Optional | `false` |
   | `UPLOAD_DIR_NAME` | Directory (under `App_backend/`) for private, authenticated, encrypted-at-rest uploads | Optional, defaults to `uploads` | `uploads` |
   | `PUBLIC_UPLOAD_DIR_NAME` | Directory (under `App_backend/`) for public branding assets (favicon, login logo, faculty logo), served at `/public-files` | Optional, defaults to `public-uploads` | `public-uploads` |
   | `DATA_ENCRYPTION_KEY` | AES-256-GCM key encrypting MFA secrets and private file contents at rest | Must be exactly 32 bytes, base64 or hex encoded. No fallback — the app refuses to start without a valid key. **Back this up** — losing it makes every already-encrypted file permanently unrecoverable | `openssl rand -base64 32` |
   | `JWT_ACCESS_SECRET` | Access token signing secret | Required — the app refuses to start without it, in every environment | `openssl rand -base64 48` |
   | `JWT_REFRESH_SECRET` | Refresh token signing secret | Required — same as above | `openssl rand -base64 48` |
   | `JWT_ACCESS_EXPIRES_IN` | How long an access token stays valid before needing a refresh | Optional | `15m` |
   | `JWT_REFRESH_EXPIRES_IN` | How long a refresh token stays valid before requiring a full re-login | Optional | `7d` |
   | `SUPERUSER_ROLE` | Role name that bypasses every `checkRole()` permission check (break-glass superuser) | Leave empty/unset to disable the bypass entirely | `developer` in dev, empty in production |

7. **Set up the database:**
   ```bash
   cd App_backend/install
   node setup-database.js
   ```
   Reads DB credentials from `../.env`, creates the database/user (requires sudo), and imports `schema.sql`.

8. **Create the first admin user:**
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

If `systemctl status` shows `217/USER`, `User=` is still the placeholder (or wrong) — set it to your real username. If it shows `203/EXEC ... No such file or directory`, `ExecStart=/usr/bin/npm` doesn't exist because you installed Node via `nvm` rather than system-wide — systemd doesn't source your shell profile, so `nvm`'s `PATH` never applies here. Find your real path (`nvm use && which npm`) and put that exact path in `ExecStart=` instead — see the comment in the `.service.example` file itself.

### Step 3 — Build the frontend

The frontend has no server component in production — `npm run build` compiles it into static HTML/CSS/JS that Apache serves directly. Deployment path (`/` for the domain root, or `/your-subpath` if deploying under one, e.g. `https://yourdomain.com/mff-core`) is set once via `PUBLIC_URL_PATH` in `App_backend/.env` (see `.env.example`) — CRA bakes it into the compiled output at build time, so it can't be changed afterward without rebuilding, but you never have to type it by hand:

```bash
npm run build
```

Run from the repo root — it reads `PUBLIC_URL_PATH` from `App_backend/.env` automatically and builds the frontend correctly for wherever this checkout is actually configured to deploy. Re-run this (and nothing else on the frontend side) every time you deploy an update — there's no frontend service to restart.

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
    # React Router: unmatched paths fall back to index.html. FallbackResource
    # resolves from the server root, not from the Alias above - it must repeat
    # the same prefix as Alias, or reloading any in-app route (e.g. /dashboard)
    # serves Apache's own root index.html instead of the app's.
    FallbackResource /index.html

    # index.html must never be cached by the browser - it's the one file that
    # points at the current build's hashed JS/CSS filenames. If it's cached,
    # a reload after `npm run build` + restart keeps serving the OLD app
    # (old JS, old API calls, old behavior) until the cache expires or is
    # force-cleared - this is almost always the cause of "I rebuilt, reloaded,
    # and nothing changed" or a feature behaving as if a fix was never applied.
    # The hashed bundle files themselves are safe to cache hard: their
    # filename changes on every build, so a new build is never served under
    # an old, cached filename. Requires mod_headers (`sudo a2enmod headers`).
    <FilesMatch "^index\.html$">
        Header set Cache-Control "no-cache, no-store, must-revalidate"
    </FilesMatch>
    <FilesMatch "\.(js|css|woff2?|png|jpg|jpeg|svg|ico)$">
        Header set Cache-Control "public, max-age=31536000, immutable"
    </FilesMatch>
</Directory>
```

Replace `/api` with your real `API_BASE_PATH` if you changed it from the default, and `BACKEND_PORT` with the value from `.env`. If deploying under a subpath (e.g. `/mff-core`), change **both** `Alias /` → `Alias /mff-core` **and** `FallbackResource /index.html` → `FallbackResource /mff-core/index.html` — they have to match each other, and match what you built with in Step 3.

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
cd App_frontend && npm install && cd ..           # only if frontend dependencies changed
npm run build                                      # only if frontend changed - run from repo root
npm run restart-backend                              # only if backend changed - finds this checkout's own service, whatever it is named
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

Same troubleshooting as the production backend service applies here — `217/USER` means fix `User=`, `203/EXEC ... No such file or directory` means `/usr/bin/npm` doesn't exist because Node was installed via `nvm` (see the comment in the `.service.example` files for how to find your real path).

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

**Production: routes other than `/` 404 on refresh, or reload lands on Apache's default page instead of the app:** either the `FallbackResource` directive is missing from the `<Directory>` block, or it doesn't match your `Alias` prefix. Deployed under a subpath? `FallbackResource` must repeat it (`/mff-core/index.html`, not `/index.html`) — it resolves from the server root, not from the aliased directory, so a mismatch here silently falls through to whatever's actually at the server root (often Apache's own default welcome page).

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
- [API Documentation](docs/MFF-Core_api.md) - Complete API reference
- [Database Schema](docs/MFF-Core_db-schema.md) - Database tables, naming convention, and relationships
- [Configuration Reference](docs/MFF-Core_configuration.md) - Every environment variable, in detail
- [Developer Setup](docs/MFF-Core_dev-setup.md) - Local dev environment, linting, tests
- [Administrator Guide](docs/MFF-Core_admin-guide.md) - Managing users, roles, and day-to-day operation
- [User Guide](docs/MFF-Core_user-guide.md) - End-user walkthrough
- [Backup & Recovery](docs/MFF-Core_backup-recovery.md) - Database and file backup scripts
- [Troubleshooting](docs/MFF-Core_troubleshooting.md) - Common issues and fixes
- [Release Process](docs/MFF-Core_release-process.md) - Versioning and release steps

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and release notes.

## License

[Add your license information here]
