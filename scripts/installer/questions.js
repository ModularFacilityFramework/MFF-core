'use strict';
// Every question the installer asks, in the order it asks them. Each one is written for someone
// who has never seen App_backend/.env: a plain-English title, what the answer changes in the
// app, an example, and a safe default. The setting's technical name is only used as the key in
// an --answers file, never shown during the interview.
//
// kind: text | yesno | choice | secret (typed, hidden) | secretgen (hidden; Enter keeps/generates)
// a   = answers so far (normalised strings; yes/no questions hold 'yes' or 'no')
// ctx = { existing (previous .env values), prev (previous installer choices), hostname, dbReady }

const v = require('./validators');
const { originHost } = v;

const first = (...xs) => xs.find((x) => x !== undefined && x !== null && x !== '');
const yn = (b) => (b ? 'yes' : 'no');

function existingOrigin(ctx) {
    const url = ctx.existing.FRONTEND_URL;
    const m = url && /^(https?:\/\/[^/]+)/i.exec(url);
    return m ? m[1] : undefined;
}

function existingExtraOrigins(ctx, a) {
    const list = (ctx.existing.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    return list.filter((o) => o !== a.PUBLIC_ORIGIN).join(', ');
}

const SMTP_CHOICES = [
    { value: 'starttls', label: 'Secure, upgraded after connecting (STARTTLS, usually port 587) - the most common', port: '587', secure: 'false' },
    { value: 'ssl', label: 'Secure from the first byte (SSL/TLS, usually port 465)', port: '465', secure: 'true' },
    { value: 'plain', label: 'Not encrypted (port 25) - only for a trusted internal mail relay', port: '25', secure: 'false' }
];

function buildQuestions() {
    return [
        // ------------------------------------------------------------------ modules
        {
            id: 'MODULES_WANTED', section: 'Add-on modules', kind: 'yesno',
            title: 'Do you want to be able to install add-on modules (for example SLURM, ABCFold, Doppio)?',
            explain: 'Modules are separate features an administrator installs later from Preferences > Modules. Answer yes and this installer also prepares what installing a module needs: a special database account that can create one separate database per module, and a GitHub access token so the app can list the modules available. Answer no and none of that is set up - you can run this installer again later to add it.',
            default: (a, c) => c.prev.MODULES_WANTED || (c.existing.DB_PROVISION_USER ? 'yes' : 'no')
        },

        // ------------------------------------------------------------------ addresses
        {
            id: 'PUBLIC_ORIGIN', section: 'Where people will open the app', kind: 'text',
            title: 'What web address will people type to open the app?',
            explain: 'Only the site address: scheme and host (and a port if it is not the standard one), with no path after it. It is used for the links in emails (password resets, registration approvals) and it is the only address the backend will accept requests from - a wrong value here makes the login page fail with "Not allowed by CORS". Use https:// if you have, or will add, a certificate.',
            example: 'https://facility.example.org',
            default: (a, c) => first(existingOrigin(c), c.prev.PUBLIC_ORIGIN, `http://${c.hostname}`),
            validate: v.validateOrigin, normalize: v.normalizeOrigin
        },
        {
            id: 'PUBLIC_URL_PATH', section: 'Where people will open the app', kind: 'text',
            title: 'Should the app live at the root of that address, or inside a sub-folder?',
            explain: 'Type / to serve the app at the root (https://facility.example.org/). Type a sub-folder such as /MFF-cloud to serve it at https://facility.example.org/MFF-cloud - choose this when the address already hosts something else or several MFF deployments share one server. The choice is built into the website files and must match the web-server rules this installer writes; changing it later means rebuilding the website.',
            example: '/MFF-cloud   (or just /)',
            default: (a, c) => first(c.existing.PUBLIC_URL_PATH, '/'),
            validate: (x) => v.validateWebPath(x, { allowRoot: true }), normalize: v.normalizeWebPath
        },
        {
            id: 'API_BASE_PATH', section: 'Where people will open the app', kind: 'text',
            title: 'Under which path should the web server forward requests to the backend?',
            explain: 'The web server sends every request that starts with this path to the backend program instead of looking for a file. It must start with / and cannot be just /. Every MFF deployment on the same server needs its own different path, otherwise they would collide. It is also built into the website files.',
            example: '/api   (or /MFF-cloud-api)',
            default: (a, c) => first(c.existing.API_BASE_PATH, a.PUBLIC_URL_PATH === '/' ? '/api' : `${a.PUBLIC_URL_PATH}-api`),
            validate: (x, a) => v.validateWebPath(x, { allowRoot: false })
                || (x === a.PUBLIC_URL_PATH ? 'This must differ from the app path above.' : null),
            normalize: v.normalizeWebPath
        },
        {
            id: 'EXTRA_ORIGINS', section: 'Where people will open the app', kind: 'text', optional: true,
            title: 'Do people also reach the app by any other address, such as this server\'s IP address? (optional)',
            explain: 'Each extra address you list here is also allowed to talk to the backend; anything not listed is refused. Separate several with commas. Leave empty if there is only the one address above.',
            example: 'http://10.1.2.3, https://lab.example.org',
            default: (a, c) => existingExtraOrigins(c, a),
            validate: v.validateOriginList, normalize: (x) => v.normalizeOriginList(x).join(', ')
        },
        {
            id: 'BACKEND_PORT', section: 'Where people will open the app', kind: 'text',
            title: 'Which private port should the backend program listen on?',
            explain: 'The backend only listens on this machine; the web server forwards to it and people never see the port. Pick any free port from 1024 up. Two deployments on one machine need different ports.',
            example: '5000',
            default: (a, c) => first(c.existing.BACKEND_PORT, '5000'),
            validate: v.validatePort
        },

        // ------------------------------------------------------------------ identity
        {
            id: 'APP_NAME', section: 'Name and look', kind: 'text',
            title: 'What is the application called?',
            explain: 'Shown in the browser tab, in emails, and as the entry name in people\'s authenticator apps for two-factor sign-in.',
            example: 'Structural Biology Facility',
            default: (a, c) => first(c.existing.APP_NAME, 'MFF'),
            validate: (x) => v.validateText(x, { max: 80 })
        },
        {
            id: 'APP_BANNER_TITLE', section: 'Name and look', kind: 'text',
            title: 'What title should appear in the banner at the top of every page?',
            explain: 'The large title in the page header.',
            example: 'Structural Biology Facility Portal',
            default: (a, c) => first(c.existing.APP_BANNER_TITLE, 'Modular Facility Framework'),
            validate: (x) => v.validateText(x, { max: 120 })
        },
        {
            id: 'FACILITY_NAME', section: 'Name and look', kind: 'text',
            title: 'What is your facility or organisation called?',
            explain: 'Used in the wording of support-ticket notification emails.',
            example: 'Example Structural Biology Facility',
            default: (a, c) => first(c.existing.FACILITY_NAME, 'Facility Management'),
            validate: (x) => v.validateText(x, { max: 120 })
        },

        // ------------------------------------------------------------------ deployment mode
        {
            id: 'DEPLOYMENT_MODE', section: 'Kind of installation', kind: 'choice',
            title: 'What kind of installation is this?',
            explain: 'Normal: people register themselves, an administrator approves them, and two-factor sign-in is required - this is what a real facility wants.\nTemporary test: self-registration is switched off and two-factor sign-in is not required; accounts are generated in bulk for testers.\n!! THIS CHOICE IS PERMANENT. It is recorded in the database now. Switching later means deleting the database and installing again - editing the settings file will make the backend refuse to start.',
            choices: [
                { value: 'standard', label: 'Normal installation (recommended)' },
                { value: 'predetermined', label: 'Temporary test installation with generated accounts' }
            ],
            default: (a, c) => first(c.existing.DEPLOYMENT_MODE, 'standard'),
            lock: (a, c) => (c.dbReady && c.existing.DEPLOYMENT_MODE
                ? { value: c.existing.DEPLOYMENT_MODE, reason: 'already recorded in this installation\'s database and cannot be changed' } : null)
        },

        // ------------------------------------------------------------------ database
        {
            id: 'DB_NAME', section: 'Database', kind: 'text',
            title: 'What should the main database be called?',
            explain: 'The installer creates this MariaDB database and a private user for the app, so nothing needs to exist beforehand. Letters, digits and underscores only. Two deployments sharing one MariaDB server need different names.',
            example: 'mff_core',
            default: (a, c) => first(c.existing.DB_NAME, 'mff_core'),
            validate: v.validateIdentifier
        },
        {
            id: 'DB_USER', section: 'Database', kind: 'text',
            title: 'What should the database user that the app signs in as be called?',
            explain: 'This user can only touch the database above. Letters, digits and underscores only.',
            example: 'mff_core_user',
            default: (a, c) => first(c.existing.DB_USER, `${a.DB_NAME}_user`.slice(0, 32)),
            validate: v.validateIdentifier
        },
        {
            id: 'DB_PASSWORD', section: 'Database', kind: 'secretgen',
            title: 'What password should that database user have?',
            explain: 'Press Enter to have a strong random password generated (recommended) - nobody ever has to type it again, the app reads it from its settings file. If you type your own, use at least 12 characters from letters, digits and + / = _ . @ % ^ * ( ) ! ~ -',
            existingValue: (a, c) => c.existing.DB_PASSWORD,
            validate: v.validateSqlPassword
        },

        // ------------------------------------------------------------------ email
        {
            id: 'EMAIL_ENABLED', section: 'Email', kind: 'yesno',
            title: 'Will the app send email through an outgoing mail (SMTP) server?',
            explain: 'Email is used for registration confirmations, password resets, support-ticket notifications and the "send me a code" option for two-factor sign-in. If you answer no, people cannot recover a forgotten password by email. You can answer no now and run the installer again once you have a mail server.',
            default: (a, c) => (c.existing.SMTP_HOST ? 'yes' : c.prev.EMAIL_ENABLED || 'yes')
        },
        {
            id: 'SMTP_HOST', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'What is the address of your outgoing mail server?',
            explain: 'Your university or provider\'s SMTP server name.',
            example: 'smtp.example.org',
            default: (a, c) => c.existing.SMTP_HOST && c.existing.SMTP_HOST !== 'smtp.example.com' ? c.existing.SMTP_HOST : undefined,
            validate: v.validateHostname
        },
        {
            id: 'SMTP_CONNECTION', section: 'Email', kind: 'choice', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'How does that server want to be connected to?',
            explain: 'Ask your mail administrator if you are not sure; the first option is right for most servers.',
            choices: SMTP_CHOICES,
            default: (a, c) => (c.existing.SMTP_SECURE === 'true' ? 'ssl' : c.existing.SMTP_PORT === '25' ? 'plain' : 'starttls')
        },
        {
            id: 'SMTP_PORT', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Which port should be used?',
            explain: 'The standard port for the connection type you chose is already filled in; change it only if your mail administrator gave you a different one.',
            example: '587',
            default: (a, c) => first(c.existing.SMTP_PORT && c.existing.SMTP_SECURE === (SMTP_CHOICES.find((x) => x.value === a.SMTP_CONNECTION) || {}).secure ? c.existing.SMTP_PORT : undefined,
                (SMTP_CHOICES.find((x) => x.value === a.SMTP_CONNECTION) || SMTP_CHOICES[0]).port),
            validate: (x) => (/^\d+$/.test(x) && Number(x) >= 1 && Number(x) <= 65535 ? null : 'Type a port number between 1 and 65535.')
        },
        {
            id: 'SMTP_AUTH', section: 'Email', kind: 'yesno', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Does that server require a user name and password?',
            explain: 'Almost every provider does. Answer no only for an internal relay that accepts mail from this machine without signing in.',
            default: (a, c) => (c.existing.SMTP_AUTH === 'false' ? 'no' : 'yes')
        },
        {
            id: 'SMTP_USER', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes' && a.SMTP_AUTH === 'yes',
            title: 'What user name does the mail server expect?',
            explain: 'Often the full email address of the sending account.',
            example: 'noreply@example.org',
            default: (a, c) => (c.existing.SMTP_USER !== 'your_smtp_user' ? c.existing.SMTP_USER : undefined),
            validate: (x) => v.validateText(x, { max: 200 })
        },
        {
            id: 'SMTP_PASS', section: 'Email', kind: 'secret', when: (a) => a.EMAIL_ENABLED === 'yes' && a.SMTP_AUTH === 'yes',
            title: 'What is that account\'s password?',
            explain: 'Typing is hidden. It is stored only in the app\'s settings file (readable by your user only). Press Enter to keep the existing one if there is one.',
            existingValue: (a, c) => (c.existing.SMTP_PASS !== 'your_smtp_password' ? c.existing.SMTP_PASS : undefined),
            validate: (x) => v.validateSecretText(x)
        },
        {
            id: 'SMTP_REJECT_UNAUTHORIZED', section: 'Email', kind: 'yesno', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Does the mail server have a proper, trusted security certificate?',
            explain: 'Answer yes for any normal provider. Answer no only for an internal server with a self-signed certificate - the app will then accept that certificate without checking it, which is unsafe on the open internet.',
            default: (a, c) => (c.existing.SMTP_REJECT_UNAUTHORIZED === 'false' ? 'no' : 'yes')
        },
        {
            id: 'FROM_EMAIL', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Which "From" address should the app\'s emails come from?',
            explain: 'What recipients see as the sender. Some mail servers only accept their own domain here.',
            example: 'noreply@example.org',
            default: (a, c) => first(c.existing.FROM_EMAIL !== 'noreply@your-domain.com' ? c.existing.FROM_EMAIL : undefined,
                `noreply@${originHost(a.PUBLIC_ORIGIN) || 'example.org'}`),
            validate: v.validateEmail
        },
        {
            id: 'SYSTEM_EMAIL', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Which address should people write to for support?',
            explain: 'Shown as the contact address in some emails, for example the "Reply to team" link in support tickets.',
            example: 'support@example.org',
            default: (a, c) => first(c.existing.SYSTEM_EMAIL !== 'admin@example.com' ? c.existing.SYSTEM_EMAIL : undefined, a.FROM_EMAIL),
            validate: v.validateEmail
        },
        {
            id: 'MAIL_ADMIN_EMAIL', section: 'Email', kind: 'text', when: (a) => a.EMAIL_ENABLED === 'yes',
            title: 'Which address should receive administrator alerts, such as new registrations awaiting approval?',
            explain: 'Whoever approves new accounts should be reachable here.',
            example: 'admin@example.org',
            default: (a, c) => first(c.existing.MAIL_ADMIN_EMAIL !== 'admin@example.com' ? c.existing.MAIL_ADMIN_EMAIL : undefined, a.SYSTEM_EMAIL),
            validate: v.validateEmail
        },

        // ------------------------------------------------------------------ security
        {
            id: 'SUPERUSER_ENABLED', section: 'Security', kind: 'yesno',
            title: 'Do you want a built-in "break-glass" role that skips every permission check?',
            explain: 'If you pick a role here, anyone holding that role bypasses all access rules. That is handy while developing and risky on a live system with real data. Recommended for a real facility: no.',
            default: (a, c) => (c.existing.SUPERUSER_ROLE ? 'yes' : 'no')
        },
        {
            id: 'SUPERUSER_ROLE', section: 'Security', kind: 'choice', when: (a) => a.SUPERUSER_ENABLED === 'yes',
            title: 'Which role should skip the permission checks?',
            explain: 'Only people you give this role to are affected.',
            choices: v.ROLES.map((r) => ({ value: r, label: r })),
            default: (a, c) => first(c.existing.SUPERUSER_ROLE, 'developer')
        },

        // ------------------------------------------------------------------ modules (conditional)
        {
            id: 'DB_PROVISION_USER', section: 'Module support', kind: 'text', when: (a) => a.MODULES_WANTED === 'yes',
            title: 'What should the account that creates module databases be called?',
            explain: 'Installing a module creates a separate database for it. This account is the only one allowed to do that, and only for databases named mff_module_<name> - it cannot touch the main database. Two MFF deployments on one MariaDB server must use different names here, because one name can have only one password.',
            example: 'mff_core_provisioner',
            default: (a, c) => first(c.existing.DB_PROVISION_USER, `${a.DB_NAME}_provisioner`.slice(0, 32)),
            validate: v.validateIdentifier
        },
        {
            id: 'DB_PROVISION_PASSWORD', section: 'Module support', kind: 'secretgen', when: (a) => a.MODULES_WANTED === 'yes',
            title: 'What password should that account have?',
            explain: 'Press Enter to generate a strong random one (recommended). If you type your own: at least 12 characters from letters, digits and + / = _ . @ % ^ * ( ) ! ~ -',
            existingValue: (a, c) => c.existing.DB_PROVISION_PASSWORD,
            validate: v.validateSqlPassword
        },
        {
            id: 'GITHUB_TOKEN', section: 'Module support', kind: 'secret', optional: true, when: (a) => a.MODULES_WANTED === 'yes',
            title: 'Paste a GitHub access token that may read your organisation\'s module repositories (optional).',
            explain: 'Without it, the "Available to install" list in Preferences > Modules shows an error instead of the modules. Create a fine-grained token on GitHub with read-only "Contents" and "Metadata" access to the ModularFacilityFramework organisation\'s repositories. Typing is hidden. Press Enter to skip (or keep the existing one) - the section on modules in the README shows how to add it later.',
            existingValue: (a, c) => c.existing.GITHUB_TOKEN,
            validate: v.validateGithubToken
        },
        {
            id: 'WORKSPACE_BASE_DIR', section: 'Module support', kind: 'text', optional: true, when: (a) => a.MODULES_WANTED === 'yes',
            title: 'Is there a shared folder for per-user job files? (optional - cluster modules such as SLURM and ABCFold need one)',
            explain: 'A full path to a folder that this machine AND your cluster\'s compute nodes can both read and write, typically a network mount. The app creates one sub-folder per user inside it. Leave empty if you have no cluster modules; the feature then stays switched off.',
            example: '/data/mff-workspaces',
            default: (a, c) => c.existing.WORKSPACE_BASE_DIR || '',
            validate: (x) => v.validateAbsolutePath(x)
        },

        // ------------------------------------------------------------------ web server + service
        {
            id: 'WEBSERVER', section: 'Web server and background service', kind: 'choice',
            title: 'How should the web server (Apache) be set up?',
            explain: 'Apache has to serve the website files and forward backend requests. The installer installs Apache if needed and writes the rules.\n"Add the rules to every site" fits the common case - including a server that already has an HTTPS site: the rules apply to it, and to port 80, automatically.\n"Create a new site" makes a separate plain-HTTP (port 80) site for one host name; add a certificate to it afterwards.\n"I will do it myself" leaves Apache alone; the README shows the rules to copy.',
            choices: [
                { value: 'apache-rules', label: 'Add the rules to every Apache site on this machine (recommended)' },
                { value: 'apache-site', label: 'Create a new Apache site for one host name (plain HTTP, add a certificate afterwards)' },
                { value: 'none', label: 'I will configure the web server myself' }
            ],
            default: (a, c) => first(c.prev.WEBSERVER, 'apache-rules')
        },
        {
            id: 'SERVER_NAME', section: 'Web server and background service', kind: 'text', when: (a) => a.WEBSERVER === 'apache-site',
            title: 'Which host name should the new Apache site answer to?',
            explain: 'The name people type, without http:// - it should match the address you gave above.',
            example: 'facility.example.org',
            default: (a, c) => first(c.prev.SERVER_NAME, originHost(a.PUBLIC_ORIGIN)),
            validate: v.validateHostname
        },
        {
            id: 'SERVICE_NAME', section: 'Web server and background service', kind: 'text',
            title: 'What should the background service that runs the backend be called?',
            explain: 'The backend runs as a systemd service so it starts at boot and restarts if it stops. You will use this name with systemctl and journalctl. Two deployments on one machine need different names.',
            example: 'mff-core-backend',
            default: (a, c) => first(c.prev.SERVICE_NAME, (c.existing.SYSTEMD_SERVICE_NAME || '').replace(/\.service$/, ''), 'mff-core-backend'),
            validate: v.validateUnitName
        },

        // ------------------------------------------------------------------ advanced
        {
            id: 'ADVANCED', section: 'Advanced settings', kind: 'yesno',
            title: 'Do you want to review the advanced settings (log detail, sign-in lifetimes, storage folders)?',
            explain: 'The defaults suit almost everyone. Answer no to accept them.',
            default: () => 'no'
        },
        {
            id: 'JWT_ACCESS_EXPIRES_IN', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'How long should a sign-in stay valid before the browser quietly refreshes it?',
            explain: 'Shorter is safer: a stolen token stops working sooner. People do not notice the refresh. A number plus s, m, h or d.',
            example: '15m',
            default: (a, c) => first(c.existing.JWT_ACCESS_EXPIRES_IN, '15m'), validate: v.validateDuration
        },
        {
            id: 'JWT_REFRESH_EXPIRES_IN', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'How long may someone stay signed in without typing their password again?',
            explain: 'After this long without being refreshed, people must sign in again. A number plus s, m, h or d.',
            example: '7d',
            default: (a, c) => first(c.existing.JWT_REFRESH_EXPIRES_IN, '7d'), validate: v.validateDuration
        },
        {
            id: 'LOG_LEVEL', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'How much detail should the backend write to its log?',
            explain: 'One of trace, debug, info, warn, error, fatal. "info" is normal for a live system; "debug" is very chatty.',
            example: 'info',
            default: (a, c) => first(c.existing.LOG_LEVEL, 'info'), validate: v.validateLogLevel
        },
        {
            id: 'ENABLE_METRICS', section: 'Advanced settings', kind: 'yesno', advanced: true,
            title: 'Expose a monitoring page (Prometheus metrics) for server-health tools?',
            explain: 'Only useful if you run a monitoring system. It adds a /metrics address under the backend path.',
            default: (a, c) => (c.existing.ENABLE_METRICS === 'true' ? 'yes' : 'no')
        },
        {
            id: 'DB_CONNECTION_LIMIT', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'How many database connections may the app keep open at once?',
            explain: 'Raise it only if you have many simultaneous users and see "pool timeout" errors in the log.',
            example: '5',
            default: (a, c) => first(c.existing.DB_CONNECTION_LIMIT, '5'),
            validate: (x) => (/^\d+$/.test(x) && Number(x) >= 1 && Number(x) <= 100 ? null : 'Type a number between 1 and 100.')
        },
        {
            id: 'UPLOAD_DIR_NAME', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'What should the folder for private, encrypted uploaded files be called?',
            explain: 'A folder name inside App_backend (not a full path).',
            example: 'uploads',
            default: (a, c) => first(c.existing.UPLOAD_DIR_NAME, 'uploads'), validate: v.validateDirName
        },
        {
            id: 'PUBLIC_UPLOAD_DIR_NAME', section: 'Advanced settings', kind: 'text', advanced: true,
            title: 'What should the folder for public branding images (logos, favicon) be called?',
            explain: 'A folder name inside App_backend. Everything in it is visible to anyone, without signing in.',
            example: 'public-uploads',
            default: (a, c) => first(c.existing.PUBLIC_UPLOAD_DIR_NAME, 'public-uploads'), validate: v.validateDirName
        }
    ];
}

const ADMIN_QUESTIONS = [
    {
        id: 'ADD_ADMIN', kind: 'yesno', when: (a, c) => c.userCount > 0,
        title: 'This installation already has user accounts. Create another administrator anyway?',
        explain: 'Answer no to leave the existing accounts as they are.',
        default: () => 'no'
    },
    {
        id: 'ADMIN_USERNAME', kind: 'text', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'Choose a user name for the first administrator.',
        explain: 'This is the account you will sign in with first. 3-64 letters, digits, dots, hyphens or underscores.',
        example: 'admin',
        default: () => 'admin', validate: v.validateUsername
    },
    {
        id: 'ADMIN_FIRST_NAME', kind: 'text', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'What is the administrator\'s first name?', explain: 'Shown in the app next to their account.', example: 'Alex',
        default: () => 'Admin', validate: (x) => v.validateText(x, { max: 60 })
    },
    {
        id: 'ADMIN_LAST_NAME', kind: 'text', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'And their last name?', explain: 'Shown in the app next to their account.', example: 'Smith',
        default: () => 'User', validate: (x) => v.validateText(x, { max: 60 })
    },
    {
        id: 'ADMIN_EMAIL', kind: 'text', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'What is their email address?', explain: 'Used for password resets and two-factor email codes.', example: 'admin@example.org',
        default: (a, c) => c.mailAdmin || undefined, validate: v.validateEmail
    },
    {
        id: 'ADMIN_ROLE', kind: 'choice', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'Which role should this first account have?',
        explain: '"administrator" can manage users, groups, preferences and modules - this is what you want for the first account.',
        choices: v.ROLES.map((r) => ({ value: r, label: r })),
        default: () => 'administrator'
    },
    {
        id: 'ADMIN_PASSWORD', kind: 'confirmedsecret', when: (a) => a.ADD_ADMIN !== 'no',
        title: 'Choose a password for this account.',
        explain: 'At least 12 characters. Typing is hidden and you will be asked to type it twice. The first sign-in then walks you through setting up two-factor authentication.',
        validate: v.validateAdminPassword
    }
];

module.exports = { buildQuestions, ADMIN_QUESTIONS, SMTP_CHOICES, yn };
