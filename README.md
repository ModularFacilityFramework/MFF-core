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
├── docs -> ../MFF-Module-Help-Documentation/docs    # Link only — documentation lives in the Help & documentation module's repo
└── README.md                   # This file
```

## Quick Start

### Install with the installer (recommended for a production server)

`scripts/install.sh` takes a fresh **Debian 12 or 13** machine to a running production deployment. It asks plain-English questions (each one says what your answer changes, and offers a sensible default), then does everything below in order. It is safe to run again.

What it sets up:

1. System tools (`git`, `curl`, `openssl`), then **nvm and Node 20** — every `npm` command it runs goes through `nvm exec 20`.
2. **MariaDB** and **Apache** (with the `proxy`, `proxy_http`, `headers`, `ssl` and `rewrite` modules).
3. `App_backend/.env`, with freshly generated JWT secrets and data-encryption key. It prints a warning to back that file up (and repeats it in the final summary) but never waits for you to confirm anything beyond the settings summary. An existing `.env` is copied to `.env.bak-<date>` first, its values are offered as defaults, its secrets are kept, and lines it does not manage (for example module settings and credentials) are preserved.
4. `npm ci` for backend and frontend, then the core database (`setup-database.js`). Modules are not part of the installer: set them up afterwards (see *After install: modules* below).
5. The **first administrator** account, then the frontend build (`npm run build`).
6. A **systemd service** for the backend (running the Node 20 it found, as your user, `Restart=always`) and the **Apache rules** for your chosen address and sub-folder, followed by `apache2ctl configtest` and a reload.
7. Final checks: backend health page, `/config`, and the website through Apache (including `manifest.json`, which is what breaks when a sub-folder build is wrong).

```bash
sudo apt install -y git                 # only if git is not installed yet
git clone git@github.com:ModularFacilityFramework/MFF-core.git
cd MFF-core
bash scripts/install.sh --dry-run       # optional: shows every step and every file it would write, changes nothing
bash scripts/install.sh
```

Run it as your normal user, not root; it asks for your `sudo` password once. Questions are grouped as: where people open the app, name and look, kind of installation, database, email, security, web server and service, and optional advanced settings. Values are checked as you type (allowed characters, port range, address format, a 32-byte key) and a wrong answer is explained and asked again.

**The kind of installation cannot be changed later.** *Normal* (self-registration with approval, mandatory two-factor sign-in) or *temporary test* (generated accounts, no self-registration) is recorded in the database; switching means deleting the database and installing again.

**Worked example — the app in a sub-folder.** You want `https://lab.example.org/MFF-cloud`, and other things already live at the root of `lab.example.org`:

| Question | Answer |
|---|---|
| web address people type | `https://lab.example.org` |
| root or sub-folder | `/MFF-cloud` |
| path forwarded to the backend | `/MFF-cloud-api` (must differ for every MFF deployment on the server) |
| other addresses | the server's IP, e.g. `http://192.0.2.10`, if people also use it |
| web server | *Add the rules to every Apache site* — they then apply to your existing HTTPS site too |

The installer then writes this (shown with the paths it uses; `ProxyPass` is matched before `Alias`, so the API path never reaches the file rules):

```apache
ProxyPass /MFF-cloud-api http://127.0.0.1:5000/MFF-cloud-api upgrade=websocket
ProxyPassReverse /MFF-cloud-api http://127.0.0.1:5000/MFF-cloud-api
Alias /MFF-cloud /home/you/MFF-core/App_frontend/build
<Directory /home/you/MFF-core/App_frontend/build>
    Options -Indexes +FollowSymLinks
    AllowOverride None
    Require all granted
    FallbackResource /MFF-cloud/index.html     # same prefix as the Alias, not /index.html
    <Files "index.html">
        <IfModule mod_headers.c>
            Header set Cache-Control "no-cache"
        </IfModule>
    </Files>
</Directory>
```

Sign-in uses the origin exactly as typed, so `CORS_ORIGINS` contains `https://lab.example.org` (and any extra address you listed) and the links in emails start with `https://lab.example.org/MFF-cloud`.

**Add-on modules** are deliberately not part of the installer. Install the core first, check that you can sign in, then follow *After install: modules* below. If your `.env` already holds module settings (`DB_PROVISION_*`, `GITHUB_TOKEN`, `WORKSPACE_BASE_DIR`, `MODULE_<ID>_*`) the installer leaves those lines untouched and never writes them on a fresh install.

**The backend port** is chosen so it cannot clash. Before asking, the installer collects the ports already taken from two generic sources: ports listening right now (`ss -ltn`) and ports Apache forwards to on localhost (`ProxyPass` lines in `sites-enabled` and `conf-enabled`). It never reads another installation's files. It suggests 5000, or the next free port up if that is taken, says which ports are taken and by what, and warns and asks again if you type one that is taken. On a re-run its own current port counts as free.

**Your answers are remembered.** Every answer except passwords and keys is saved to `App_backend/.install-answers` (private, git-ignored) as you give it - in a `--dry-run` too, and even if you stop half-way or answer "no" at the end. The next run offers them as the defaults, so after a dry run the real run is mostly pressing Enter; passwords are asked again. A saved answer that is no longer valid (for example a port that has since been taken) is replaced by the suggestion. Once `App_backend/.env` is newer than the saved file, the settings file wins. Delete the file to start from the suggestions again. It is in the same format as an `--answers` file.

**Known answers are asked once, not twice.** When earlier answers exist (the saved answers above, or a finished `App_backend/.env`), the installer shows them as a summary and asks one question, `Use these settings? [Y/n]`. Yes goes straight on and asks only for what is not known yet (for example an email password); there is no second confirmation. No goes through every question with the known values as the defaults.

**Service name, Apache file, web folder and API path** are also built from the folder name, so two installs on one machine do not collide. The systemd service is suggested as `<folder>-backend` (folder `MFF-core-EAST` gives `MFF-core-EAST-backend`, same spelling; unit names are case-sensitive), and the Apache file is always `<service>-web.conf`. The installer looks at the systemd unit files and Apache configuration already on the machine: if that service or Apache file exists and does not belong to this checkout it warns and suggests the next free name (`-2`, `-3`, ...), and a typed name that is taken is refused. The website is suggested at the root of the address only when nothing else holds `/` and no other copy of this app is already served by Apache; otherwise it goes in a sub-folder named after the folder (`/MFF-core-EAST`). The API path is suggested as `/api` (or `<web folder>-api`, e.g. `/MFF-core-EAST-api`) and moves to a free one if Apache already uses it; a typed path that is taken is refused. Nothing from another installation's `.env` is read, and this installation's own current names count as free on a re-run.

**Database names** are suggested from the name of the folder the checkout lives in, lower-cased (a folder `MFF-core-EAST` gives database `mff_core_east` and user `mff_core_east_user`), so several MFF-core installs on one MariaDB server can be told apart. If MariaDB is already running, the installer looks at the databases and users that exist; a name that belongs to something else is not suggested (the next free one, such as `mff_core_east_2`, is) and a typed name that is taken is refused. The names this installation already uses count as free on a re-run.

**Email settings** are suggested from the mail service this server actually has, and the question says what was found. The installer looks for Postfix, Exim, Sendmail, OpenSMTPD, nullmailer, msmtp and ssmtp (installed? running?) and for anything listening locally on ports 25, 465 or 587. If something listens on port 25 it suggests `localhost:25` without a user name or password (and without checking its certificate, since a local mail server normally has a self-signed one and mail never leaves the machine); on 587 or 465 it suggests `localhost` with a login. If a service is installed but not listening, it suggests the relay it is configured to use (Postfix `relayhost`, Exim smarthost, msmtp, ssmtp, nullmailer), reading only host, port, user name and connection type - never a password. If nothing is installed the question says so plainly: type your SMTP server, or answer no to email for now and run the installer again later. **The installer never installs a mail service.** It never reads another installation's `.env`, and this installation's own existing settings always win.

**Running it again** is safe and is how you change a setting: it offers your current values, keeps your secrets, skips a database that already exists (never re-imports it), only rewrites the service or Apache files if their content changed (backing up the old ones as `*.bak-<date>`), and asks before creating another administrator. To update the code later, use *Deploying an update* below.

**Options** (`bash scripts/install.sh --help`):

| Option | Effect |
|---|---|
| `--dry-run` | Show every step and the files it would write (secrets hidden); change nothing |
| `--answers FILE` / `--yes` | No questions: use an answers file (template: `scripts/installer/answers.example`), the existing settings, or the defaults |
| `--stage-dir DIR` | Write the systemd and Apache files under `DIR` instead of `/etc` and start nothing — for trying the installer out |
| `--skip-packages`, `--skip-database`, `--skip-admin`, `--skip-npm`, `--skip-build`, `--no-start` | Leave that part out (for example when you installed MariaDB or Node yourself) |

Not done by the installer: TLS certificates (for a new site: `sudo apt install certbot python3-certbot-apache && sudo certbot --apache`), nginx (use the manual steps below), firewall rules, and backups (see `docs/MFF-Core_backup-recovery.md`). It writes only the ProxyPass/Alias rules — if Apache already proxies the same path from another configuration it warns you, because two rules for one path conflict.

### Manual installation (fallback)

Use these steps if you cannot use the installer (another distribution, nginx, or a setup you want to control completely). Everything the installer does is these same steps.

### Prerequisites

Common to both development and production:
- Node.js 20.x (see `.nvmrc`; run `nvm use` if you use nvm)
- MariaDB (10.4.3 or newer) with the `mysql` command-line client, and `sudo` rights to run `sudo mysql` (the database setup scripts use it)
- git, openssl, npm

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

4. **Install dependencies** (`npm ci` installs exactly what the lockfiles say; every npm command must run under Node 20 — `nvm exec 20 <command>` does that whatever the shell has selected):
   ```bash
   nvm exec 20 npm --prefix App_backend ci
   nvm exec 20 npm --prefix App_frontend ci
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
   | `SMTP_REJECT_UNAUTHORIZED` | Reject SMTP servers with invalid/self-signed TLS certs | `false` only for internal/test relays with self-signed certs — never for a real provider. Unset counts as `true` | `true` |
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
| `PUBLIC_URL_PATH` | Where the frontend is served: `/` for the domain root, or a sub-folder such as `/MFF-cloud` | Read when the frontend is **built** (`npm run build` at the repo root passes it on), not at runtime. Must match the Apache/nginx `Alias`. Wrong or missing = scripts and `manifest.json` 404, or the router shows the wrong page. Changing it means rebuilding | `/` |

   **Module support** — not needed to run the core; only for installing modules from Preferences → Modules (see *After install: modules* below).

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `DB_PROVISION_USER` | MariaDB account used to create one database per installed module | Created by `setup-provisioner.js`; can only touch `mff_module_%` databases. Unset = Install/Update on the Modules page returns a clear error. Use a name no other MFF-core on this MariaDB server uses | `mff_provisioner` (or `mff_provisioner_<deployment>`) |
   | `DB_PROVISION_PASSWORD` | Password for that account | Must not contain `'`, `\\` or a line break | `openssl rand -base64 24` |
   | `GITHUB_TOKEN` | Fine-grained GitHub token, read-only (Contents, Metadata) on the module organisation's repositories | Unset = the "Available to install" list shows an error | your token |
   | `MODULE_<ID>_*` | A module's own settings, namespaced by its upper-cased id (for example `MODULE_SLURM_...`) | Core also appends each module's database credentials here as `MODULE_<ID>_DB_*` on Install. A module never has an `.env` of its own. Needs a backend restart to take effect | per module |

   **Backend** — server operation, storage, and security.

   | Variable | What it is | Options / notes | Suggested default |
   |---|---|---|---|
   | `NODE_ENV` | Deployment mode | `development` \| `production` — affects log format (pretty vs JSON) and whether API error responses include internal error details | `development` in dev, `production` in prod |
   | `BACKEND_PORT` | Port the backend listens on | Not exposed directly — Apache/nginx proxies to it. Pick any free local port; the installer picks one for you | `5000` (matches `App_frontend/package.json`'s dev-server proxy) |
   | `API_BASE_PATH` | URL path prefix for all API routes | Must match what Apache/nginx proxies to, and what the frontend is built/served with | `/api` |
   | `FRONTEND_URL` | Absolute URL of the frontend | Used to build every link in emails (password reset, registration approval, login, tickets); must include the subpath if deployed under one | `http://localhost:3000` in dev, your real `https://` domain in prod |
   | `CORS_ORIGINS` | Comma-separated list of allowed frontend origins for CORS | Empty/unset allows all origins — fine in dev, a real security gap in production | empty in dev, your real frontend origin(s) in prod |
   | `LOG_LEVEL` | Log verbosity | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal`. Optional | `debug` in dev, `info` in prod if unset |
   | `ENABLE_METRICS` | Expose a Prometheus-format `/metrics` endpoint | `true`/`false`. Optional | `false` |
   | `UPLOAD_DIR_NAME` | Directory (under `App_backend/`) for private, authenticated, encrypted-at-rest uploads | Optional, defaults to `uploads` | `uploads` |
   | `PUBLIC_UPLOAD_DIR_NAME` | Directory (under `App_backend/`) for public branding assets (favicon, login logo, faculty logo), served at `<API_BASE_PATH>/public-files` | Optional, defaults to `public-uploads` | `public-uploads` |
   | `DATA_ENCRYPTION_KEY` | AES-256-GCM key encrypting MFA secrets and private file contents at rest | Must be exactly 32 bytes, base64 or hex encoded. No fallback — the app refuses to start without a valid key. **Back this up** — losing it makes every already-encrypted file permanently unrecoverable | `openssl rand -base64 32` |
   | `JWT_ACCESS_SECRET` | Access token signing secret | Required — the app refuses to start without it, in every environment | `openssl rand -base64 48` |
   | `JWT_REFRESH_SECRET` | Refresh token signing secret | Required — same as above | `openssl rand -base64 48` |
   | `JWT_ACCESS_EXPIRES_IN` | How long an access token stays valid before needing a refresh | Optional | `15m` |
   | `JWT_REFRESH_EXPIRES_IN` | How long a refresh token stays valid before requiring a full re-login | Optional | `7d` |
   | `SUPERUSER_ROLE` | Role name that bypasses every `checkRole()` permission check (break-glass superuser) | Leave empty/unset to disable the bypass entirely | `developer` in dev, empty in production |
| `WORKSPACE_BASE_DIR` | Absolute path of a shared folder where core creates one sub-folder per user for modules' job files (cluster modules such as SLURM/ABCFold) | Optional. Unset = the feature is off. Must be readable and writable by this machine **and** the compute nodes | leave unset unless you run cluster modules |
| `DEPLOYMENT_MODE` | `standard` (self-registration with approval, mandatory MFA) or `predetermined` (generated test accounts, no self-registration) | Recorded in the database by `setup-database.js` and **permanent**: a different value later, without a fresh database, makes the backend refuse to start | `standard` |
| `SYSTEMD_SERVICE_NAME` | Name of this deployment's systemd unit | Only used for the manual-restart hint shown after a module Install/Update when the backend cannot restart itself | `mff-core-backend.service` |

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

Modules are set up after the core works — see *After install: modules* below.

Everything above is identical for development and production. What differs is how the two processes are actually run — covered below.

## After install: modules

Do this only once the core is installed and you can sign in. It is the same whether you used the installer or the manual steps. Skip it if you do not need modules.

1. **Add the module settings to `App_backend/.env`** (the file is private; the installer keeps these lines on a re-run):
   ```
   DB_PROVISION_USER=mff_provisioner
   DB_PROVISION_PASSWORD=<a strong password: openssl rand -base64 24>
   GITHUB_TOKEN=<fine-grained GitHub token, read-only Contents + Metadata on the module repositories>
   WORKSPACE_BASE_DIR=/data/mff-workspaces
   ```
   `DB_PROVISION_USER` is the MariaDB account that creates one database per module; it can only touch databases named `mff_module_*`, and two deployments on one MariaDB server need different names. The password must not contain `'`, a backslash or a line break. `GITHUB_TOKEN` is optional (without it the "Available to install" list shows an error). `WORKSPACE_BASE_DIR` is only for cluster modules such as SLURM or ABCFold: a folder that this machine and the compute nodes can both read and write; leave it out otherwise.
2. **Create the provisioning account once** (it asks for `sudo` and ends with a self-test that creates and drops a scratch module database):
   ```bash
   cd App_backend/install
   nvm exec 20 node setup-provisioner.js
   ```
3. **Restart the backend** so it reads the new settings: `npm run restart-backend` from the repo root.
4. **Install a module** as an administrator: Preferences → Modules → Install. Core clones it, creates its database, rebuilds the website and restarts the backend. The restart happens by itself only when the backend runs as a systemd service with `Restart=always` (the installer sets that up); otherwise the page shows the command to run.

## Running in Production

Production has two real differences from development: the frontend is **built once** into static files instead of running a dev server, and Apache sits in front of everything to terminate HTTPS and reverse-proxy to the backend. There is no frontend systemd service in production — Apache serves the built files directly, which is both simpler and how CRA apps are meant to be deployed.

### Step 1 — Install Apache and enable required modules

```bash
sudo apt update
sudo apt install -y apache2
sudo a2enmod proxy proxy_http proxy_wstunnel headers ssl rewrite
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

If `systemctl status` shows `217/USER`, `User=` is still the placeholder (or wrong) — set it to your real username. If it shows `203/EXEC ... No such file or directory`, `ExecStart=/usr/bin/npm` doesn't exist because you installed Node via `nvm` rather than system-wide — systemd doesn't source your shell profile, so `nvm`'s `PATH` never applies here. Find your real path (`nvm use && which npm`) and put that exact path in `ExecStart=` instead — see the comment in the `.service.example` file itself. (The installer avoids this by running `<node 20 path>/node src/core/index.js` directly and putting that Node on the service's `PATH`, so the module installer's `npm` calls also find it.)

### Step 3 — Build the frontend

The frontend has no server component in production — `npm run build` compiles it into static HTML/CSS/JS that Apache serves directly. Deployment path (`/` for the domain root, or `/your-subpath` if deploying under one, e.g. `https://yourdomain.com/mff-core`) is set once via `PUBLIC_URL_PATH` in `App_backend/.env` (see `.env.example`) — CRA bakes it into the compiled output at build time, so it can't be changed afterward without rebuilding, but you never have to type it by hand:

```bash
npm run build
```

Run from the repo root — it reads `PUBLIC_URL_PATH` from `App_backend/.env` automatically and builds the frontend correctly for wherever this checkout is actually configured to deploy. Re-run this (and nothing else on the frontend side) every time you deploy an update — there's no frontend service to restart.

### Step 4 — Configure the Apache virtual host

Edit your HTTPS vhost (typically `/etc/apache2/sites-available/yourdomain-ssl.conf`) and add, inside `<VirtualHost *:443>`:

```apache
# Backend API — public branding assets (favicon, login logo, faculty logo) are served
# by the backend at <API_BASE_PATH>/public-files, so this one rule covers both; no
# separate ProxyPass is needed for them. (On a server hosting more than one MFF-core
# deployment, each must have its own distinct API_BASE_PATH for exactly this reason —
# a bare, unprefixed /public-files could only ever be routed to one of them.)
ProxyPass /api http://localhost:BACKEND_PORT/api upgrade=websocket   # lets a module use a WebSocket; needs mod_proxy_wstunnel
ProxyPassReverse /api http://localhost:BACKEND_PORT/api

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
    <Files "index.html">
        <IfModule mod_headers.c>
            Header set Cache-Control "no-cache"
        </IfModule>
    </Files>
</Directory>
```

Replace `/api` with your real `API_BASE_PATH` if you changed it from the default, and `BACKEND_PORT` with the value from `.env`. If deploying under a subpath (e.g. `/mff-core`), change **both** `Alias /` → `Alias /mff-core` **and** `FallbackResource /index.html` → `FallbackResource /mff-core/index.html` — they have to match each other, and match what you built with in Step 3.

**Sub-folder example** (`https://lab.example.org/MFF-cloud`, `API_BASE_PATH=/MFF-cloud-api`, `PUBLIC_URL_PATH=/MFF-cloud`, `BACKEND_PORT=5000`):

```apache
ProxyPass /MFF-cloud-api http://localhost:5000/MFF-cloud-api upgrade=websocket
ProxyPassReverse /MFF-cloud-api http://localhost:5000/MFF-cloud-api
Alias /MFF-cloud /path/to/mff-core/App_frontend/build
<Directory /path/to/mff-core/App_frontend/build>
    Options -Indexes +FollowSymLinks
    AllowOverride None
    Require all granted
    FallbackResource /MFF-cloud/index.html
    <Files "index.html">
        <IfModule mod_headers.c>
            Header set Cache-Control "no-cache"
        </IfModule>
    </Files>
</Directory>
```

In `.env`: `PUBLIC_URL_PATH=/MFF-cloud`, `FRONTEND_URL=https://lab.example.org/MFF-cloud`, `CORS_ORIGINS=https://lab.example.org` (the exact origin: scheme and host, no path; add every other address people use, comma-separated). `Alias` and `FallbackResource` both carry `/MFF-cloud`; a root deployment uses `Alias /` with a trailing slash on both paths. If Apache's user (`www-data`) cannot read the `build/` folder (a 403), a parent folder such as your home directory lacks `o+x`.

```bash
sudo apache2ctl configtest
sudo systemctl reload apache2
```

**`index.html` is sent with `Cache-Control: no-cache`** (the `<Files "index.html">` lines above; `mod_headers`, which `a2enmod headers` enables), so that a visit or reload after an update always gets the new build. A deployment set up before these lines existed adds them inside its `<Directory .../App_frontend/build>` block, then runs `sudo apache2ctl configtest && sudo systemctl reload apache2`. With nginx, give `index.html` the same header (`add_header Cache-Control "no-cache";` in the location that serves it).

**Open pages reload themselves after an update.** After a core update, a module Install/Update/Remove or Update all, every open page notices the new version within about a minute (at once when it is looked at again) and reloads. It first waits for anything still being sent, for typing to stop, and for forms that cannot be kept, showing a notice with "Reload now". Pages opened before core v0.1.266 do not have this yet: reload them once by hand after that update.

### Optional: a second address for proxied applications (apps origin)

Some modules show another program's own web interface through a proxy. Such pages, and anything its jobs write, must not run on MFF's address, where the browser keeps the sign-in. Core serves them on a **second address** with its own backend port. Skip this and nothing else changes; the module features that need it stay off.

1. In `App_backend/.env` set both lines (the example values suit `https://lab.example.org`):
   - `APPS_ORIGIN=https://lab.example.org:8443`: the public address. Use the same host name with another port (or a sibling host name); a different domain does not work. It must be HTTPS if MFF is HTTPS, and each MFF deployment on a host needs its own.
   - `APPS_BACKEND_PORT=5001`: a free port, different from `BACKEND_PORT`. Check that it is free first (`ss -ltn`): if it is taken, the backend does not start. The backend listens on it on `127.0.0.1` only.

   `FRONTEND_URL` / `CORS_ORIGINS` must name every address people open MFF at: only those pages may show the second address in a frame.
2. Add a virtual host for the new port. It forwards the API path **to the second port** and serves nothing else. Do not set `Content-Security-Policy` or `X-Frame-Options` here (nor in a server-wide `Header set`): core sends its own.

```apache
Listen 8443
<VirtualHost *:8443>
    ServerName lab.example.org
    SSLEngine on
    SSLCertificateFile    /etc/letsencrypt/live/lab.example.org/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/lab.example.org/privkey.pem
    RequestHeader set X-Forwarded-Proto "https"
    # nothing but the API path is served on this port (put your API_BASE_PATH in place of "api")
    RedirectMatch 404 "^/(?!api(/|$))"
    # API_BASE_PATH on both sides, APPS_BACKEND_PORT (not BACKEND_PORT). Keep this inside <Location>:
    # a plain ProxyPass here loses to a server-wide ProxyPass for the same path.
    <Location "/api">
        ProxyPass        http://127.0.0.1:5001/api upgrade=websocket
        ProxyPassReverse http://127.0.0.1:5001/api
    </Location>
</VirtualHost>
```

   Enable `ssl`, `headers`, `proxy` and `proxy_http` (`sudo a2enmod ...`).

3. In **MFF's own** virtual host, add this line inside the `<Directory .../App_frontend/build>` block, so that no other page, a proxied application included, can show MFF inside a frame (`sudo a2enmod headers` first):

```apache
    Header always set Content-Security-Policy "frame-ancestors 'self'"
```

4. Open the new port in the firewall, then restart the backend and reload Apache. The backend log says `Apps origin listening`.

```bash
curl -sI https://lab.example.org:8443/api/health   # 404, with Content-Security-Policy: frame-ancestors ...; no X-Frame-Options
```

A `200` there means the second address reaches `BACKEND_PORT` instead of `APPS_BACKEND_PORT` (a wrong port, or a server-wide `ProxyPass` winning over this virtual host): fix that before using it. The installer (`scripts/install.sh`) does not write these rules; it keeps the two `.env` lines when run again.

**The second address does not keep modules apart.** Every module's flagged paths share this one origin. While a user is signed in to one application there, a script on another page of the same address (another module's, or a report a job wrote) can call that application's paths with the user's cookie, open its WebSockets, read its pages in a frame and read its browser storage. `HttpOnly` and a cookie `Path` do not prevent this. Put a module with a flagged path on this address only if you trust every other page served there with that module's session. A module should send pages it does not trust with `Content-Security-Policy: sandbox` without `allow-same-origin`. The header does not cover HTML that a page puts into itself or into a frame it builds (an `iframe` `srcdoc` or a `blob:` URL takes the page's origin): such a frame needs its own `sandbox` attribute without `allow-same-origin`, and untrusted HTML must never be inserted into the page itself.

Other limits: cookies are shared between ports, so a proxied page can read the host name's script-readable cookies and set cookies for the whole host name. Any page on the same site (for example another host under the same university domain) can make a signed-in user's browser send a plain page request to the second address, so a proxied application must not change anything on such a request. Over plain HTTP browsers send no `Sec-Fetch` headers, and this protection is weaker.

**SSL**: this assumes a certificate is already configured for your domain (e.g. via `certbot`/Let's Encrypt). Testing locally without a real domain? Skip SSL for the initial functional test — use a plain `<VirtualHost *:80>` block with the same `ProxyPass`/`Alias` rules, confirm everything works over HTTP first, then add SSL before exposing it beyond localhost.

### Verifying it works

```bash
curl http://localhost:BACKEND_PORT/api/health     # {"status":"ok",...}
curl http://localhost/api/config                  # through Apache — JSON config
```

Then open the site in a browser and log in with the admin user from step 8 of Installation.

### Deploying an update

Every `npm` command that installs or builds must run under Node 20 (see `.nvmrc`). Do not assume the shell already has it: if another Node is ahead of nvm's on `PATH`, `npm ci` stops with `EBADENGINE`, and `npm run build` does not check the Node version at all. `nvm exec 20 <command>` runs one command under Node 20 whatever the shell has selected, so the steps below use it. Run them from the repo root:

```bash
git pull
nvm exec 20 npm --prefix App_backend ci        # only if App_backend/package.json or package-lock.json changed
nvm exec 20 npm --prefix App_frontend ci       # only if App_frontend/package.json or package-lock.json changed
nvm exec 20 npm run build                      # only if frontend changed (code or dependencies)
npm run restart-backend                        # only if backend changed (code or dependencies) - finds this checkout's own service, whatever it is named
sudo systemctl reload apache2                  # only if the vhost config changed
```

- `npm ci` installs exactly what the committed `package-lock.json` says and never rewrites it, so the checkout stays clean for the next `git pull`. It replaces that folder's `node_modules` each time.
- Skipping the install after a pull that changed dependencies leaves the backend failing at startup with `Cannot find module '...'`.
- If `nvm` itself is "command not found" (a shell that does not load your profile, e.g. a script or cron job), load it first: `export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh"`.
- No nvm, Node 20 installed system-wide: drop the `nvm exec 20` prefix, after confirming `node --version` prints v20.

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

**Production: branding images/logos broken:** `/public-files` is served at `<API_BASE_PATH>/public-files`, so it's covered by the same `ProxyPass` as the rest of the API — no separate rule needed. If this server hosts more than one MFF-core deployment behind the same vhost, confirm each one has a genuinely distinct `API_BASE_PATH`; two deployments sharing one would collide here too.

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

All other documentation lives in the separate `MFF-Module-Help-Documentation` repo (the Help & documentation module), not in this one. `docs` in this repo is only a link to `../MFF-Module-Help-Documentation/docs`, so it resolves once `MFF-Module-Help-Documentation` is checked out alongside this repo (in the same parent folder); without that checkout the link points nowhere. MFF-core's own files there:

- `docs/MFF-Core_api.md` - API Documentation: complete API reference
- `docs/MFF-Core_db-schema.md` - Database Schema: database tables, naming convention, and relationships
- `docs/MFF-Core_configuration.md` - Configuration Reference: every environment variable, in detail
- `docs/MFF-Core_dev-setup.md` - Developer Setup: local dev environment, linting, tests
- `docs/MFF-Core_admin-guide.md` - Administrator Guide: managing users, roles, and day-to-day operation
- `docs/MFF-Core_user-guide.md` - User Guide: end-user walkthrough
- `docs/MFF-Core_backup-recovery.md` - Backup & Recovery: database and file backup scripts
- `docs/MFF-Core_troubleshooting.md` - Troubleshooting: common issues and fixes
- `docs/MFF-Core_release-process.md` - Release Process: versioning and release steps

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and release notes.

## License

[Add your license information here]
