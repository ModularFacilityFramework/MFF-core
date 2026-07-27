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

- Node.js 20.x (see `.nvmrc`; run `nvm use` if you use nvm)
- MariaDB/MySQL database
- npm
- Apache2 or nginx (for production deployment)
- Linux server with systemd (for service deployment)

### Installation

1. **Clone the repository:**
   ```bash
   git clone <this-repository-url>
   cd <repository-directory>
   ```

2. **Install dependencies:**
   ```bash
   # Backend
   cd App_backend
   npm install

   # Frontend
   cd ../App_frontend
   npm install

   cd ..
   ```

### Configuration

3. **Configure the backend:**
   ```bash
   cd App_backend
   cp .env.example .env
   nano .env
   ```

   Edit the `.env` file with your settings:
   - Database credentials (`DB_USER`, `DB_PASSWORD`, `DB_NAME`)
   - Port numbers (`BACKEND_PORT`, `FRONTEND_PORT`)
   - Application name and paths (`APP_NAME`, `API_BASE_PATH`)
   - SMTP settings for email
   - JWT secrets (generate secure random strings)
   - Encryption key (generate a 32-byte base64 key: `openssl rand -base64 32`)

   See `App_backend/.env.example` for all available configuration options.

4. **Set up the database:**

   Run the automated database setup script (requires sudo for database creation):
   ```bash
   cd App_backend/install
   node setup-database.js
   ```

   This script will:
   - Read database credentials from `../.env`
   - Create the database and user with proper privileges
   - Import the schema

5. **Create the first admin user:**

   Run the interactive user creation script:
   ```bash
   cd App_backend/install
   node create-admin-user.js
   ```

   You will be prompted to enter:
   - Username
   - First Name
   - Last Name
   - Email
   - Password
   - Role selection (administrator, developer, facility_manager, etc.)

### Configuration Details Reference

All application configuration is managed through the backend `.env` file. The frontend automatically fetches its configuration from the backend `/api/config` endpoint at startup — there is no frontend `.env`.

**Backend .env variables:**
- `BACKEND_PORT` - Backend API server port
- `FRONTEND_PORT` - Frontend dev server port
- `APP_NAME` - Application name displayed in UI
- `APP_BANNER_TITLE` - Banner title for the application
- `API_BASE_PATH` - API base path
- `DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` - Database credentials
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` - Email settings
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` - Authentication secrets
- `DATA_ENCRYPTION_KEY` - 32-byte base64 encryption key

Complete documentation: `App_backend/.env.example`

**Frontend systemd service environment variables:**
When running with systemd, the frontend service requires these environment variables (configured in the service file):
- `PUBLIC_URL` - Base URL for static assets
- `REACT_APP_BASENAME` - Router basename
- `REACT_APP_API_BASE_PATH` - API endpoint path
- `REACT_APP_NAME` - Application name
- `REACT_APP_BANNER_TITLE` - UI banner title

See `services/mff-frontend-port.service.example` for the complete service configuration.

## Running the Application

### Development Mode - Running with Systemd Services

For development on a server with systemd (recommended approach):

#### Step 1: Prepare Service Configuration Files

1. Navigate to the services directory and copy the example files:
   ```bash
   cd services
   cp mff-backend-port.service.example your-app-backend-BACKEND_PORT.service
   cp mff-frontend-port.service.example your-app-frontend-FRONTEND_PORT.service
   ```

2. Edit the backend service file:
   ```bash
   nano your-app-backend-BACKEND_PORT.service
   ```

   Update the following values:
   - `User=` - Your username
   - `WorkingDirectory=` - Full path to `App_backend`
   - `Environment=PORT=` - Backend port

3. Edit the frontend service file:
   ```bash
   nano your-app-frontend-FRONTEND_PORT.service
   ```

   Update the following values:
   - `User=` - Your username
   - `WorkingDirectory=` - Full path to `App_frontend`
   - `Environment=PORT=` - Frontend port
   - `Environment=PUBLIC_URL=` - Base URL path (e.g., `/your-app-name`)
   - `Environment=REACT_APP_BASENAME=` - Router basename (e.g., `/your-app-name`)
   - `Environment=REACT_APP_API_BASE_PATH=` - API path (e.g., `/your-app-name-api`)
   - `Environment=REACT_APP_NAME=` - Application name
   - `Environment=REACT_APP_BANNER_TITLE=` - UI title

#### Step 2: Install and Start Systemd Services

1. Copy service files to systemd directory:
   ```bash
   sudo cp your-app-backend-BACKEND_PORT.service /etc/systemd/system/
   sudo cp your-app-frontend-FRONTEND_PORT.service /etc/systemd/system/
   ```

2. Reload systemd to recognize new services:
   ```bash
   sudo systemctl daemon-reload
   ```

3. Enable services to start on boot:
   ```bash
   sudo systemctl enable your-app-backend-BACKEND_PORT.service
   sudo systemctl enable your-app-frontend-FRONTEND_PORT.service
   ```

4. Start the services:
   ```bash
   sudo systemctl start your-app-backend-BACKEND_PORT.service
   sudo systemctl start your-app-frontend-FRONTEND_PORT.service
   ```

5. Verify services are running:
   ```bash
   sudo systemctl status your-app-backend-BACKEND_PORT.service
   sudo systemctl status your-app-frontend-FRONTEND_PORT.service
   ```

6. Check logs if needed:
   ```bash
   sudo journalctl -u your-app-backend-BACKEND_PORT -n 50 --no-pager
   sudo journalctl -u your-app-frontend-FRONTEND_PORT -n 50 --no-pager
   ```

The application is now running via systemd services. Access it at `http://localhost:FRONTEND_PORT`

#### Testing the Application

1. **Verify the backend is responding:**
   ```bash
   curl http://localhost:BACKEND_PORT/your-app-name-api/config
   ```

   You should see JSON configuration data.

2. **Test the login with your admin user:**

   Access the application at `http://localhost:FRONTEND_PORT` and login with the credentials you created in the `create-admin-user.js` script.

3. **If you need to restart services after changes:**
   ```bash
   sudo systemctl restart your-app-backend-BACKEND_PORT.service
   sudo systemctl restart your-app-frontend-FRONTEND_PORT.service
   sudo systemctl status your-app-backend-BACKEND_PORT.service
   sudo systemctl status your-app-frontend-FRONTEND_PORT.service
   ```

### Production Deployment - Apache Reverse Proxy

To make the application accessible via HTTPS with a proper domain name, configure Apache as a reverse proxy.

#### Step 3: Configure Apache Virtual Host

1. **Edit your Apache HTTPS virtual host configuration:**

   Typically located at `/etc/apache2/sites-enabled/yourdomain.conf` or `/etc/apache2/sites-available/yourdomain-ssl.conf`

   ```bash
   sudo nano /etc/apache2/sites-enabled/yourdomain.conf
   ```

2. **Add proxy configuration inside the `<VirtualHost *:443>` section:**

   ```apache
   # API Server for your-app-name
   <Location /your-app-name-api>
      ProxyPass http://localhost:BACKEND_PORT/your-app-name-api
      ProxyPassReverse http://localhost:BACKEND_PORT/your-app-name-api
   </Location>

   # File Uploads
   <Location /your-app-name-uploads>
      ProxyPass http://localhost:BACKEND_PORT/your-app-name-uploads
      ProxyPassReverse http://localhost:BACKEND_PORT/your-app-name-uploads
   </Location>

   # File Downloads
   <Location /your-app-name-downloads>
      ProxyPass http://localhost:BACKEND_PORT/your-app-name-downloads
      ProxyPassReverse http://localhost:BACKEND_PORT/your-app-name-downloads
   </Location>

   # Frontend Application
   <Location /your-app-name>
      ProxyPass http://localhost:FRONTEND_PORT/your-app-name
      ProxyPassReverse http://localhost:FRONTEND_PORT/your-app-name
   </Location>
   ```

   **What to replace:**
   - `/your-app-name` → Your application basename from `.env`
   - `/your-app-name-api` → Your API base path from `.env`
   - `BACKEND_PORT` → Your backend port from `.env`
   - `FRONTEND_PORT` → Your frontend port from `.env`

3. **Enable required Apache modules** (if not already enabled):
   ```bash
   sudo a2enmod proxy
   sudo a2enmod proxy_http
   sudo a2enmod headers
   ```

4. **Test Apache configuration:**
   ```bash
   sudo apache2ctl configtest
   ```

5. **Reload Apache to apply changes:**
   ```bash
   sudo systemctl reload apache2
   ```

6. **Access your application:**
   ```
   https://yourdomain.com/your-app-name
   ```

**Note:** This assumes you already have SSL certificates configured for your domain (e.g., via Let's Encrypt).

### Troubleshooting

If services fail to start:

1. Check service status and logs:
   ```bash
   sudo systemctl status your-app-backend-BACKEND_PORT.service
   sudo journalctl -u your-app-backend-BACKEND_PORT -n 100
   ```

2. Verify working directories exist and are accessible:
   ```bash
   ls -ld /path/to/App_backend
   ls -ld /path/to/App_frontend
   ```

3. Ensure npm dependencies are installed:
   ```bash
   cd App_backend && npm install
   cd ../App_frontend && npm install
   ```

4. Check that ports are not already in use:
   ```bash
   sudo netstat -tlnp | grep :BACKEND_PORT
   sudo netstat -tlnp | grep :FRONTEND_PORT
   ```

5. Verify .env configuration in backend:
   ```bash
   cd App_backend
   cat .env
   ```

If Apache proxy is not working:

1. Check Apache error logs:
   ```bash
   sudo tail -f /var/log/apache2/error.log
   ```

2. Verify proxy modules are enabled:
   ```bash
   apache2ctl -M | grep proxy
   ```

3. Test backend/frontend are accessible locally before adding proxy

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

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history and release notes.

## License

[Add your license information here]
