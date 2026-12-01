// Tests for scripts/install.sh's Node helper (scripts/installer/*). No database, no network, no sudo:
// pure validation, rendering and the interview engine driven by a scripted "terminal".
const path = require('path');
const fs = require('fs');
const os = require('os');

const dir = path.join(__dirname, '..', '..', 'scripts', 'installer');
const v = require(path.join(dir, 'validators'));
const env = require(path.join(dir, 'envfile'));
const render = require(path.join(dir, 'render'));
const { buildQuestions, ADMIN_QUESTIONS } = require(path.join(dir, 'questions'));
const interview = require(path.join(dir, 'interview'));
const ports = require(path.join(dir, 'ports'));
const dbn = require(path.join(dir, 'dbnames'));
const mailfound = require(path.join(dir, 'mailfound'));
const sysn = require(path.join(dir, 'sysnames'));

const baseCtx = (existing = {}, prev = {}) => ({
    existing, prev, hostname: 'testhost', dbReady: false, gen: { password: () => 'GeneratedPassw0rd+/=' }
});

const goodAnswers = {
    PUBLIC_ORIGIN: 'https://facility.example.org',
    PUBLIC_URL_PATH: '/MFF-cloud',
    EMAIL_ENABLED: 'no',
    SUPERUSER_ENABLED: 'no',
    DEPLOYMENT_MODE: 'standard'
};

describe('validators', () => {
    test('origin: scheme+host(+port) only', () => {
        expect(v.validateOrigin('https://facility.example.org')).toBeNull();
        expect(v.validateOrigin('http://10.1.2.3:8080')).toBeNull();
        expect(v.validateOrigin('http://localhost:3000')).toBeNull();
        for (const bad of ['facility.example.org', 'https://x.org/', 'https://x.org/path', 'ftp://x.org', 'https://', 'http://x.org:99999', 'https://bad_host.org']) {
            expect(v.validateOrigin(bad)).not.toBeNull();
        }
        expect(v.normalizeOrigin('HTTPS://Facility.Example.ORG')).toBe('https://facility.example.org');
    });

    test('web paths', () => {
        expect(v.validateWebPath('/', { allowRoot: true })).toBeNull();
        expect(v.validateWebPath('/', { allowRoot: false })).not.toBeNull();
        expect(v.validateWebPath('/MFF-cloud', { allowRoot: true })).toBeNull();
        expect(v.validateWebPath('/MFF-cloud/', { allowRoot: true })).not.toBeNull();
        expect(v.validateWebPath('/has space', { allowRoot: true })).not.toBeNull();
        expect(v.normalizeWebPath('MFF-cloud/')).toBe('/MFF-cloud');
    });

    test('32-byte key accepts base64 or hex only', () => {
        expect(v.validate32ByteKey(Buffer.alloc(32, 1).toString('base64'))).toBeNull();
        expect(v.validate32ByteKey(Buffer.alloc(32, 1).toString('hex'))).toBeNull();
        expect(v.validate32ByteKey(Buffer.alloc(16, 1).toString('base64'))).not.toBeNull();
        expect(v.validate32ByteKey('short')).not.toBeNull();
    });

    test('identifiers, ports, emails, yes/no', () => {
        expect(v.validateIdentifier('mff_core')).toBeNull();
        expect(v.validateIdentifier('mff-core')).not.toBeNull();
        expect(v.validatePort('5000')).toBeNull();
        expect(v.validatePort('80')).not.toBeNull();
        expect(v.validateEmail('a.b@example.org')).toBeNull();
        expect(v.validateEmail('nope')).not.toBeNull();
        expect(v.parseYesNo('Yes')).toBe(true);
        expect(v.parseYesNo('n')).toBe(false);
        expect(v.parseYesNo('maybe')).toBeNull();
        expect(v.validateSqlPassword("it's-a-quote-12345")).not.toBeNull();
        expect(v.validateSqlPassword('Abcdefghijk1+/=')).toBeNull();
    });
});

describe('envfile', () => {
    test('round trip, quoting and unmanaged lines', () => {
        const parsed = env.parseEnvText('A=1\n# c\nB="x y"\nMODULE_FOO_DB_PASSWORD=sekret\nA=2\n');
        expect(parsed.map).toEqual({ A: '2', B: 'x y', MODULE_FOO_DB_PASSWORD: 'sekret' });
        expect(env.formatEnvValue('plain value')).toBe('plain value');
        expect(env.formatEnvValue('has#hash')).toBe('"has#hash"');
        expect(env.unmanagedLines(parsed.lines, new Set(['A', 'B']))).toEqual(['MODULE_FOO_DB_PASSWORD=sekret']);
    });

    test('shell state file round trip with quotes', () => {
        const text = env.formatShellState({ X: "it's", Y: '/MFF-cloud' });
        expect(env.parseShellState(text)).toEqual({ X: "it's", Y: '/MFF-cloud' });
    });

    test('answers file: comments and quotes', () => {
        const f = path.join(os.tmpdir(), `answers-${process.pid}.env`);
        fs.writeFileSync(f, '# top\nA=one   # trailing\nB="two # kept"\n\nC=\n');
        try { expect(env.parseAnswersFile(f)).toEqual({ A: 'one', B: 'two # kept', C: '' }); } finally { fs.unlinkSync(f); }
    });
});

describe('interview (unattended)', () => {
    test('defaults + answers produce a complete, valid configuration', async () => {
        const ctx = baseCtx();
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        expect(a.API_BASE_PATH).toBe('/MFF-cloud-api');
        expect(a.DB_NAME).toBe('mff_core');
        expect(a.DB_USER).toBe('mff_core_user');
        const secrets = interview.resolveSecrets(a, ctx, {});
        expect(secrets.fresh).toEqual(['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'DATA_ENCRYPTION_KEY']);
        expect(v.validate32ByteKey(secrets.DATA_ENCRYPTION_KEY)).toBeNull();
        const values = interview.buildValues(a, ctx, secrets);
        expect(values.NODE_ENV).toBe('production');
        expect(values.FRONTEND_URL).toBe('https://facility.example.org/MFF-cloud');
        expect(values.CORS_ORIGINS).toBe('https://facility.example.org');
        expect(values.SUPERUSER_ROLE).toBe('');
        expect(values.SMTP_HOST).toBe('');
        expect(values.SYSTEMD_SERVICE_NAME).toBe('mff-core-backend.service');
        expect(values.DB_PASSWORD).toBe('GeneratedPassw0rd+/=');
        const text = render.buildEnvText(values, [], { stamp: 'now' });
        expect(text).toMatch(/^PUBLIC_URL_PATH=\/MFF-cloud$/m);
        expect(text).toMatch(/^DEPLOYMENT_MODE=standard$/m);
        expect(render.maskEnvText(text)).not.toContain(secrets.DATA_ENCRYPTION_KEY);
    });

    test('a bad answer names the question and says what is wrong', async () => {
        await expect(interview.runQuestions({
            questions: buildQuestions(), ctx: baseCtx(), answers: { ...goodAnswers, PUBLIC_ORIGIN: 'facility.example.org/x' }, unattended: true
        })).rejects.toThrow(/web address/);
        await expect(interview.runQuestions({
            questions: buildQuestions(), ctx: baseCtx(), answers: { ...goodAnswers, DB_NAME: 'bad-name' }, unattended: true
        })).rejects.toThrow(/underscores/);
    });

    test('email answers are only used when wanted', async () => {
        const answers = {
            ...goodAnswers, EMAIL_ENABLED: 'yes', SMTP_HOST: 'smtp.example.org', SMTP_CONNECTION: 'ssl', SMTP_AUTH: 'yes', SMTP_USER: 'u', SMTP_PASS: 'p#ss',
            FROM_EMAIL: 'noreply@example.org', SYSTEM_EMAIL: 'support@example.org', MAIL_ADMIN_EMAIL: 'admin@example.org',
            SUPERUSER_ENABLED: 'yes', SUPERUSER_ROLE: 'developer', WEBSERVER: 'apache-site'
        };
        const ctx = baseCtx();
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers, unattended: true });
        const values = interview.buildValues(a, ctx, interview.resolveSecrets(a, ctx, {}));
        expect(values.SMTP_PORT).toBe('465');
        expect(values.SMTP_SECURE).toBe('true');
        expect(values.SUPERUSER_ROLE).toBe('developer');
        expect(render.buildEnvText(values, [], { stamp: 'now' })).toMatch(/^SMTP_PASS="p#ss"$/m);
        expect(a.SERVER_NAME).toBe('facility.example.org');
    });

    test('re-run keeps existing secrets and the locked deployment mode; unmanaged lines survive', async () => {
        const key = Buffer.alloc(32, 7).toString('base64');
        const existing = {
            DB_PASSWORD: 'OldPassword1234+', JWT_ACCESS_SECRET: 'a'.repeat(40), JWT_REFRESH_SECRET: 'b'.repeat(40),
            DATA_ENCRYPTION_KEY: key, DEPLOYMENT_MODE: 'predetermined', DB_NAME: 'olddb'
        };
        const ctx = { ...baseCtx(existing), dbReady: true };
        const a = await interview.runQuestions({
            questions: buildQuestions(), ctx, answers: { ...goodAnswers, DEPLOYMENT_MODE: 'standard' }, unattended: true
        });
        expect(a.DEPLOYMENT_MODE).toBe('predetermined');
        expect(a.DB_PASSWORD).toBe('OldPassword1234+');
        const secrets = interview.resolveSecrets(a, ctx, {});
        expect(secrets.DATA_ENCRYPTION_KEY).toBe(key);
        expect(secrets.fresh).toEqual([]);
        const parsed = env.parseEnvText('MODULE_X_DB_PASSWORD=keepme\nDB_NAME=olddb\n');
        const text = render.buildEnvText(interview.buildValues(a, ctx, secrets), parsed.lines, { stamp: 'now' });
        expect(text).toMatch(/^MODULE_X_DB_PASSWORD=keepme$/m);
    });

    test('the suggested web address is https://<this machine\'s name>, and that is what CORS and the links use', async () => {
        const rest = { ...goodAnswers };
        delete rest.PUBLIC_ORIGIN;
        const ctx = baseCtx();
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: rest, unattended: true });
        expect(a.PUBLIC_ORIGIN).toBe('https://testhost');
        const values = interview.buildValues(a, ctx, interview.resolveSecrets(a, ctx, {}));
        expect(values.CORS_ORIGINS).toBe('https://testhost');
        expect(values.FRONTEND_URL).toBe('https://testhost/MFF-cloud');
        expect(values.CORS_ORIGINS).not.toMatch(/^http:/);
    });

    test('module settings are never written fresh, but an existing .env keeps them untouched', async () => {
        const ctx = baseCtx();
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        const values = interview.buildValues(a, ctx, interview.resolveSecrets(a, ctx, {}));
        const fresh = render.buildEnvText(values, [], { stamp: 'now' });
        expect(fresh).not.toMatch(/^(DB_PROVISION_\w+|GITHUB_TOKEN|WORKSPACE_BASE_DIR)=/m);
        expect(buildQuestions().map((q) => q.id)).not.toEqual(expect.arrayContaining(['MODULES_WANTED']));
        const old = env.parseEnvText('DB_PROVISION_USER=prov\nDB_PROVISION_PASSWORD=ProvPass1234+\nGITHUB_TOKEN=github_pat_x\nWORKSPACE_BASE_DIR=/data/ws\n');
        const kept = render.buildEnvText(values, old.lines, { stamp: 'now' });
        for (const line of ['DB_PROVISION_USER=prov', 'DB_PROVISION_PASSWORD=ProvPass1234+', 'GITHUB_TOKEN=github_pat_x', 'WORKSPACE_BASE_DIR=/data/ws']) {
            expect(kept).toContain(line);
        }
        const masked = render.maskEnvText(kept);
        expect(masked).not.toContain('ProvPass1234+');
        expect(masked).not.toContain('github_pat_x');
    });

    test('an invalid existing key on a live database is refused, never silently replaced', () => {
        const ctx = { ...baseCtx({ DATA_ENCRYPTION_KEY: 'not-a-key' }), dbReady: true };
        expect(() => interview.resolveSecrets({}, ctx, {})).toThrow(/not valid/);
    });
});

describe('interview (interactive, scripted terminal)', () => {
    function fakeIo(lines) {
        const out = [];
        const next = () => { if (!lines.length) throw new Error('ran out of scripted input'); return lines.shift(); };
        return { out, say: (t) => out.push(t), ask: async (p) => { out.push(p); return next(); }, askSecret: async (p) => { out.push(p); return next(); } };
    }

    test('re-asks after a bad answer and shows a plain-English question, never a variable name', async () => {
        // Walk only the first two questions of the real list.
        const qs = buildQuestions().slice(0, 2);
        // PUBLIC_ORIGIN: bad then good; PUBLIC_URL_PATH: Enter -> '/'
        const io = fakeIo(['not-an-address', 'https://x.example.org', '']);
        const a = await interview.runQuestions({ questions: qs, ctx: baseCtx(), io, answers: {}, unattended: false });
        expect(a).toMatchObject({ PUBLIC_ORIGIN: 'https://x.example.org', PUBLIC_URL_PATH: '/' });
        const shown = io.out.join('\n');
        expect(shown).toContain('Use the form https://host');
        expect(shown).toContain('What web address will people type');
        expect(shown).not.toMatch(/PUBLIC_ORIGIN|PUBLIC_URL_PATH/);
    });

    test('every question text avoids bare setting names', () => {
        const names = /\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/;
        for (const q of [...buildQuestions(), ...ADMIN_QUESTIONS]) {
            // explain may be a function: resolve it against a context that makes every conditional sentence appear.
            const ctx = { ...baseCtx(), folder: 'MFF-core-EAST', server: { known: true, databases: new Set(['mff_core_east']), users: new Set(['mff_core_east_user']) },
                ports: { entries: [{ port: 5000, what: 'in use right now by "node"' }, { port: 5001, what: 'forwarded to by Apache (sites-enabled/a.conf)' }], notes: ['Could not run "ss".'] } };
            ctx.mail = { summary: 'Mail services found on this server - installed: Postfix (running), listening here: port 25 (master). The suggestion below is based on this.', notes: ['Could not run "ss".'],
                suggestion: { host: 'localhost', port: '25', connection: 'plain', auth: 'no', rejectUnauthorized: 'false', why: 'a mail server on this machine is listening on port 25' } };
            ctx.system = { units: new Map([['MFF-core-EAST-backend', { own: false, file: '/etc/systemd/system/MFF-core-EAST-backend.service' }]]), confs: new Map(),
                paths: [{ path: '/', directive: 'Alias', what: 'Apache (conf-enabled/a.conf: Alias /)', own: false }], installerFiles: [{ what: 'conf-enabled/a.conf', own: false }] };
            const ans = { DB_NAME: 'mff_core_east', EMAIL_ENABLED: 'yes', SMTP_HOST: 'localhost', SMTP_CONNECTION: 'plain', SMTP_AUTH: 'no' };
            const dyn = (k) => (typeof q[k] === 'function' ? q[k](ans, ctx) : q[k]);
            const text = [dyn('title'), dyn('explain'), ...(dyn('choices') || []).map((c) => c.label)].join(' ');
            // Allowed in explanations: none of the .env-style names. (Words like HTTP/CORS/URL are fine.)
            const hit = names.exec(text);
            expect({ id: q.id, hit: hit && hit[0] }).toEqual({ id: q.id, hit: null });
        }
    });
});

describe('administrator questions', () => {
    const admin = { ADMIN_USERNAME: 'root_admin', ADMIN_FIRST_NAME: 'A', ADMIN_LAST_NAME: 'B', ADMIN_EMAIL: 'a@example.org', ADMIN_ROLE: 'administrator', ADMIN_PASSWORD: 'A-long-password-1' };

    test('unattended answers are validated and returned', async () => {
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, answers: admin, unattended: true });
        expect(a).toMatchObject({ ADMIN_USERNAME: 'root_admin', ADMIN_ROLE: 'administrator', ADMIN_PASSWORD: 'A-long-password-1' });
        expect(a.ADD_ADMIN).toBeUndefined();
    });

    test('an empty password is refused, a short or simple one is accepted', async () => {
        await expect(interview.runQuestions({
            questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, answers: { ...admin, ADMIN_PASSWORD: '' }, unattended: true
        })).rejects.toThrow(/cannot be empty/);
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, answers: { ...admin, ADMIN_PASSWORD: 'x' }, unattended: true });
        expect(a.ADMIN_PASSWORD).toBe('x');
    });

    test('existing accounts: answering no skips every other question', async () => {
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 3 }, answers: {}, unattended: true });
        expect(a.ADD_ADMIN).toBe('no');
        expect(a.ADMIN_USERNAME).toBeUndefined();
    });

    test('interactive: password must be typed twice identically', async () => {
        const lines = ['admin', 'Alex', 'Smith', 'alex@example.org', '', 'Long-enough-pass-1', 'Different-pass-123', 'Long-enough-pass-1', 'Long-enough-pass-1'];
        const io = { out: [], say() {}, ask: async () => lines.shift(), askSecret: async () => lines.shift() };
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, io, answers: {}, unattended: false });
        expect(a.ADMIN_PASSWORD).toBe('Long-enough-pass-1');
        expect(a.ADMIN_ROLE).toBe('administrator');
    });
});

describe('rendering', () => {
    const base = { unitName: 'mff-core-backend', subpath: '/MFF-cloud', api: '/MFF-cloud-api', port: '5000', buildDir: '/srv/mff/App_frontend/build', serverName: 'facility.example.org' };

    test('systemd unit runs node 20 directly, as the user, with Restart=always', () => {
        const u = render.renderUnit({ unitName: 'mff-core-backend', user: 'alice', workDir: '/srv/mff/App_backend', nodeBin: '/home/alice/.nvm/versions/node/v20.20.2/bin/node' });
        expect(u).toContain('User=alice');
        expect(u).toContain('WorkingDirectory=/srv/mff/App_backend');
        expect(u).toContain('ExecStart=/home/alice/.nvm/versions/node/v20.20.2/bin/node src/core/index.js');
        expect(u).toContain('Environment=PATH=/home/alice/.nvm/versions/node/v20.20.2/bin:');
        expect(u).toContain('Restart=always');
    });

    test('apache rules for a sub-folder repeat the prefix in Alias and FallbackResource', () => {
        const c = render.renderApache({ mode: 'apache-rules', ...base });
        expect(c).toContain('ProxyPass /MFF-cloud-api http://127.0.0.1:5000/MFF-cloud-api');
        expect(c).toContain('Alias /MFF-cloud /srv/mff/App_frontend/build\n');
        expect(c).toContain('FallbackResource /MFF-cloud/index.html');
        expect(c).not.toContain('<VirtualHost');
    });

    test('apache rules at the root use trailing slashes and /index.html', () => {
        const c = render.renderApache({ mode: 'apache-rules', ...base, subpath: '/', api: '/api' });
        expect(c).toContain('Alias / /srv/mff/App_frontend/build/');
        expect(c).toContain('FallbackResource /index.html');
    });

    test('index.html is sent with no-cache, so a reload after an update gets the new build', () => {
        for (const mode of ['apache-rules', 'apache-site']) {
            const lines = render.renderApache({ mode, ...base }).split('\n').map((l) => l.trim());
            const at = lines.indexOf('<Files "index.html">');
            expect(lines.slice(at, at + 5)).toEqual(['<Files "index.html">', '<IfModule mod_headers.c>', 'Header set Cache-Control "no-cache"', '</IfModule>', '</Files>']);
            // inside the build folder's block
            expect(at).toBeGreaterThan(lines.findIndex((l) => l.startsWith('<Directory ')));
            expect(at).toBeLessThan(lines.indexOf('</Directory>'));
        }
    });

    test('apache site wraps the rules in a virtual host', () => {
        const c = render.renderApache({ mode: 'apache-site', ...base });
        expect(c).toContain('<VirtualHost *:80>');
        expect(c).toContain('ServerName facility.example.org');
    });
});

describe('backend port: taken ports are found, suggested around and refused', () => {
    const SS = [
        'LISTEN 0 4096 127.0.0.1:3306 0.0.0.0:* users:(("mariadbd",pid=1,fd=1))',
        'LISTEN 0 511 127.0.0.1:5000 0.0.0.0:* users:(("node",pid=2,fd=2))',
        'LISTEN 0 511 [::]:80 [::]:*',
        'LISTEN 0 511 *:5006 *:*'
    ].join('\n');
    let root;
    const fakeRun = (cmd, args) => (args[0] === '-ltnpH' ? { status: 0, stdout: SS } : { status: 1, stdout: '' });

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-ports-'));
        const mk = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
        mk(path.join(root, 'etc/apache2/sites-enabled/a.conf'),
            'ProxyPass /x http://127.0.0.1:5001/x\n# ProxyPass /off http://127.0.0.1:5009/off\nProxyPassReverse /x http://localhost:5001/x\nProxyPass /ext http://other.example.org:5010/\n');
        mk(path.join(root, 'etc/apache2/conf-enabled/b.conf'), 'ProxyPass /y http://127.0.0.1:5002/y\n');
        // Another installation sitting on this server: its files must never be read, so its port is not "found".
        mk(path.join(root, 'other', 'App_backend/src/core/index.js'), '');
        mk(path.join(root, 'other', 'App_backend/.env'), 'DB_PASSWORD=secret\nBACKEND_PORT=5003\n');
        mk(path.join(root, 'etc/systemd/system', 'other.service'), `[Service]\nWorkingDirectory=${path.join(root, 'other', 'App_backend')}\n`);
    });
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    const collect = (extra = {}) => ports.collectTakenPorts({ scanRoot: root, run: fakeRun, ...extra });

    test('parsers read ss output and only real localhost ProxyPass targets', () => {
        expect(ports.parseSsListening(SS).map((x) => x.port)).toEqual([3306, 5000, 80, 5006]);
        expect(ports.parseSsListening(SS)[1].process).toBe('node');
        expect(ports.parseApachePorts('ProxyPass / http://localhost:5001/\n  # ProxyPass / http://localhost:5002/\nProxyPass / http://example.org:5003/')).toEqual([5001]);
    });

    test('collects only what is listening and what Apache forwards to; no other installation is read', () => {
        const map = ports.takenMap(collect());
        expect([...map.keys()].sort((x, y) => x - y)).toEqual([80, 3306, 5000, 5001, 5002, 5006]);
        expect(map.get(5000).join()).toMatch(/node/);
        expect(map.get(5001).join()).toMatch(/Apache \(sites-enabled\/a\.conf\)/);
        expect(map.get(5002).join()).toMatch(/conf-enabled\/b\.conf/);
        expect(map.has(5003)).toBe(false);
    });

    test('the current port of this install counts as free on a re-run', () => {
        expect(ports.takenMap(collect({ ownPort: '5000' })).has(5000)).toBe(false);
    });

    test('the suggested default is the next free port up from 5000', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        expect(ports.nextFreePort(ctx.ports)).toBe(5003);
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        expect(a.BACKEND_PORT).toBe('5003');
    });

    test('a re-run keeps its own port as the default even though it is listening', async () => {
        const ctx = { ...baseCtx({ BACKEND_PORT: '5000' }), ports: collect({ ownPort: '5000' }) };
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        expect(a.BACKEND_PORT).toBe('5000');
    });

    test('a taken port in an answers file is refused with who has it', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        await expect(interview.runQuestions({ questions: buildQuestions(), ctx, answers: { ...goodAnswers, BACKEND_PORT: '5002' }, unattended: true }))
            .rejects.toThrow(/Port 5002 is already taken \(forwarded to by Apache \(conf-enabled\/b\.conf\).*Choose another - 5003 is free/);
    });

    test('the question lists the taken ports and by what; a taken answer is warned about and asked again', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        const q = buildQuestions().filter((x) => x.id === 'BACKEND_PORT');
        const out = [];
        const lines = ['5000', '5003'];
        const io = { out, say: (t) => out.push(t), ask: async (p) => { out.push(p); return lines.shift(); }, askSecret: async () => '' };
        const a = await interview.runQuestions({ questions: q, ctx, io, answers: {}, unattended: false });
        expect(a.BACKEND_PORT).toBe('5003');
        const shown = out.join('\n').replace(/\s+/g, ' ');
        expect(shown).toMatch(/The usual port 5000 is already taken/);
        expect(shown).toMatch(/5000: in use right now by "node"/);
        expect(shown).toMatch(/5001: forwarded to by Apache/);
        expect(shown).toMatch(/! Port 5000 is already taken/);
        expect(shown).not.toContain('secret');
    });

    test('with nothing to scan the usual port is suggested and anything valid is accepted', async () => {
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx: baseCtx(), answers: goodAnswers, unattended: true });
        expect(a.BACKEND_PORT).toBe('5000');
    });
});

describe('database and user names: built from the deployment name, clashes avoided', () => {
    const server = (databases = [], users = []) => ({ known: true, databases: new Set(databases), users: new Set(users) });
    const ctxFor = (folder, over = {}) => ({ ...baseCtx(over.existing || {}), folder, server: over.server });
    const ask = (ctx, answers = {}) => interview.runQuestions({ questions: buildQuestions(), ctx, answers: { ...goodAnswers, ...answers }, unattended: true });

    test('names are lower-cased and cleaned: MFF-core-EAST -> mff_core_east', () => {
        expect(dbn.baseDbName('MFF-core-EAST')).toBe('mff_core_east');
        expect(dbn.baseDbName('lab prod.2')).toBe('mff_lab_prod_2');
        expect(dbn.baseDbName('MFF')).toBe('mff');
        expect(dbn.baseDbName('')).toBe('mff_core');
        expect(dbn.baseDbName('MFF-' + 'x'.repeat(60)).length).toBeLessThanOrEqual(32);
        expect(v.validateIdentifier(dbn.baseDbName('MFF-core-EAST'))).toBeNull();
    });

    test('free names count up: base, base_2, base_3 within 32 characters', () => {
        expect(dbn.freeName('mff_core', new Set())).toBe('mff_core');
        expect(dbn.freeName('mff_core', new Set(['mff_core']))).toBe('mff_core_2');
        expect(dbn.freeName('mff_core', new Set(['mff_core', 'mff_core_2']))).toBe('mff_core_3');
        const long = 'a'.repeat(32);
        expect(dbn.freeName(long, new Set([long])).length).toBeLessThanOrEqual(32);
    });

    test('the defaults come from the folder name, for the database and the user', async () => {
        const a = await ask(ctxFor('MFF-core-EAST'));
        expect(a.DB_NAME).toBe('mff_core_east');
        expect(a.DB_USER).toBe('mff_core_east_user');
    });

    test('a clashing database or user is skipped in the default, and says why', async () => {
        const ctx = ctxFor('MFF-core-EAST', { server: server(['mff_core_east'], ['mff_core_east_user']) });
        const a = await ask(ctx);
        expect(a.DB_NAME).toBe('mff_core_east_2');
        expect(a.DB_USER).toBe('mff_core_east_2_user');
        const q = buildQuestions().find((x) => x.id === 'DB_NAME');
        expect(q.explain({}, ctx)).toMatch(/"mff_core_east" already exists on this server and belongs to something else, so "mff_core_east_2" is suggested/);
        expect(q.explain({}, ctx)).toContain('"MFF-core-EAST"');
    });

    test('a typed name that already exists is refused; an own name from a previous run is free', async () => {
        const taken = ctxFor('MFF-core-EAST', { server: server(['shared_db'], ['shared_user']) });
        await expect(ask(taken, { DB_NAME: 'shared_db' })).rejects.toThrow(/database called "shared_db" already exists.*"shared_db_2" is free/);
        await expect(ask(taken, { DB_USER: 'shared_user' })).rejects.toThrow(/database user called "shared_user" already exists/);
        const own = ctxFor('MFF-core-EAST', { existing: { DB_NAME: 'shared_db', DB_USER: 'shared_user' }, server: server(['shared_db'], ['shared_user']) });
        const a = await ask(own);
        expect(a).toMatchObject({ DB_NAME: 'shared_db', DB_USER: 'shared_user' });
        expect((await ask(own, { DB_NAME: 'shared_db' })).DB_NAME).toBe('shared_db');
    });

    test('when the server cannot be asked the question says so and nothing is refused', async () => {
        const ctx = ctxFor('MFF-core-EAST', { server: { known: false, databases: new Set(), users: new Set() } });
        expect(buildQuestions().find((x) => x.id === 'DB_NAME').explain({}, ctx)).toMatch(/could not look at the databases/);
        expect((await ask(ctx, { DB_NAME: 'anything_goes' })).DB_NAME).toBe('anything_goes');
    });

    test('server lookup parses mysql output and falls back to unknown on failure', () => {
        const ok = dbn.collectServerNames({ run: (cmd, args) => ({ status: 0, stdout: args.join(' ').includes('mysql.user') ? 'root\napp_user\n' : 'mysql\nmff_core\n' }) });
        expect(ok.known).toBe(true);
        expect([...ok.databases]).toEqual(['mysql', 'mff_core']);
        expect([...ok.users]).toEqual(['root', 'app_user']);
        expect(dbn.collectServerNames({ run: () => ({ status: 1, stdout: '' }) }).known).toBe(false);
        expect(dbn.collectServerNames({ dryRun: true }).known).toBe(false);
    });
});

describe('email: the mail services this server has are detected and suggested', () => {
    let root;
    const mk = (p, text = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-mail-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    const SS25 = 'LISTEN 0 100 127.0.0.1:25 0.0.0.0:* users:(("master",pid=9,fd=13))\nLISTEN 0 511 *:80 *:*\n';
    const fakeRun = ({ ss = '', active = [] } = {}) => (cmd, args) => {
        if (cmd === 'ss') return { status: 0, stdout: ss };
        if (cmd === 'systemctl') return active.includes(args[1]) ? { status: 0, stdout: 'active\n' } : { status: 3, stdout: 'inactive\n' };
        return { status: 1, stdout: '' };
    };
    const detect = (opts = {}) => mailfound.detectMail({ scanRoot: root, run: fakeRun(opts) });
    const mailCtx = (m, existing = {}) => ({ ...baseCtx(existing), mail: m });
    const ask = (ctx, answers = {}) => interview.runQuestions({ questions: buildQuestions(), ctx, answers: { ...goodAnswers, EMAIL_ENABLED: 'yes', ...answers }, unattended: true });

    test('nothing installed: it says so plainly, suggests nothing, and offers no and typing your own', async () => {
        const m = detect();
        expect(m.services).toEqual([]);
        expect(m.suggestion).toBeNull();
        expect(m.summary).toMatch(/No mail service was found on this server \(checked for Postfix, Exim, Sendmail, OpenSMTPD, nullmailer, msmtp and ssmtp, and for anything listening on ports 25, 465 or 587\)/);
        expect(m.summary).toMatch(/Type the address of your SMTP server, or answer no to email for now/);
        expect(m.summary).toMatch(/does not install a mail service/);
        const ctx = mailCtx(m);
        expect(buildQuestions().find((x) => x.id === 'EMAIL_ENABLED').explain({}, ctx)).toContain(m.summary);
        await expect(ask(ctx)).rejects.toThrow(/outgoing mail server/); // SMTP host is required: nothing is guessed
        expect((await ask(ctx, { EMAIL_ENABLED: 'no' })).EMAIL_ENABLED).toBe('no');
        const typed = await ask(ctx, { SMTP_HOST: 'smtp.example.org', SMTP_USER: 'u@example.org', SMTP_PASS: 'typed-pass-123' });
        expect(typed).toMatchObject({ SMTP_HOST: 'smtp.example.org', SMTP_CONNECTION: 'starttls', SMTP_PORT: '587', SMTP_AUTH: 'yes' });
    });

    test('a mail server listening on port 25 here: suggested as localhost:25, no user name, and said so', async () => {
        mk(path.join(root, 'usr/sbin/postfix'));
        mk(path.join(root, 'etc/postfix/main.cf'), 'relayhost = [relay.example.org]:587\n');
        const m = detect({ ss: SS25, active: ['postfix'] });
        expect(m.services).toEqual([{ id: 'postfix', name: 'Postfix', running: true, relay: { host: 'relay.example.org', port: '587', connection: 'starttls' } }]);
        expect(m.listeners).toEqual([{ port: 25, process: 'master' }]);
        expect(m.summary).toMatch(/Postfix \(running\), relays through relay\.example\.org:587/);
        expect(m.summary).toMatch(/port 25 \(master\)/);
        const ctx = mailCtx(m);
        const a = await ask(ctx, { FROM_EMAIL: 'noreply@example.org' });
        expect(a).toMatchObject({ SMTP_HOST: 'localhost', SMTP_CONNECTION: 'plain', SMTP_PORT: '25', SMTP_AUTH: 'no', SMTP_REJECT_UNAUTHORIZED: 'no' });
        expect(a.SMTP_USER).toBeUndefined();
        const values = interview.buildValues(a, ctx, interview.resolveSecrets(a, ctx, {}));
        expect(values).toMatchObject({ SMTP_HOST: 'localhost', SMTP_PORT: '25', SMTP_SECURE: 'false', SMTP_AUTH: 'false', SMTP_USER: '', SMTP_PASS: '', SMTP_REJECT_UNAUTHORIZED: 'false' });
        const host = buildQuestions().find((x) => x.id === 'SMTP_HOST');
        expect(host.explain({}, ctx)).toMatch(/Suggested because a mail server on this machine is listening on port 25 \("master"\)\./);
        expect(buildQuestions().find((x) => x.id === 'SMTP_AUTH').explain({}, ctx)).toMatch(/Suggested because/);
    });

    test('a listener on 587 or 465 is used when 25 is not listening, and needs a login', async () => {
        const on587 = detect({ ss: 'LISTEN 0 100 0.0.0.0:587 0.0.0.0:*\n' });
        expect(on587.suggestion).toMatchObject({ host: 'localhost', port: '587', connection: 'starttls', auth: 'yes' });
        const on465 = detect({ ss: 'LISTEN 0 100 [::]:465 [::]:*\n' });
        expect(on465.suggestion).toMatchObject({ port: '465', connection: 'ssl', auth: 'yes' });
        const both = detect({ ss: 'LISTEN 0 1 *:465 *:*\nLISTEN 0 1 *:25 *:*\n' });
        expect(both.suggestion.port).toBe('25');
        const v4v6 = detect({ ss: 'LISTEN 0 1 0.0.0.0:25 0.0.0.0:*\nLISTEN 0 1 [::]:25 [::]:*\n' });
        expect(v4v6.listeners).toHaveLength(1);
        expect(v4v6.summary).toMatch(/listening here: port 25\./);
    });

    test('installed but nothing listening: a relay it is configured for is suggested, with that said', async () => {
        mk(path.join(root, 'usr/bin/msmtp'));
        mk(path.join(root, 'etc/msmtprc'), 'defaults\nhost smtp.example.org\nport 465\ntls on\ntls_starttls off\nauth on\nuser mailer@example.org\npassword NeverRead-123\n');
        const m = detect();
        expect(JSON.stringify(m)).not.toContain('NeverRead-123');
        expect(m.suggestion).toMatchObject({ host: 'smtp.example.org', port: '465', connection: 'ssl', auth: 'yes', user: 'mailer@example.org' });
        const a = await ask(mailCtx(m), { SMTP_PASS: 'typed-pass-123' });
        expect(a).toMatchObject({ SMTP_HOST: 'smtp.example.org', SMTP_CONNECTION: 'ssl', SMTP_PORT: '465', SMTP_AUTH: 'yes', SMTP_USER: 'mailer@example.org', SMTP_REJECT_UNAUTHORIZED: 'yes' });
        expect(m.summary).toMatch(/msmtp, relays through smtp\.example\.org:465/);
    });

    test('installed but not running and no relay known: reported, nothing suggested', () => {
        mk(path.join(root, 'etc/postfix/main.cf'), 'relayhost =\n');
        mk(path.join(root, 'etc/exim4/update-exim4.conf.conf'), "dc_eximconfig_configtype='local'\n");
        const m = detect();
        expect(m.services.map((s) => s.name)).toEqual(['Postfix', 'Exim']);
        expect(m.suggestion).toBeNull();
        expect(m.summary).toMatch(/Mail services found on this server - installed: Postfix; Exim\./);
        expect(m.summary).toMatch(/nothing is suggested/);
    });

    test('the relay parsers read host, port, user and connection - never a password', () => {
        expect(mailfound.parsePostfixRelay('relayhost = [r.example.org]:587')).toEqual({ host: 'r.example.org', port: '587' });
        expect(mailfound.parsePostfixRelay('relayhost = r.example.org')).toEqual({ host: 'r.example.org', port: '25' });
        expect(mailfound.parsePostfixRelay('relayhost =\n')).toBeNull();
        expect(mailfound.parseEximSmarthost("dc_smarthost='smtp.example.org::587'")).toEqual({ host: 'smtp.example.org', port: '587' });
        expect(mailfound.parseSsmtp('mailhub=smtp.example.org:587\nUseSTARTTLS=YES\nAuthUser=u\nAuthPass=NeverRead-123\n'))
            .toEqual({ host: 'smtp.example.org', port: '587', connection: 'starttls', auth: 'yes', user: 'u' });
        const nm = mailfound.parseNullmailer('# c\nsmtp.example.org smtp --port=587 --starttls --user=u --pass=NeverRead-123\n');
        expect(nm).toEqual({ host: 'smtp.example.org', port: '587', connection: 'starttls', auth: 'yes', user: 'u' });
        expect(JSON.stringify([nm])).not.toContain('NeverRead');
    });

    test('this install\'s own existing mail settings win over anything detected', async () => {
        const m = detect({ ss: SS25 });
        const a = await ask(mailCtx(m, { SMTP_HOST: 'mine.example.org', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'me@example.org', SMTP_PASS: 'MinePass-12345' }));
        expect(a).toMatchObject({ SMTP_HOST: 'mine.example.org', SMTP_CONNECTION: 'starttls', SMTP_USER: 'me@example.org' });
        expect(buildQuestions().find((x) => x.id === 'SMTP_HOST').explain({}, mailCtx(m, { SMTP_HOST: 'mine.example.org' }))).not.toMatch(/Suggested because/);
    });

    test('no other installation is ever read: no .env, no unit file, no password question', async () => {
        mk(path.join(root, 'other/App_backend/src/core/index.js'));
        mk(path.join(root, 'other/App_backend/.env'), 'SMTP_HOST=leak.example.org\nSMTP_PASS=Sup3rSecret-pass\nBACKEND_PORT=5003\n');
        mk(path.join(root, 'etc/systemd/system/other.service'), `[Service]\nWorkingDirectory=${path.join(root, 'other/App_backend')}\n`);
        const spy = jest.spyOn(fs, 'readFileSync');
        try {
            const m = detect({ ss: SS25 });
            ports.collectTakenPorts({ scanRoot: root, run: fakeRun({ ss: SS25 }) });
            const read = spy.mock.calls.map((c) => String(c[0]));
            expect(read.filter((p) => /\.env$/.test(p) || p.includes('systemd/system') || p.includes('App_backend'))).toEqual([]);
            expect(JSON.stringify(m)).not.toMatch(/leak\.example|Sup3rSecret/);
        } finally {
            spy.mockRestore();
        }
        const ids = buildQuestions().map((q) => q.id);
        expect(ids).not.toContain('SMTP_PASS_REUSE');
        expect(ids).not.toContain('MAIL_SOURCE');
        expect(typeof ports.findOtherDeployments).toBe('undefined');
    });

    test('ss missing: said so in the question, nothing guessed', () => {
        const m = mailfound.detectMail({ scanRoot: root, run: () => ({ status: 1, stdout: '' }) });
        expect(m.notes.join(' ')).toMatch(/Could not run "ss"/);
        expect(m.suggestion).toBeNull();
    });
});

describe('real runs look at the real /etc, not a folder relative to the current directory', () => {
    // The bug that hid everything: with no scan root (every real run) paths were built as "etc/...",
    // relative to wherever the installer happened to run, so nothing was ever found.
    let cwdBefore;
    let decoy;
    beforeEach(() => {
        cwdBefore = process.cwd();
        decoy = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-decoy-'));
        fs.mkdirSync(path.join(decoy, 'etc/apache2/sites-enabled'), { recursive: true });
        fs.writeFileSync(path.join(decoy, 'etc/apache2/sites-enabled/decoy.conf'), 'ProxyPass /d http://127.0.0.1:5999/d\n');
        fs.mkdirSync(path.join(decoy, 'etc/postfix'), { recursive: true });
        fs.writeFileSync(path.join(decoy, 'etc/postfix/main.cf'), 'relayhost = decoy-relay.example.org\n');
        fs.mkdirSync(path.join(decoy, 'usr/sbin'), { recursive: true });
        fs.writeFileSync(path.join(decoy, 'usr/sbin/postfix'), '');
        process.chdir(decoy);
    });
    afterEach(() => { process.chdir(cwdBefore); fs.rmSync(decoy, { recursive: true, force: true }); });

    const quiet = () => ({ status: 1, stdout: '' });

    test('an empty or missing scan root means /, never the current folder', () => {
        expect(ports.etcPath('', 'etc/apache2')).toBe('/etc/apache2');
        expect(ports.etcPath(undefined, 'etc/postfix/main.cf')).toBe('/etc/postfix/main.cf');
        expect(ports.etcPath('/tmp/x', 'etc/a')).toBe('/tmp/x/etc/a');
    });

    test('with no scan root, a decoy tree in the current folder is not used', () => {
        expect(ports.collectTakenPorts({ run: quiet }).entries.some((e) => e.port === 5999)).toBe(false);
        expect(ports.collectTakenPorts({ scanRoot: '', run: quiet }).entries.some((e) => e.port === 5999)).toBe(false);
        expect(JSON.stringify(mailfound.detectMail({ run: quiet }).services)).not.toContain('decoy-relay');
        expect(mailfound.detectMail({ scanRoot: '', run: quiet }).services.some((s) => s.relay && s.relay.host === 'decoy-relay.example.org')).toBe(false);
    });

    test('the same tree is used when it is passed as the scan root', () => {
        expect(ports.collectTakenPorts({ scanRoot: decoy, run: quiet }).entries.some((e) => e.port === 5999)).toBe(true);
        const m = mailfound.detectMail({ scanRoot: decoy, run: quiet });
        expect(m.services.map((s) => s.name)).toEqual(['Postfix']);
        expect(m.suggestion).toMatchObject({ host: 'decoy-relay.example.org', port: '25' });
    });
});

describe('names and paths that must differ between installs on one machine', () => {
    let root;
    const CHECKOUT = '/srv/MFF-core-EAST';
    const mk = (p, text = '') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-sys-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    const system = () => sysn.collectSystem({ scanRoot: root, root: CHECKOUT });
    const ctx = (over = {}) => ({ ...baseCtx(over.existing || {}, over.prev || {}), folder: 'MFF-core-EAST', system: system() });
    const ask = (c, answers = {}) => interview.runQuestions({ questions: buildQuestions(), ctx: c, answers: { ...goodAnswers, PUBLIC_URL_PATH: undefined, ...answers }, unattended: true });
    const q = (id) => buildQuestions().find((x) => x.id === id);

    test('the service name is built from the folder, keeping its spelling', async () => {
        expect(sysn.serviceBase('MFF-core-EAST')).toBe('MFF-core-EAST-backend');
        expect(sysn.serviceBase('my folder.v2')).toBe('my-folder-v2-backend');
        expect(sysn.serviceBase('')).toBe('mff-core-backend');
        const a = await ask(ctx());
        expect(a.SERVICE_NAME).toBe('MFF-core-EAST-backend');
        expect(q('SERVICE_NAME').explain({}, ctx())).toMatch(/built from the folder this installation lives in \("MFF-core-EAST"\)/);
    });

    test('a service or Apache file of that name that is not this install\'s is skipped, warned about and refused', async () => {
        mk(path.join(root, 'etc/systemd/system/MFF-core-EAST-backend.service'), '[Service]\nWorkingDirectory=/srv/other/App_backend\n');
        const c = ctx();
        expect((await ask(c)).SERVICE_NAME).toBe('MFF-core-EAST-backend-2');
        expect(q('SERVICE_NAME').explain({}, c)).toMatch(/already exists \(.*MFF-core-EAST-backend\.service\) and does not belong to this installation\. So "MFF-core-EAST-backend-2" is suggested/);
        await expect(ask(c, { SERVICE_NAME: 'MFF-core-EAST-backend' })).rejects.toThrow(/service called "MFF-core-EAST-backend" already exists/);
        mk(path.join(root, 'etc/apache2/conf-available/MFF-core-EAST-backend-2-web.conf'), 'Alias /x /elsewhere\n');
        expect((await ask(ctx())).SERVICE_NAME).toBe('MFF-core-EAST-backend-3');
        await expect(ask(ctx(), { SERVICE_NAME: 'MFF-core-EAST-backend-2' })).rejects.toThrow(/Apache configuration file called "MFF-core-EAST-backend-2-web\.conf" already exists/);
    });

    test('this install\'s own unit and Apache file (a re-run) count as free', async () => {
        mk(path.join(root, 'etc/systemd/system/MFF-core-EAST-backend.service'), `[Service]\nWorkingDirectory=${CHECKOUT}/App_backend\n`);
        mk(path.join(root, 'etc/apache2/conf-available/MFF-core-EAST-backend-web.conf'), `Alias /MFF-core-EAST ${CHECKOUT}/App_frontend/build\n`);
        mk(path.join(root, 'etc/apache2/conf-enabled/MFF-core-EAST-backend-web.conf'), `# Generated by scripts/install.sh for "x".\nProxyPass /MFF-core-EAST-api http://127.0.0.1:5000/x\nAlias /MFF-core-EAST ${CHECKOUT}/App_frontend/build\n`);
        expect((await ask(ctx())).SERVICE_NAME).toBe('MFF-core-EAST-backend');
        const a = await ask(ctx(), { SERVICE_NAME: 'MFF-core-EAST-backend', PUBLIC_URL_PATH: '/MFF-core-EAST', API_BASE_PATH: '/MFF-core-EAST-api' });
        expect(a).toMatchObject({ SERVICE_NAME: 'MFF-core-EAST-backend', PUBLIC_URL_PATH: '/MFF-core-EAST', API_BASE_PATH: '/MFF-core-EAST-api' });
        expect(sysn.rootIsFree(system())).toBe(true); // its own installer file does not count against the root
    });

    test('a clean machine: the root and /api are suggested', async () => {
        const a = await ask(ctx());
        expect(a).toMatchObject({ PUBLIC_URL_PATH: '/', API_BASE_PATH: '/api' });
    });

    test('the root is taken by an Alias at /: a sub-folder named after the folder is suggested, with the reason', async () => {
        mk(path.join(root, 'etc/apache2/sites-enabled/site.conf'), 'Alias / /var/www/other/\n');
        const a = await ask(ctx());
        expect(a).toMatchObject({ PUBLIC_URL_PATH: '/MFF-core-EAST', API_BASE_PATH: '/MFF-core-EAST-api' });
        expect(q('PUBLIC_URL_PATH').explain({}, ctx())).toMatch(/root of this address is already taken on this machine \(Apache \(sites-enabled\/site\.conf: Alias \/\)\), so a sub-folder named after this installation's folder is suggested/);
    });

    test('another installer-made Apache config on the machine also moves the suggestion to a sub-folder', async () => {
        mk(path.join(root, 'etc/apache2/conf-enabled/other-web.conf'), '# Generated by scripts/install.sh for "other".\nProxyPass /api http://127.0.0.1:5000/api\nAlias / /srv/other/App_frontend/build/\n');
        const a = await ask(ctx());
        expect(a.PUBLIC_URL_PATH).toBe('/MFF-core-EAST');
        expect(a.API_BASE_PATH).toBe('/MFF-core-EAST-api');
    });

    test('another copy of this app served by Apache (an Alias to .../App_frontend/build, hand-made or not) also moves the suggestion to a sub-folder', async () => {
        mk(path.join(root, 'etc/apache2/sites-enabled/site.conf'), 'ProxyPass /mff-api http://127.0.0.1:5000/mff-api\nAlias /MFF-cloud /srv/other/App_frontend/build\n');
        const a = await ask(ctx());
        expect(a).toMatchObject({ PUBLIC_URL_PATH: '/MFF-core-EAST', API_BASE_PATH: '/MFF-core-EAST-api' });
        expect(q('PUBLIC_URL_PATH').explain({}, ctx())).toMatch(/another copy of this app is already served by Apache \(sites-enabled\/site\.conf\)/);
    });

    test('a taken API path is skipped, and a taken path typed by hand is refused with who holds it', async () => {
        mk(path.join(root, 'etc/apache2/conf-enabled/b.conf'), 'ProxyPass /api http://127.0.0.1:5000/api\nProxyPass /MFF-core-EAST-api http://127.0.0.1:5001/x\n');
        const a = await ask(ctx());
        expect(a).toMatchObject({ PUBLIC_URL_PATH: '/', API_BASE_PATH: '/MFF-core-EAST-api-2' });
        await expect(ask(ctx(), { PUBLIC_URL_PATH: '/', API_BASE_PATH: '/api' })).rejects.toThrow(/The path \/api is already used by Apache \(conf-enabled\/b\.conf: ProxyPass \/api\)/);
        await expect(ask(ctx(), { PUBLIC_URL_PATH: '/MFF-core-EAST-api' })).rejects.toThrow(/already used by Apache/);
    });

    test('paths and unit names are read from Apache and systemd files only, never an .env', () => {
        mk(path.join(root, 'etc/apache2/sites-enabled/x.conf'), 'Alias /x /y\n');
        mk(path.join(root, 'etc/systemd/system/x.service'), '[Service]\nWorkingDirectory=/srv/x/App_backend\n');
        mk(path.join(root, 'srv/x/App_backend/.env'), 'SMTP_PASS=Sup3rSecret-pass\n');
        const spy = jest.spyOn(fs, 'readFileSync');
        try {
            system();
            expect(spy.mock.calls.map((c) => String(c[0])).filter((p) => /\.env$/.test(p))).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    });

    test('parsers: Alias, ScriptAlias and ProxyPass paths, not comments or regex forms', () => {
        expect(sysn.parseApachePaths('Alias /a /x\n  ScriptAlias /cgi-bin/ /y\n# Alias /off /z\nProxyPass /api/ http://h/\nAliasMatch ^/m /w\nProxyPassReverse /api http://h/\n').map((p) => p.path))
            .toEqual(['/a', '/cgi-bin', '/api']);
        expect(sysn.normalizePath('/MFF-cloud/')).toBe('/MFF-cloud');
        expect(sysn.normalizePath('/')).toBe('/');
    });
});

describe('answers are saved (never secrets) and offered as the defaults next time, dry runs included', () => {
    const { spawnSync } = require('child_process');
    const configure = path.join(dir, 'configure.js');
    let tmp;
    beforeEach(() => {
        tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-saved-'));
        fs.mkdirSync(path.join(tmp, 'App_backend'), { recursive: true });
    });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const savedFile = () => path.join(tmp, 'App_backend', '.install-answers');
    const run = (answersText, extra = []) => {
        const answersPath = path.join(tmp, 'answers.env');
        fs.writeFileSync(answersPath, answersText);
        fs.writeFileSync(path.join(tmp, 'servers.json'), JSON.stringify({ databases: [], users: [] }));
        return spawnSync(process.execPath, [configure, 'interview', '--root', tmp, '--unattended', '--scan-root', tmp,
            '--server-names', path.join(tmp, 'servers.json'), '--state-file', path.join(tmp, 'state'), '--answers', answersPath, ...extra], { encoding: 'utf8' });
    };

    test('answers-file writer quotes what a bare value would break, and it reads back the same', () => {
        const text = env.formatAnswersFile({ A: 'plain', B: 'has #hash', C: '', D: 'say "hi" #x', E: '/MFF-cloud' }, 'one\ntwo');
        expect(text.startsWith('# one\n# two\n\n')).toBe(true);
        const file = path.join(os.tmpdir(), `mff-af-${process.pid}.env`);
        fs.writeFileSync(file, text);
        try { expect(env.parseAnswersFile(file)).toEqual({ A: 'plain', B: 'has #hash', C: '', D: 'say "hi" #x', E: '/MFF-cloud' }); } finally { fs.rmSync(file); }
    });

    test('a dry run saves every non-secret answer and no secret', () => {
        const r = run('PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nEMAIL_ENABLED=yes\nSMTP_HOST=smtp.example.org\nSMTP_AUTH=yes\nSMTP_USER=u@example.org\nSMTP_PASS=TopSecretMail1\nFROM_EMAIL=a@example.org\nSYSTEM_EMAIL=b@example.org\nMAIL_ADMIN_EMAIL=c@example.org\nDB_PASSWORD=TopSecretDb1234\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n', ['--dry-run']);
        expect(r.status).toBe(0);
        const text = fs.readFileSync(savedFile(), 'utf8');
        const saved = env.parseAnswersFile(savedFile());
        expect(saved).toMatchObject({ PUBLIC_ORIGIN: 'https://one.example.org', PUBLIC_URL_PATH: '/one', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'u@example.org', DB_NAME: expect.any(String), SERVICE_NAME: expect.any(String) });
        expect(text).not.toMatch(/TopSecret/);
        for (const k of ['DB_PASSWORD', 'SMTP_PASS', 'ADMIN_PASSWORD', 'DATA_ENCRYPTION_KEY', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET']) expect(saved).not.toHaveProperty(k);
        expect(fs.statSync(savedFile()).mode & 0o777).toBe(0o600);
        expect(fs.existsSync(path.join(tmp, 'App_backend', '.env'))).toBe(false); // the dry run still wrote no settings file
    });

    test('the next run offers the saved answers as defaults; the answers file still wins; a stale one is ignored', async () => {
        run('PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nAPP_NAME=Saved Name\nEMAIL_ENABLED=no\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n', ['--dry-run']);
        const saved = env.parseAnswersFile(savedFile());
        const ctx = baseCtx();
        const again = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: {}, unattended: true, saved });
        expect(again).toMatchObject({ PUBLIC_ORIGIN: 'https://one.example.org', PUBLIC_URL_PATH: '/one', APP_NAME: 'Saved Name' });
        const over = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: { APP_NAME: 'Typed Now' }, unattended: true, saved });
        expect(over.APP_NAME).toBe('Typed Now');
        // a saved value that is no longer valid falls back to the suggestion instead of failing the run
        const bad = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: {}, unattended: true, saved: { ...saved, PUBLIC_URL_PATH: 'not a path' } });
        expect(bad.PUBLIC_URL_PATH).not.toBe('not a path');
        // run through the real command: saved is used, and ignored once .env is newer
        const out = run('SUPERUSER_ENABLED=no\n', ['--dry-run']);
        expect(out.stdout).toMatch(/\/one/);
        const envPath = path.join(tmp, 'App_backend', '.env');
        fs.writeFileSync(envPath, 'PUBLIC_URL_PATH=/changed-by-hand\n');
        fs.utimesSync(savedFile(), new Date(Date.now() - 60000), new Date(Date.now() - 60000));
        const stale = run('SUPERUSER_ENABLED=no\n', ['--dry-run']);
        expect(stale.stdout).not.toMatch(/Saved Name/);
    });

    test('saving never stops an install: an unwritable folder is ignored', () => {
        fs.mkdirSync(savedFile()); // a directory where the file should go
        const r = run('PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nEMAIL_ENABLED=no\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n', ['--dry-run']);
        expect(r.status).toBe(0);
    });

    test('a newly generated encryption key is warned about once, nothing waits for a typed confirmation, and the summary repeats it', () => {
        const answers = 'PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nEMAIL_ENABLED=no\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n';
        const first = run(answers);
        expect(first.status).toBe(0);
        expect(first.stdout.replace(/\s+/g, ' ')).toMatch(/new data encryption key was generated and stored in .*\.env/);
        expect(first.stdout).not.toMatch(/Type "saved"/);
        const keyLine = fs.readFileSync(path.join(tmp, 'App_backend', '.env'), 'utf8').match(/^DATA_ENCRYPTION_KEY=(.+)$/m)[1];
        expect(first.stdout).not.toContain(keyLine.replace(/^"|"$/g, '')); // the key itself is not echoed to the terminal
        expect(fs.readFileSync(path.join(tmp, 'state'), 'utf8')).toMatch(/NEW_ENCRYPTION_KEY='yes'/);
        // a re-run keeps the key: no warning, and the summary does not claim a new one
        const again = run(answers);
        expect(again.stdout.replace(/\s+/g, ' ')).not.toMatch(/new data encryption key/);
        expect(fs.readFileSync(path.join(tmp, 'state'), 'utf8')).toMatch(/NEW_ENCRYPTION_KEY='no'/);
        // a dry run never claims one either
        fs.rmSync(path.join(tmp, 'App_backend', '.env'));
        run(answers, ['--dry-run']);
        expect(fs.readFileSync(path.join(tmp, 'state'), 'utf8')).toMatch(/NEW_ENCRYPTION_KEY='no'/);
    });

    test('the installer source asks for no confirmation about the key', () => {
        expect(fs.readFileSync(configure, 'utf8')).not.toMatch(/Type "saved"|once you have copied/);
    });

    describe('known answers are reviewed once ("Use these settings?"), not asked again', () => {
        const base = 'PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nEMAIL_ENABLED=no\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n';
        const talk = (input, extra = []) => {
            fs.writeFileSync(path.join(tmp, 'servers.json'), JSON.stringify({ databases: [], users: [] }));
            return spawnSync(process.execPath, [configure, 'interview', '--root', tmp, '--scan-root', tmp,
                '--server-names', path.join(tmp, 'servers.json'), '--state-file', path.join(tmp, 'state'), ...extra], { encoding: 'utf8', input });
        };
        const questionsAsked = (out) => (out.match(/^ {2}\? /gm) || []).length;

        test('saved answers: one question, yes goes straight on, nothing is asked again and no second confirmation', () => {
            run(base, ['--dry-run']); // first (dry) run saves the answers
            const r = talk('\n', ['--dry-run']);
            expect(r.status).toBe(0);
            expect(r.stdout).toMatch(/Settings already known/);
            expect(r.stdout).toMatch(/Use these settings\? \[Y\/n\]/);
            expect(r.stdout).toMatch(/https:\/\/one\.example\.org\/one/);
            expect(questionsAsked(r.stdout)).toBe(0);
            expect(r.stdout).not.toMatch(/Write these settings and continue/);
            expect(r.stdout).toMatch(/would write/);
        });

        test('answering no goes through every question, with the known values as the defaults', () => {
            run(base, ['--dry-run']);
            const r = talk('n\n' + '\n'.repeat(80), ['--dry-run']);
            expect(r.stdout).toMatch(/Going through every question/);
            expect(questionsAsked(r.stdout)).toBeGreaterThan(8);
            expect(r.stdout).toMatch(/Enter = https:\/\/one\.example\.org/);
            expect(r.stdout).toMatch(/Write these settings and continue/);
        });

        test('a partly saved file: yes, then only the questions with no known answer are asked', () => {
            fs.writeFileSync(savedFile(), 'PUBLIC_ORIGIN=https://one.example.org\nPUBLIC_URL_PATH=/one\nEMAIL_ENABLED=no\nSUPERUSER_ENABLED=no\nDEPLOYMENT_MODE=standard\n');
            const r = talk('\n' + '\n'.repeat(80), ['--dry-run']);
            expect(r.stdout).toMatch(/have no known answer yet/);
            const asked = questionsAsked(r.stdout);
            expect(asked).toBeGreaterThan(0);
            expect(asked).toBeLessThan(buildQuestions().length - 4);
            expect(r.stdout).not.toMatch(/Should the app live at the root/); // a known answer is not asked again
        });

        test('a finished .env with no saved answers is reviewed the same way; the untouched example file is not', () => {
            const done = run(base); // a real (non-dry) unattended run writes .env
            expect(done.status).toBe(0);
            fs.rmSync(savedFile());
            const r = talk('\n');
            expect(r.stdout).toMatch(/Use these settings\? \[Y\/n\]/);
            expect(questionsAsked(r.stdout)).toBe(0);
            expect(r.status).toBe(0);
            // the example file copied as it is (placeholder values): the full list of questions
            fs.rmSync(savedFile(), { force: true });
            fs.copyFileSync(path.join(__dirname, '..', '.env.example'), path.join(tmp, 'App_backend', '.env'));
            const plain = talk('\n'.repeat(5));
            expect(plain.stdout).not.toMatch(/Use these settings/);
        });
    });
});

describe('create-admin-user.js: details from flags or questions, validated, nothing written before the password is confirmed', () => {
    const { spawnSync } = require('child_process');
    const script = path.join(__dirname, '..', 'install', 'create-admin-user.js');
    const cau = require(script);
    const fakeIo = (lines) => {
        const out = [];
        const next = () => { if (!lines.length) throw new Error('ran out of scripted input'); return lines.shift(); };
        return { out, say: (t) => out.push(t), ask: async (p) => { out.push(p); return next(); }, askSecret: async (p) => { out.push(p); return next(); } };
    };

    test('flags are read, in both "--x value" and "--x=value" form; unknown or empty ones are refused', () => {
        expect(cau.parseArgs(['--username', 'ada', '--first-name=Ada', '--last-name', 'L', '--email', 'a@example.org', '--role', 'administrator']))
            .toEqual({ username: 'ada', firstName: 'Ada', lastName: 'L', email: 'a@example.org', role: 'administrator' });
        expect(cau.parseArgs(['--help'])).toEqual({ help: true });
        expect(() => cau.parseArgs(['--password', 'x'])).toThrow(/Unknown option/);
        expect(() => cau.parseArgs(['--email'])).toThrow(/needs a value/);
        expect(() => cau.parseArgs(['--email', '--role', 'x'])).toThrow(/needs a value/);
    });

    test('everything given as flags: only the password is asked, hidden and typed twice', async () => {
        const io = fakeIo(['Long-enough-pw-1', 'Long-enough-pw-1']);
        const d = await cau.collectDetails(io, { username: 'ada', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.org', role: 'administrator' }, v);
        expect(d).toEqual({ username: 'ada', firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.org', role: 'administrator', password: 'Long-enough-pw-1' });
        expect(io.out.filter((x) => /^(Password|Repeat password): /.test(x)).length).toBe(2);
        expect(io.out.join('\n')).not.toMatch(/Username:|Email:/);
    });

    test('a missing field is asked; a mistyped email (a " instead of @) is refused and asked again', async () => {
        const io = fakeIo(['ada@example.org'.replace('@', '"'), 'ada@example.org', '', 'pw', 'other', 'pw', 'pw']);
        const d = await cau.collectDetails(io, { username: 'ada', firstName: 'Ada', lastName: 'L', role: 'administrator' }, v);
        expect(d.email).toBe('ada@example.org');
        expect(io.out.filter((x) => x.startsWith('  ! ')).length).toBe(3); // bad email, empty password, mismatched confirmation
        expect(d.password).toBe('pw');
        expect(io.out).toEqual(expect.arrayContaining(['Password: ', 'Repeat password: ']));
    });

    test('a wrong value given as a flag is refused outright, with nothing created', async () => {
        await expect(cau.collectDetails(fakeIo([]), { username: 'ada', firstName: 'A', lastName: 'L', email: 'ada"example.org', role: 'administrator' }, v)).rejects.toThrow(/Email/);
        await expect(cau.collectDetails(fakeIo([]), { username: 'ada', firstName: 'A', lastName: 'L', email: 'ada@example.org', role: 'boss' }, v)).rejects.toThrow(/Role/);
    });

    test('the command itself: --help and bad flags exit before anything else, a bad email flag stops before the database', () => {
        const help = spawnSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
        expect(help.status).toBe(0);
        expect(help.stdout).toMatch(/--first-name/);
        const bad = spawnSync(process.execPath, [script, '--nope'], { encoding: 'utf8' });
        expect(bad.status).toBe(64);
        const mail = spawnSync(process.execPath, [script, '--username', 'ada', '--first-name', 'A', '--last-name', 'L', '--email', 'ada"example.org', '--role', 'administrator'], { encoding: 'utf8', input: '' });
        expect(mail.status).toBe(1);
        expect(mail.stderr).toMatch(/Email.*\n?.*Nothing was created/s);
    });
});

describe('the admin password: any non-empty one, and the hidden prompts show their label', () => {
    const { PassThrough } = require('stream');
    const { Prompter } = require(path.join(dir, 'prompt'));

    test('only an empty password is refused', () => {
        expect(v.validateAdminPassword('a')).toBeNull();
        expect(v.validateAdminPassword('simple')).toBeNull();
        expect(v.validateAdminPassword('With spaces and ünïcode 12')).toBeNull();
        expect(v.validateAdminPassword('')).toMatch(/empty/);
    });

    test('on a real terminal the label is printed and stays, what is typed is not echoed', async () => {
        const input = new PassThrough(); input.isTTY = true; input.setRawMode = () => {};
        const output = new PassThrough(); output.isTTY = true; output.columns = 80;
        let shown = '';
        output.on('data', (d) => { shown += d.toString(); });
        const io = new Prompter({ input, output });
        const pending = io.askSecret('Password: ');
        await new Promise((r) => setImmediate(r));
        input.write('hunter2\r');
        const got = await pending;
        io.close();
        expect(got).toBe('hunter2');
        expect(shown).toMatch(/Password: /);
        expect(shown).not.toMatch(/hunter2/);
        // the label must be the last thing drawn on the line: nothing may clear the line after it (that is how it vanished)
        const clearAt = Math.max(shown.lastIndexOf('\x1b[0J'), shown.lastIndexOf('\x1b[2K'));
        expect(shown.indexOf('Password: ', clearAt < 0 ? 0 : clearAt)).toBeGreaterThanOrEqual(0);
    });
});
