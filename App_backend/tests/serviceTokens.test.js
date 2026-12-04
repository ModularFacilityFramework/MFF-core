// Service tokens (services/serviceTokens.js, install/service-token.js): another program calls a module's internal
// routes. The app below is wired as index.js and moduleLoader.js wire it: the global JSON parser skips service paths,
// and the token check stands in front of the module's own access gate.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const request = require('supertest');
const {
    createServiceTokenService, normalizeServiceRoutes, normalizeAllowedFrom, allowedFromHere,
    issueToken, revokeToken, hashToken
} = require('../src/core/services/serviceTokens');
const cli = require('../install/service-token');

// An in-memory stand-in for core_service_tokens and setup_users, answering the statements the code sends.
function fakeDb() {
    const tokens = [];
    const users = [{ id: 1, username: 'alice' }, { id: 2, username: 'bob' }, { id: 3, username: 'gone' }];
    const db = {
        tokens, fail: null,
        run: async (sql, params = []) => {
            if (db.fail && db.fail.test(sql)) throw new Error('database down');
            if (/CREATE TABLE/.test(sql)) return [];
            if (/^\s*INSERT INTO core_service_tokens/.test(sql)) {
                const [service, module_id, token_hash, allowed_from, days] = params;
                tokens.push({ id: tokens.length + 1, service, module_id, token_hash, allowed_from, revoked: 0, expired: 0, days, used: 0 });
                return { insertId: tokens.length, affectedRows: 1 };
            }
            if (/WHERE token_hash = \?/.test(sql)) return tokens.filter((t) => t.token_hash === params[0]).map((t) => ({ ...t }));
            if (/SET revoked_at/.test(sql)) {
                const t = tokens.find((x) => x.id === params[0] && !x.revoked);
                if (t) t.revoked = 1;
                return { affectedRows: t ? 1 : 0 };
            }
            if (/SET last_used_at/.test(sql)) { const t = tokens.find((x) => x.id === params[0]); if (t) t.used += 1; return { affectedRows: 1 }; }
            if (/ORDER BY id/.test(sql)) {
                return tokens.map((t) => ({ id: t.id, service: t.service, module_id: t.module_id, allowed_from: t.allowed_from, created_at: '2026-01-01 00:00:00', expires_at: null, revoked_at: t.revoked ? '2026-01-02 00:00:00' : null, last_used_at: null, expired: t.expired }));
            }
            // like the real column: without regard to case or trailing spaces
            if (/FROM setup_users WHERE username = \?/.test(sql)) return users.filter((u) => u.username === String(params[0]).toLowerCase().trimEnd());
            throw new Error(`unexpected SQL: ${sql}`);
        }
    };
    return db;
}

function build({ db = fakeDb(), maxBodyMb = 3 } = {}) {
    const logs = [];
    const service = createServiceTokenService({
        run: db.run,
        loadActiveUser: async (id) => ({ 1: { id: 1, username: 'alice', roles: ['facility_user'] }, 2: { id: 2, username: 'bob', roles: [] } }[id] || null),
        canAccess: async (user, moduleId) => user.username === 'alice' && moduleId === 'ai',
        apiBasePath: '/api',
        logger: { warn: (o, m) => logs.push(`${m} ${JSON.stringify(o)}`) }
    });
    service.declare('ai', '/ai', normalizeServiceRoutes([{ path: '/internal', service: 'nucleo', maxBodyMb }], 'ai'));
    const app = express();
    const jsonBody = express.json({ limit: '1mb' });
    app.use((req, res, next) => (service.isServicePath(req) ? next() : jsonBody(req, res, next)));
    const seen = { userGate: 0, handled: 0, errors: [] };
    // stands for core's module access gate: only "Bearer a-user" is a signed-in user
    const userGate = (req, res, next) => {
        seen.userGate += 1;
        if (req.headers.authorization !== 'Bearer a-user') return res.status(401).json({ error: 'Authentication required' });
        req.user = { id: 1, username: 'alice' };
        return next();
    };
    const router = express.Router();
    router.all('/internal/complete', async (req, res) => {
        seen.handled += 1;
        res.json({ service: req.service || null, user: req.user || null, length: req.body && req.body.text ? req.body.text.length : 0 });
    });
    router.get('/internal/who', async (req, res) => {
        try {
            const by = req.query.id !== undefined ? { id: Number(req.query.id) } : { username: req.query.username };
            res.json({ user: await service.findUser('ai', req, by) });
        } catch (err) { res.status(500).json({ message: err.message }); }
    });
    router.get('/internal/keep', (req, res) => { seen.kept = req; res.end(); });
    router.post('/jobs', (req, res) => res.json({ service: req.service || null, length: req.body.text ? req.body.text.length : 0 }));
    app.use('/api/ai', service.gate('ai', userGate), router);
    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => { seen.errors.push(err); res.status(500).json({ error: 'global handler' }); });
    return { app, db, service, seen, logs };
}

const issue = async (db, over = {}) => (await issueToken(db.run, { service: 'nucleo', moduleId: 'ai', ...over })).token;
const call = (app, token, url = '/api/ai/internal/complete') => {
    const r = request(app).post(url);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

describe('manifest "serviceRoutes"', () => {
    beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
    afterEach(() => console.warn.mockRestore());

    test('a good entry, with the default size limit', () => {
        expect(normalizeServiceRoutes([{ path: '/internal/', service: 'nucleo' }], 'ai')).toEqual([{ path: '/internal', service: 'nucleo', maxBodyMb: 1 }]);
    });
    test.each([
        [{ path: '/', service: 'nucleo' }], [{ path: '/:id', service: 'nucleo' }], [{ path: '/internal/*', service: 'nucleo' }],
        [{ path: '/a/../b', service: 'nucleo' }], [{ path: 'internal', service: 'nucleo' }], [{ path: '/internal' }],
        [{ path: '/internal', service: 'Nucleo X' }], [{ path: '/internal', service: 'nucleo', maxBodyMb: 101 }],
        [{ path: '/internal', service: 'nucleo', maxBodyMb: 0 }], [{ path: '/internal', service: 'nucleo', maxBodyMb: '5' }], [null]
    ])('drops %j', (entry) => {
        expect(normalizeServiceRoutes([entry], 'ai')).toEqual([]);
    });
    test('one entry per path, whatever its spelling; not a list = nothing', () => {
        expect(normalizeServiceRoutes([{ path: '/internal', service: 'a' }, { path: '/Internal', service: 'b' }], 'ai')).toHaveLength(1);
        expect(normalizeServiceRoutes({ path: '/internal' }, 'ai')).toEqual([]);
        expect(normalizeServiceRoutes(undefined, 'ai')).toEqual([]);
    });
});

describe('where a token may be used from', () => {
    const req = (peer, headers = {}) => ({ socket: { remoteAddress: peer }, headers });

    test('"local" is this machine, straight to the backend', () => {
        expect(allowedFromHere('local', req('127.0.0.1'))).toBe(true);
        expect(allowedFromHere('local', req('::1'))).toBe(true);
        expect(allowedFromHere('local', req('::ffff:127.0.0.1'))).toBe(true);
        expect(allowedFromHere('local', req('10.0.0.5'))).toBe(false);
        // through a web server on this machine: whoever it really came from, it is not local
        expect(allowedFromHere('local', req('127.0.0.1', { 'x-forwarded-for': '127.0.0.1' }))).toBe(false);
        for (const h of ['x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded', 'via']) {
            expect(allowedFromHere('local', req('127.0.0.1', { [h]: 'x' }))).toBe(false);
        }
    });
    test('an address list: the connection itself, or what a proxy on this machine added last', () => {
        expect(allowedFromHere('10.0.0.5', req('::ffff:10.0.0.5'))).toBe(true);
        expect(allowedFromHere('10.0.0.5', req('127.0.0.1', { 'x-forwarded-for': '6.6.6.6, 10.0.0.5' }))).toBe(true);
        // the caller's own claim, in front of what the proxy added
        expect(allowedFromHere('10.0.0.5', req('127.0.0.1', { 'x-forwarded-for': '10.0.0.5, 6.6.6.6' }))).toBe(false);
        // straight from elsewhere with a forged header
        expect(allowedFromHere('10.0.0.5', req('6.6.6.6', { 'x-forwarded-for': '10.0.0.5' }))).toBe(false);
        expect(allowedFromHere('10.0.0.5', req('127.0.0.1', { via: 'x' }))).toBe(false);
    });
    test('the --from value', () => {
        expect(normalizeAllowedFrom(undefined)).toBe('local');
        expect(normalizeAllowedFrom('ANY')).toBe('any');
        expect(normalizeAllowedFrom('10.0.0.5, ::ffff:10.0.0.6,10.0.0.5')).toBe('10.0.0.5,10.0.0.6');
        for (const bad of ['10.0.0.0/8', 'facility', ',', '10.0.0.5,any']) expect(() => normalizeAllowedFrom(bad)).toThrow(/--from/);
    });
});

describe('a service route', () => {
    test('a good token: req.service, no user, and a body larger than core\'s 1 MB limit', async () => {
        const { app, db, seen } = build();
        const token = await issue(db);
        expect(token).toMatch(/^mffsvc_[A-Za-z0-9_-]{43}$/);
        expect(db.tokens[0].token_hash).toBe(hashToken(token));
        expect(JSON.stringify(db.tokens)).not.toContain(token);
        const res = await call(app, token).send({ text: 'x'.repeat(2 * 1024 * 1024) });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ service: { name: 'nucleo', tokenId: 1 }, user: null, length: 2 * 1024 * 1024 });
        expect(seen.userGate).toBe(0);
        await new Promise((r) => setImmediate(r));
        expect(db.tokens[0].used).toBe(1);
    });

    test('nothing else opens it: no token, a user\'s token, an unknown, revoked or expired one, another service or module', async () => {
        const { app, db, seen, logs } = build();
        const revoked = await issue(db);
        await revokeToken(db.run, 1);
        const expired = await issue(db);
        db.tokens[1].expired = 1;
        const otherService = await issue(db, { service: 'other' });
        const otherModule = await issue(db, { moduleId: 'cryoem' });
        for (const t of [null, 'a-user', `mffsvc_${'A'.repeat(43)}`, revoked, expired, otherService, otherModule]) {
            const res = await call(app, t).send({ text: 'x' });
            expect(res.status).toBe(401);
            expect(res.body.error.code).toBe('unauthorized');
            expect(res.headers['www-authenticate']).toBe('Bearer');
        }
        expect(seen.handled).toBe(0);
        expect(seen.userGate).toBe(0);
        expect(logs).toHaveLength(7);
        for (const t of [revoked, expired, otherService, otherModule]) expect(logs.join('\n')).not.toContain(t);
    });

    test('revoking takes effect on the next request', async () => {
        const { app, db } = build();
        const token = await issue(db);
        expect((await call(app, token).send({})).status).toBe(200);
        await revokeToken(db.run, 1);
        expect((await call(app, token).send({})).status).toBe(401);
    });

    test('every spelling Express would route there is checked as a service call, never as a user\'s', async () => {
        const { app, seen } = build();
        for (const url of ['/api/ai/internal/complete/', '/api/ai/INTERNAL/Complete', '/API/AI/Internal/complete', '/api/ai/internal', '/api/ai/internal?x=1']) {
            expect((await call(app, 'a-user', url).send({})).status).toBe(401);
        }
        expect(seen.userGate).toBe(0);
        expect(seen.handled).toBe(0);
    });

    test('every other path stays the user\'s: the token opens nothing there, and the 1 MB limit stays', async () => {
        const { app, db, seen } = build();
        const token = await issue(db);
        expect((await call(app, token, '/api/ai/jobs').send({})).status).toBe(401);
        expect((await call(app, token, '/api/ai/internal-other').send({})).status).toBe(401);
        expect(seen.userGate).toBe(2);
        const ok = await call(app, 'a-user', '/api/ai/jobs').send({ text: 'abc' });
        expect(ok.body).toEqual({ service: null, length: 3 });
        expect((await call(app, 'a-user', '/api/ai/jobs').send({ text: 'x'.repeat(2 * 1024 * 1024) })).status).not.toBe(200);
    });

    test('the body is not read before the token is accepted, and its errors never reach the logging error handler', async () => {
        const { app, db, seen } = build();
        const token = await issue(db);
        const broken = '{"text": "secret words';
        expect((await call(app, null).set('Content-Type', 'application/json').send(broken)).status).toBe(401);
        const bad = await call(app, token).set('Content-Type', 'application/json').send(broken);
        expect(bad.status).toBe(400);
        expect(bad.body.error.code).toBe('bad_request');
        expect(JSON.stringify(bad.body)).not.toContain('secret words');
        const big = await call(app, token).send({ text: 'x'.repeat(4 * 1024 * 1024) });
        expect(big.status).toBe(413);
        expect(big.body.error).toEqual({ code: 'too_large', message: 'The request body is too large', details: { limit: 3 * 1024 * 1024 } });
        expect(seen.errors).toEqual([]);
        expect(seen.handled).toBe(0);
    });

    test('a database that cannot be asked is 503, never a pass', async () => {
        const { app, db, seen } = build();
        const token = await issue(db);
        db.fail = /WHERE token_hash/;
        const res = await call(app, token).send({});
        expect(res.status).toBe(503);
        expect(res.body.error.code).toBe('unavailable');
        expect(seen.handled).toBe(0);
    });

    test('failing to record the use does not fail the call', async () => {
        const { app, db } = build();
        const token = await issue(db);
        db.fail = /SET last_used_at/;
        expect((await call(app, token).send({})).status).toBe(200);
    });

    test('a "local" token is refused through a proxy', async () => {
        const { app, db } = build();
        const local = await issue(db);
        expect((await call(app, local).set('X-Forwarded-For', '127.0.0.1').send({})).status).toBe(401);
        const anywhere = await issue(db, { allowedFrom: 'any' });
        expect((await call(app, anywhere).set('X-Forwarded-For', '6.6.6.6').send({})).status).toBe(200);
    });

    test('a path with dot segments is refused', async () => {
        const { app, db } = build();
        const token = await issue(db);
        const server = app.listen(0, '127.0.0.1');
        await new Promise((r) => server.once('listening', r));
        try {
            const status = await new Promise((resolve, reject) => {
                http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/ai/internal/%2e%2e/jobs', headers: { Authorization: `Bearer ${token}` } },
                    (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
            });
            expect(status).toBe(400);
        } finally {
            server.close();
        }
    });

    test('a module that is skipped keeps no service route', async () => {
        const { app, db, service, seen } = build();
        const token = await issue(db);
        service.unregisterModule('ai');
        expect((await call(app, token).send({})).status).toBe(401);
        expect(seen.userGate).toBe(1);
    });
});

describe('findServiceUser', () => {
    const who = async (app, token, query) => (await request(app).get(`/api/ai/internal/who?${query}`).set('Authorization', `Bearer ${token}`)).body;

    test('names an account only if it exists, may sign in and may use the module', async () => {
        const { app, db } = build();
        const token = await issue(db);
        expect((await who(app, token, 'username=alice')).user).toEqual({ id: 1, username: 'alice', roles: ['facility_user'] });
        expect((await who(app, token, 'username=ALICE')).user).toMatchObject({ id: 1 });
        expect((await who(app, token, 'id=1')).user).toMatchObject({ id: 1 });
        expect((await who(app, token, 'username=alice%20')).user).toBeNull();      // the column would match it
        expect((await who(app, token, 'username=bob')).user).toBeNull();           // no access to the module
        expect((await who(app, token, 'username=gone')).user).toBeNull();          // cannot sign in
        expect((await who(app, token, 'username=nobody')).user).toBeNull();
        expect((await who(app, token, 'username=')).message).toMatch(/needs/);
    });

    test('moduleAccess: false names an account with no grant, but never one that cannot sign in', async () => {
        const { app, db, service, seen } = build();
        const token = await issue(db);
        await request(app).get('/api/ai/internal/keep').set('Authorization', `Bearer ${token}`);
        const { kept } = seen;
        await expect(service.findUser('ai', kept, { username: 'bob' })).resolves.toBeNull();
        await expect(service.findUser('ai', kept, { username: 'bob' }, { moduleAccess: false })).resolves.toMatchObject({ username: 'bob' });
        await expect(service.findUser('ai', kept, { username: 'gone' }, { moduleAccess: false })).resolves.toBeNull();
        await expect(service.findUser('ai', kept, { username: 'bob' }, { moduleAccess: undefined })).resolves.toBeNull();
        await expect(service.findUser('cryoem', kept, { id: 1 }, { moduleAccess: false })).rejects.toThrow(/service requests/);
    });

    test('only inside a request core itself accepted for this module', async () => {
        const { app, db, service, seen } = build();
        await expect(service.findUser('ai', { service: { name: 'nucleo', tokenId: 1 } }, { id: 1 })).rejects.toThrow(/service requests/);
        const token = await issue(db);
        await request(app).get('/api/ai/internal/keep').set('Authorization', `Bearer ${token}`);
        const { kept } = seen;
        await expect(service.findUser('ai', kept, { id: 1 })).resolves.toMatchObject({ id: 1 });
        await expect(service.findUser('cryoem', kept, { id: 1 })).rejects.toThrow(/service requests/);
    });
});

describe('install/service-token.js', () => {
    let dir;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-token-')); });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
    const deps = (db, lines) => ({ run: db.run, log: (l) => lines.push(l), repoRoot: dir, env: { BACKEND_PORT: '5001', API_BASE_PATH: '/x-api' } });

    test('issue writes the token to a new owner-only file and never prints it; list and revoke', async () => {
        const db = fakeDb();
        const lines = [];
        const moduleDir = path.join(dir, 'App_frontend', 'src', 'core', 'ai');
        fs.mkdirSync(moduleDir, { recursive: true });
        fs.writeFileSync(path.join(moduleDir, 'module.manifest.json'), JSON.stringify({ mountPath: '/ai', serviceRoutes: [{ path: '/internal', service: 'nucleo' }] }));
        const file = path.join(dir, 'nucleo.token');
        await cli.execute(cli.parseArgs(['issue', '--service', 'nucleo', '--module', 'ai', '--out', file]), deps(db, lines));
        const token = fs.readFileSync(file, 'utf8').trim();
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
        expect(db.tokens[0]).toMatchObject({ token_hash: hashToken(token), allowed_from: 'local', days: 365 });
        expect(lines.join('\n')).not.toContain(token);
        expect(lines.join('\n')).toContain('http://127.0.0.1:5001/x-api/ai/internal/...');
        await cli.execute(cli.parseArgs(['list']), deps(db, lines));
        expect(lines[lines.length - 1]).toMatch(/1\s+nucleo\s+ai\s+active\s+local/);
        expect(lines.join('\n')).not.toContain(db.tokens[0].token_hash);
        await cli.execute(cli.parseArgs(['revoke', '--id', '1']), deps(db, lines));
        expect(db.tokens[0].revoked).toBe(1);
        await expect(cli.execute(cli.parseArgs(['revoke', '--id', '1']), deps(db, lines))).rejects.toThrow(/No active token/);
    });

    test('an existing file or link is never overwritten, and no token is issued', async () => {
        const db = fakeDb();
        const file = path.join(dir, 'there');
        fs.writeFileSync(file, 'keep me');
        const link = path.join(dir, 'link');
        fs.symlinkSync(path.join(dir, 'target'), link);
        for (const out of [file, link]) {
            await expect(cli.execute(cli.parseArgs(['issue', '--service', 'nucleo', '--module', 'ai', '--out', out]), deps(db, []))).rejects.toThrow(/already exists/);
        }
        expect(fs.readFileSync(file, 'utf8')).toBe('keep me');
        expect(fs.existsSync(path.join(dir, 'target'))).toBe(false);
        expect(db.tokens).toHaveLength(0);
    });

    test('a failed issue leaves no file behind', async () => {
        const db = fakeDb();
        db.fail = /INSERT/;
        const file = path.join(dir, 'new');
        await expect(cli.execute(cli.parseArgs(['issue', '--service', 'nucleo', '--module', 'ai', '--out', file]), deps(db, []))).rejects.toThrow('database down');
        expect(fs.existsSync(file)).toBe(false);
    });

    test('arguments', () => {
        expect(cli.parseArgs([])).toEqual({ command: 'help' });
        expect(cli.parseArgs(['issue', '--service=nucleo', '--module', 'ai', '--out', 'f', '--days', '0', '--from=any']))
            .toEqual({ command: 'issue', service: 'nucleo', module: 'ai', out: 'f', days: '0', from: 'any' });
        for (const bad of [['make'], ['issue', '--service', 'a'], ['issue', '--token', 'x'], ['revoke'], ['revoke', '--id'], ['list', '--id', '1']]) {
            expect(() => cli.parseArgs(bad)).toThrow();
        }
    });
});
