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
            ctx.mail = { candidates: [{ id: 'cand1', kind: 'mff', label: 'the email settings of another MFF-core deployment (a.service in /x)', short: 'a.service',
                values: { SMTP_HOST: 'smtp.example.org', SMTP_PORT: '587', SMTP_USER: 'u', FROM_EMAIL: 'f@example.org' }, secret: { SMTP_PASS: 'p' } },
            { id: 'cand2', kind: 'postfix', label: 'the Postfix relay', short: 'Postfix', values: { SMTP_HOST: 'relay.example.org', SMTP_PORT: '25' }, secret: {} }] };
            const ans = { DB_NAME: 'mff_core_east', EMAIL_ENABLED: 'yes', MAIL_SOURCE: 'cand1', SMTP_HOST: 'smtp.example.org', SMTP_USER: 'u', SMTP_CONNECTION: 'starttls', SMTP_AUTH: 'yes' };
            const dyn = (k) => (typeof q[k] === 'function' ? q[k](ans, ctx) : q[k]);
            const text = [dyn('title'), dyn('explain'), ...(dyn('choices') || []).map((c) => c.label)].join(' ');
            // Allowed in explanations: none of the .env-style names. (Words like HTTP/CORS/URL are fine.)
            const hit = names.exec(text);
            expect({ id: q.id, hit: hit && hit[0] }).toEqual({ id: q.id, hit: null });
        }
    });
});

describe('administrator questions', () => {
    const admin = { ADMIN_USERNAME: 'root_admin', ADMIN_FIRST_NAME: 'A', ADMIN_LAST_NAME: 'B', ADMIN_EMAIL: 'a@example.org', ADMIN_ROLE: 'administrator', ADMIN_PASSWORD: 'a-long-password-1' };

    test('unattended answers are validated and returned', async () => {
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, answers: admin, unattended: true });
        expect(a).toMatchObject({ ADMIN_USERNAME: 'root_admin', ADMIN_ROLE: 'administrator', ADMIN_PASSWORD: 'a-long-password-1' });
        expect(a.ADD_ADMIN).toBeUndefined();
    });

    test('a short password is refused', async () => {
        await expect(interview.runQuestions({
            questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, answers: { ...admin, ADMIN_PASSWORD: 'short' }, unattended: true
        })).rejects.toThrow(/at least 12/);
    });

    test('existing accounts: answering no skips every other question', async () => {
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 3 }, answers: {}, unattended: true });
        expect(a.ADD_ADMIN).toBe('no');
        expect(a.ADMIN_USERNAME).toBeUndefined();
    });

    test('interactive: password must be typed twice identically', async () => {
        const lines = ['admin', 'Alex', 'Smith', 'alex@example.org', '', 'long-enough-pass-1', 'different-pass-123', 'long-enough-pass-1', 'long-enough-pass-1'];
        const io = { out: [], say() {}, ask: async () => lines.shift(), askSecret: async () => lines.shift() };
        const a = await interview.runQuestions({ questions: ADMIN_QUESTIONS, ctx: { userCount: 0 }, io, answers: {}, unattended: false });
        expect(a.ADMIN_PASSWORD).toBe('long-enough-pass-1');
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
        for (const [name, port] of [['other', 5003], ['own', 5004]]) {
            mk(path.join(root, name, 'App_backend/src/core/index.js'), '');
            mk(path.join(root, name, 'App_backend/.env'), `DB_PASSWORD=secret\nBACKEND_PORT=${port}\n`);
            mk(path.join(root, 'etc/systemd/system', `${name}.service`), `[Service]\nWorkingDirectory=${path.join(root, name, 'App_backend')}\n`);
        }
    });
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    const collect = (extra = {}) => ports.collectTakenPorts({ scanRoot: root, ownDir: path.join(root, 'own', 'App_backend'), run: fakeRun, ...extra });

    test('parsers read ss output and only real localhost ProxyPass targets', () => {
        expect(ports.parseSsListening(SS).map((x) => x.port)).toEqual([3306, 5000, 80, 5006]);
        expect(ports.parseSsListening(SS)[1].process).toBe('node');
        expect(ports.parseApachePorts('ProxyPass / http://localhost:5001/\n  # ProxyPass / http://localhost:5002/\nProxyPass / http://example.org:5003/')).toEqual([5001]);
    });

    test('collects listening, Apache and other-deployment ports; the own unit is left out', () => {
        const map = ports.takenMap(collect());
        expect([...map.keys()].sort((x, y) => x - y)).toEqual([80, 3306, 5000, 5001, 5002, 5003, 5006]);
        expect(map.get(5000).join()).toMatch(/node/);
        expect(map.get(5001).join()).toMatch(/Apache \(sites-enabled\/a\.conf\)/);
        expect(map.get(5002).join()).toMatch(/conf-enabled\/b\.conf/);
        expect(map.get(5003).join()).toMatch(/another MFF-core deployment \(other\.service/);
        expect(map.has(5004)).toBe(false);
    });

    test('the current port of this install counts as free on a re-run', () => {
        expect(ports.takenMap(collect({ ownPort: '5000' })).has(5000)).toBe(false);
    });

    test('the suggested default is the next free port up from 5000', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        expect(ports.nextFreePort(ctx.ports)).toBe(5004);
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        expect(a.BACKEND_PORT).toBe('5004');
    });

    test('a re-run keeps its own port as the default even though it is listening', async () => {
        const ctx = { ...baseCtx({ BACKEND_PORT: '5000' }), ports: collect({ ownPort: '5000' }) };
        const a = await interview.runQuestions({ questions: buildQuestions(), ctx, answers: goodAnswers, unattended: true });
        expect(a.BACKEND_PORT).toBe('5000');
    });

    test('a taken port in an answers file is refused with who has it', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        await expect(interview.runQuestions({ questions: buildQuestions(), ctx, answers: { ...goodAnswers, BACKEND_PORT: '5003' }, unattended: true }))
            .rejects.toThrow(/Port 5003 is already taken \(used by another MFF-core deployment.*Choose another - 5004 is free/);
    });

    test('the question lists the taken ports and by what; a taken answer is warned about and asked again', async () => {
        const ctx = { ...baseCtx(), ports: collect() };
        const q = buildQuestions().filter((x) => x.id === 'BACKEND_PORT');
        const out = [];
        const lines = ['5000', '5004'];
        const io = { out, say: (t) => out.push(t), ask: async (p) => { out.push(p); return lines.shift(); }, askSecret: async () => '' };
        const a = await interview.runQuestions({ questions: q, ctx, io, answers: {}, unattended: false });
        expect(a.BACKEND_PORT).toBe('5004');
        const shown = out.join('\n').replace(/\s+/g, ' ');
        expect(shown).toMatch(/The usual port 5000 is already taken/);
        expect(shown).toMatch(/5000: in use right now by "node"/);
        expect(shown).toMatch(/5003: used by another MFF-core deployment/);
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

describe('email settings found on the server are suggested', () => {
    const MFF_ENV = (host, extra = '') => `SMTP_HOST=${host}\nSMTP_PORT=465\nSMTP_SECURE=true\nSMTP_AUTH=true\nSMTP_USER=mailer@example.org\nSMTP_PASS=Sup3rSecret-pass\nFROM_EMAIL=noreply@example.org\nSYSTEM_EMAIL=help@example.org\nMAIL_ADMIN_EMAIL=boss@example.org\nSMTP_REJECT_UNAUTHORIZED=false\nJWT_ACCESS_SECRET=zzz-do-not-copy\n${extra}`;
    let root;
    const mk = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
    const deployment = (name, envText) => {
        mk(path.join(root, name, 'App_backend/src/core/index.js'), '');
        mk(path.join(root, name, 'App_backend/.env'), envText);
        mk(path.join(root, 'etc/systemd/system', `${name}.service`), `[Service]\nWorkingDirectory=${path.join(root, name, 'App_backend')}\n`);
    };
    beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-mail-')); });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    const mailCtx = (over = {}) => ({ ...baseCtx(over.existing || {}), mail: mailfound.collectMailSettings({ scanRoot: root, ownDir: path.join(root, 'own', 'App_backend') }), unattended: over.unattended !== false });
    const ask = (ctx, answers = {}) => interview.runQuestions({ questions: buildQuestions(), ctx, answers: { ...goodAnswers, EMAIL_ENABLED: 'yes', ...answers }, unattended: true });

    test('reads only the mail keys of another deployment, and Postfix relayhost', () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        mk(path.join(root, 'etc/postfix/main.cf'), 'myhostname = x\nrelayhost = [relay.example.org]:587\n');
        const { candidates } = mailfound.collectMailSettings({ scanRoot: root, ownDir: '' });
        expect(candidates.map((c) => c.kind)).toEqual(['mff', 'postfix']);
        expect(Object.keys(candidates[0].values).sort()).toEqual(['FROM_EMAIL', 'MAIL_ADMIN_EMAIL', 'SMTP_AUTH', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_REJECT_UNAUTHORIZED', 'SMTP_SECURE', 'SMTP_USER', 'SYSTEM_EMAIL']);
        expect(JSON.stringify(candidates.map((c) => c.values))).not.toMatch(/Sup3rSecret|zzz-do-not-copy/);
        expect(candidates[0].secret.SMTP_PASS).toBe('Sup3rSecret-pass');
        expect(candidates[1].values).toEqual({ SMTP_HOST: 'relay.example.org', SMTP_PORT: '587', SMTP_SECURE: 'false' });
        expect(mailfound.parsePostfixRelay('relayhost =\n')).toBeNull();
        expect(mailfound.parsePostfixRelay('relayhost = mail.example.org')).toEqual({ host: 'mail.example.org', port: '25' });
    });

    test('a deployment with no real SMTP host, or the own install, is not offered', () => {
        deployment('blank', 'SMTP_HOST=\nBACKEND_PORT=5000\n');
        deployment('placeholder', 'SMTP_HOST=smtp.example.com\n');
        deployment('own', MFF_ENV('smtp.example.org'));
        expect(mailfound.collectMailSettings({ scanRoot: root, ownDir: path.join(root, 'own', 'App_backend') }).candidates).toEqual([]);
    });

    test('one found setup is suggested for every email question, with its source named', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        const ctx = mailCtx();
        const a = await ask(ctx, { SMTP_PASS_REUSE: 'yes' });
        expect(a).toMatchObject({ SMTP_HOST: 'smtp.example.org', SMTP_CONNECTION: 'ssl', SMTP_PORT: '465', SMTP_AUTH: 'yes', SMTP_USER: 'mailer@example.org',
            SMTP_REJECT_UNAUTHORIZED: 'no', FROM_EMAIL: 'noreply@example.org', SYSTEM_EMAIL: 'help@example.org', MAIL_ADMIN_EMAIL: 'boss@example.org' });
        const q = buildQuestions().find((x) => x.id === 'SMTP_HOST');
        expect(q.explain({}, ctx)).toMatch(/Suggested from the email settings of another MFF-core deployment \(other\.service in /);
        expect(buildQuestions().find((x) => x.id === 'FROM_EMAIL').explain({}, ctx)).toMatch(/Suggested from/);
    });

    test('Postfix: host and port are suggested, auth stays at the normal default', async () => {
        mk(path.join(root, 'etc/postfix/main.cf'), 'relayhost = [relay.example.org]:587\n');
        const a = await ask(mailCtx(), { SMTP_USER: 'u@example.org', SMTP_PASS: 'typed-pass-123' });
        expect(a).toMatchObject({ SMTP_HOST: 'relay.example.org', SMTP_CONNECTION: 'starttls', SMTP_PORT: '587', SMTP_AUTH: 'yes' });
    });

    test('several setups: the user picks one, or none', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        mk(path.join(root, 'etc/postfix/main.cf'), 'relayhost = relay.example.org\n');
        const ctx = mailCtx();
        expect(ctx.mail.candidates).toHaveLength(2);
        expect((await ask(ctx, { SMTP_PASS_REUSE: 'yes' })).MAIL_SOURCE).toBe('cand1');
        expect((await ask(ctx, { MAIL_SOURCE: 'cand2', SMTP_USER: 'u@example.org', SMTP_PASS: 'typed-pass-123' })).SMTP_HOST).toBe('relay.example.org');
        const none = await ask(ctx, { MAIL_SOURCE: 'none', SMTP_HOST: 'typed.example.org', SMTP_USER: 'me@example.org', SMTP_PASS: 'typed-pass-123' });
        expect(none).toMatchObject({ SMTP_HOST: 'typed.example.org', SMTP_PORT: '587', FROM_EMAIL: 'noreply@facility.example.org' });
    });

    test('the existing mail settings of this install win over anything found', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        const a = await ask(mailCtx({ existing: { SMTP_HOST: 'mine.example.org', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_USER: 'me@example.org', SMTP_PASS: 'MinePass-12345' } }));
        expect(a).toMatchObject({ SMTP_HOST: 'mine.example.org', SMTP_CONNECTION: 'starttls', SMTP_USER: 'me@example.org' });
        expect(a.MAIL_SOURCE).toBeUndefined();
    });

    test('password: asked as yes/no, never shown; yes copies it, no lets you type one', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        const ctx = mailCtx({ unattended: false });
        const q = buildQuestions().find((x) => x.id === 'SMTP_PASS_REUSE');
        const base = await ask(ctx);
        expect(base.SMTP_PASS_REUSE).toBe('yes');
        const yesAnswers = await ask(ctx, { SMTP_PASS_REUSE: 'yes' });
        const values = interview.buildValues(yesAnswers, ctx, interview.resolveSecrets(yesAnswers, ctx, {}));
        expect(values.SMTP_PASS).toBe('Sup3rSecret-pass');
        const shown = [q.title(yesAnswers, ctx), q.explain(yesAnswers, ctx)].join(' ');
        expect(shown).toMatch(/Use the same mail password as other\.service\?/);
        expect(shown).not.toContain('Sup3rSecret');
        const summary = interview.summaryLines(yesAnswers, values, { dbPasswordNote: 'x' }, ctx).flat().join(' ');
        expect(summary).toContain('password copied from other.service');
        expect(summary).not.toContain('Sup3rSecret');
        expect(render.maskEnvText(render.buildEnvText(values, [], { stamp: 'now' }))).not.toContain('Sup3rSecret');
        const typed = await ask(ctx, { SMTP_PASS_REUSE: 'no', SMTP_PASS: 'MyOwn-pass-1' });
        expect(interview.buildValues(typed, ctx, interview.resolveSecrets(typed, ctx, {})).SMTP_PASS).toBe('MyOwn-pass-1');
    });

    test('password: not offered for a different user name, and unattended it defaults to no', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        const other = await ask(mailCtx({ unattended: false }), { SMTP_USER: 'someone-else@example.org', SMTP_PASS: 'x-x-x-x-x-x' });
        expect(other.SMTP_PASS_REUSE).toBeUndefined();
        const unatt = await ask(mailCtx({ unattended: true }), { SMTP_PASS: 'typed-pass-123' });
        expect(unatt.SMTP_PASS_REUSE).toBe('no');
        expect(unatt.SMTP_PASS).toBe('typed-pass-123');
    });

    test('interactive: the password question is a yes/no and the password never appears on screen', async () => {
        deployment('other', MFF_ENV('smtp.example.org'));
        const ctx = mailCtx({ unattended: false });
        const qs = buildQuestions().filter((x) => ['SMTP_PASS_REUSE', 'SMTP_PASS'].includes(x.id));
        const out = [];
        const io = { out, say: (t) => out.push(t), ask: async (p) => { out.push(p); return ''; }, askSecret: async () => '' };
        const a = await interview.runQuestions({ questions: qs, ctx, io, answers: {}, unattended: false });
        // runQuestions starts with no answers, so the "same server and user" test fails and nothing is offered.
        expect(a.SMTP_PASS_REUSE).toBeUndefined();
        expect(out.join('\n')).not.toContain('Sup3rSecret');
    });
});

describe('real runs look at the real /etc, not a folder relative to the current directory', () => {
    // The bug: with no scan root given (every real run), paths were built as "etc/systemd/system",
    // relative to wherever the installer happened to run, so no deployment and no Postfix was ever found.
    let cwdBefore;
    let decoy;
    beforeEach(() => {
        cwdBefore = process.cwd();
        decoy = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-decoy-'));
        const dep = path.join(decoy, 'dep', 'App_backend');
        fs.mkdirSync(path.join(dep, 'src/core'), { recursive: true });
        fs.writeFileSync(path.join(dep, 'src/core/index.js'), '');
        fs.writeFileSync(path.join(dep, '.env'), 'SMTP_HOST=decoy.example.org\nBACKEND_PORT=5999\n');
        fs.mkdirSync(path.join(decoy, 'etc/systemd/system'), { recursive: true });
        fs.writeFileSync(path.join(decoy, 'etc/systemd/system/decoy.service'), `[Service]\nWorkingDirectory=${dep}\n`);
        fs.mkdirSync(path.join(decoy, 'etc/postfix'), { recursive: true });
        fs.writeFileSync(path.join(decoy, 'etc/postfix/main.cf'), 'relayhost = decoy-relay.example.org\n');
        process.chdir(decoy);
    });
    afterEach(() => { process.chdir(cwdBefore); fs.rmSync(decoy, { recursive: true, force: true }); });

    test('an empty or missing scan root means /, never the current folder', () => {
        expect(ports.etcPath('', 'etc/systemd/system')).toBe('/etc/systemd/system');
        expect(ports.etcPath(undefined, 'etc/postfix/main.cf')).toBe('/etc/postfix/main.cf');
        expect(ports.etcPath('/tmp/x', 'etc/a')).toBe('/tmp/x/etc/a');
    });

    test('with no scan root, a decoy etc/ tree in the current folder is not used', () => {
        expect(ports.findOtherDeployments({}).map((d) => d.unit)).not.toContain('decoy.service');
        expect(ports.findOtherDeployments({ scanRoot: '' }).map((d) => d.unit)).not.toContain('decoy.service');
        expect(mailfound.collectMailSettings({}).candidates.some((c) => JSON.stringify(c.values).includes('decoy'))).toBe(false);
        expect(ports.collectTakenPorts({ run: () => ({ status: 1, stdout: '' }) }).entries.some((e) => e.port === 5999)).toBe(false);
    });

    test('the same tree is used when it is passed as the scan root', () => {
        expect(ports.findOtherDeployments({ scanRoot: decoy }).map((d) => d.unit)).toEqual(['decoy.service']);
        const { candidates } = mailfound.collectMailSettings({ scanRoot: decoy });
        expect(candidates.map((c) => c.values.SMTP_HOST)).toEqual(['decoy.example.org', 'decoy-relay.example.org']);
    });

    const unreadable = process.getuid && process.getuid() === 0 ? test.skip : test;
    unreadable('an .env that cannot be read is reported, not silently skipped', () => {
        const env = path.join(decoy, 'dep', 'App_backend', '.env');
        fs.chmodSync(env, 0o000);
        try {
            const m = mailfound.collectMailSettings({ scanRoot: decoy });
            expect(m.candidates.map((c) => c.kind)).toEqual(['postfix']);
            expect(m.notes.join(' ')).toMatch(/email settings of decoy\.service could not be read \(permission denied/);
            const ctx = { ...baseCtx(), mail: m };
            expect(buildQuestions().find((x) => x.id === 'EMAIL_ENABLED').explain({}, ctx)).toMatch(/could not be read/);
            const p = ports.collectTakenPorts({ scanRoot: decoy, run: () => ({ status: 1, stdout: '' }) });
            expect(p.notes.join(' ')).toMatch(/port of decoy\.service could not be read/);
        } finally {
            fs.chmodSync(env, 0o644);
        }
    });
});
