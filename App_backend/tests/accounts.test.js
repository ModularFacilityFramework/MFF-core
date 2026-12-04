// No-login accounts: account type (standard | no_login) is independent of status (active | inactive); only a
// standard + active account can log in; "pending registration" is its own state. Real SQL, same opt-in as
// groupPis.test.js (MFF_TEST_DB_SOCKET, or MFF_TEST_DB_HOST + MFF_TEST_DB_USER); skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_acc_${process.pid}`;
const conf = (database) => ({
    ...(SOCKET ? { socketPath: SOCKET } : { host: HOST }),
    user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));

const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('accounts.test.js skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER) to run the real-SQL tests');

d('no-login accounts (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, signRefreshToken, accounts, email;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Passw0rdOK';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const row = async (name) => (await pool.query('SELECT * FROM setup_users WHERE username = ?', [name]))[0];
    const login = (username, password = PW) => request(app).post(`${API}/auth/login`).send({ username, password });

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken, signRefreshToken } = require('../src/core/services/jwtService'));
        accounts = require('../src/core/services/accountsService');
        email = require('../src/core/services/emailService');
        app = require('../src/core/index');
        request = require('supertest');
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });
    beforeEach(async () => {
        await pool.query('DELETE FROM core_refresh_tokens; DELETE FROM setup_password_resets; DELETE FROM setup_user_roles; DELETE FROM setup_users');
        require('../src/core/services/cache').del('users:all:default');
        email.sendEmail.mockClear();
        const hash = await bcrypt.hash(PW, 4);
        const mk = async (u, status, type, extra = {}) => {
            const r = await pool.query(
                'INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [u, type === 'no_login' ? accounts.NO_LOGIN_HASH : hash, u, 'T', `${u}@example.org`, status, type, extra.pending ? 1 : 0]);
            ids[u] = r.insertId;
            if (u === 'adm') await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // the caller has two-factor set up
            if (extra.role) await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, extra.role]);
        };
        await mk('adm', 'active', 'standard', { role: 'administrator' });
        await mk('std_active', 'active', 'standard', { role: 'facility_user' });
        await mk('std_inactive', 'inactive', 'standard');
        await mk('nl_active', 'active', 'no_login');
        await mk('nl_inactive', 'inactive', 'no_login');
        await mk('pending1', 'inactive', 'standard', { pending: true });
    });

    describe('login', () => {
        test('standard + active logs in', async () => {
            const r = await login('std_active');
            expect(r.statusCode).toBe(200);
            expect(r.body.accessToken).toBeTruthy();
        });
        test('no-login is refused whatever its status, even with the right-looking password', async () => {
            for (const u of ['nl_active', 'nl_inactive']) {
                const r = await login(u);
                expect(r.statusCode).toBe(401);
                expect(r.body.accessToken).toBeUndefined();
                expect(r.body.message).toMatch(/cannot be used to log in/);
            }
            expect((await login('nl_active', accounts.NO_LOGIN_HASH)).statusCode).toBe(401);
        });
        test('standard + inactive is refused', async () => {
            const r = await login('std_inactive');
            expect(r.statusCode).toBe(401);
            expect(r.body.message).toMatch(/not active/);
        });
        test('a pending registration cannot log in', async () => {
            expect((await login('pending1')).statusCode).toBe(401);
        });
        test('a wrong password is still refused', async () => {
            expect((await login('std_active', 'Wrong0Pass')).statusCode).toBe(401);
        });
    });

    describe('refresh', () => {
        const refreshFor = async (name) => {
            const token = signRefreshToken({ sub: ids[name], username: name });
            await pool.query('INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)', [ids[name], require('../src/core/services/tokenDigest').tokenDigest(token), new Date(Date.now() + 3600e3)]);
            return token;
        };
        test('works for standard + active', async () => {
            const r = await request(app).post(`${API}/auth/refresh`).send({ refreshToken: await refreshFor('std_active') });
            expect(r.statusCode).toBe(200);
        });
        test('refused (and the token revoked) once the account is inactive or no-login', async () => {
            for (const u of ['std_inactive', 'nl_active', 'nl_inactive']) {
                const token = await refreshFor(u);
                const r = await request(app).post(`${API}/auth/refresh`).send({ refreshToken: token });
                expect(r.statusCode).toBe(401);
                expect((await pool.query('SELECT revoked FROM core_refresh_tokens WHERE token = ?', [require('../src/core/services/tokenDigest').tokenDigest(token)]))[0].revoked).toBe(1);
            }
        });
    });

    describe('password reset', () => {
        test('standard: a link is created and mailed', async () => {
            const r = await request(app).post(`${API}/auth/reset-password-request`).send({ username: 'std_active' });
            expect(r.statusCode).toBe(200);
            expect((await pool.query('SELECT COUNT(*) AS n FROM setup_password_resets'))[0].n).toBe(1);
            expect(email.sendEmail).toHaveBeenCalledTimes(1);
        });
        test('no-login: same generic answer, but no token and no email', async () => {
            const ok = await request(app).post(`${API}/auth/reset-password-request`).send({ username: 'std_active' });
            await pool.query('DELETE FROM setup_password_resets'); email.sendEmail.mockClear();
            const r = await request(app).post(`${API}/auth/reset-password-request`).send({ username: 'nl_active' });
            expect(r.statusCode).toBe(200);
            expect(r.body.message).toBe(ok.body.message);
            expect((await pool.query('SELECT COUNT(*) AS n FROM setup_password_resets'))[0].n).toBe(0);
            expect(email.sendEmail).not.toHaveBeenCalled();
        });
        test('a token that predates the account becoming no-login cannot set a password', async () => {
            const token = crypto.randomBytes(32).toString('hex');
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
            await pool.query('INSERT INTO setup_password_resets (user_id, token_hash, expires_at, used) VALUES (?, ?, ?, 0)', [ids.nl_active, tokenHash, new Date(Date.now() + 3600e3)]);
            const r = await request(app).post(`${API}/auth/reset-password`).send({ token, password: 'NewPassw0rd' });
            expect(r.statusCode).toBe(400);
            expect((await row('nl_active')).password_hash).toBe(accounts.NO_LOGIN_HASH);
        });
    });

    describe('registration and approval', () => {
        test('a self-registration is inactive + registration_pending + standard', async () => {
            const r = await request(app).post(`${API}/auth/register-smtp`).send({ username: 'newbie', password: PW, first_name: 'N', last_name: 'B', email: 'n@example.org' });
            expect(r.statusCode).toBeLessThan(300);
            const u = await row('newbie');
            expect([u.status, u.account_type, u.registration_pending]).toEqual(['inactive', 'standard', 1]);
        });
        test('approve: only a pending registration; activates it, clears the flag, mails the user', async () => {
            const bad = await request(app).post(`${API}/users/${ids.std_inactive}/approve`).set(as('adm')).send({});
            expect(bad.statusCode).toBe(400);
            const nl = await request(app).post(`${API}/users/${ids.nl_inactive}/approve`).set(as('adm')).send({});
            expect(nl.statusCode).toBe(400);
            const ok = await request(app).post(`${API}/users/${ids.pending1}/approve`).set(as('adm')).send({});
            expect(ok.statusCode).toBe(200);
            const u = await row('pending1');
            expect([u.status, u.registration_pending]).toEqual(['active', 0]);
            expect(email.sendEmail).toHaveBeenCalled();
            expect((await login('pending1')).statusCode).toBe(200);
        });
        test('reject: stays inactive, leaves the pending list, still cannot log in', async () => {
            const ok = await request(app).post(`${API}/users/${ids.pending1}/reject`).set(as('adm')).send({});
            expect(ok.statusCode).toBe(200);
            const u = await row('pending1');
            expect([u.status, u.registration_pending]).toEqual(['inactive', 0]);
            expect((await login('pending1')).statusCode).toBe(401);
            expect((await request(app).post(`${API}/users/${ids.pending1}/reject`).set(as('adm')).send({})).statusCode).toBe(400);
        });
        test('activating or deactivating a no-login account works and sends no email', async () => {
            expect((await request(app).put(`${API}/users/${ids.nl_inactive}/status`).set(as('adm')).send({ status: 'active' })).statusCode).toBe(200);
            expect((await row('nl_inactive')).status).toBe('active');
            expect((await request(app).put(`${API}/users/${ids.nl_active}/status`).set(as('adm')).send({ status: 'inactive' })).statusCode).toBe(200);
            expect((await row('nl_active')).status).toBe('inactive');
            expect(email.sendEmail).not.toHaveBeenCalled();
            expect((await row('nl_inactive')).account_type).toBe('no_login');
        });
        test('only developer/administrator may approve or reject', async () => {
            expect((await request(app).post(`${API}/users/${ids.pending1}/approve`).set(as('std_active')).send({})).statusCode).toBe(403);
        });
    });

    describe('Setup -> Users: switching type and status', () => {
        const put = (name, body) => request(app).put(`${API}/users/${ids[name]}`).set(as('adm')).send(body);
        test('the list and one user carry account_type and registration_pending', async () => {
            const list = (await request(app).get(`${API}/users`).set(as('adm'))).body;
            const users = list.users || list.items || list;
            const nl = users.find((u) => u.username === 'nl_active');
            expect([nl.account_type, nl.registration_pending]).toEqual(['no_login', 0]);
            expect(users.find((u) => u.username === 'pending1').registration_pending).toBe(1);
            const one = (await request(app).get(`${API}/users/${ids.nl_active}`).set(as('adm'))).body;
            expect((one.user || one).account_type).toBe('no_login');
        });
        test('no-login -> standard needs a valid password; with one it can log in (when active)', async () => {
            expect((await put('nl_active', { account_type: 'standard' })).statusCode).toBe(400);
            expect((await put('nl_active', { account_type: 'standard', password: 'short' })).statusCode).toBe(400);
            expect((await row('nl_active')).account_type).toBe('no_login');
            const r = await put('nl_active', { account_type: 'standard', password: 'BrandNew1pass' });
            expect(r.statusCode).toBe(200);
            expect((await row('nl_active')).account_type).toBe('standard');
            expect((await login('nl_active', 'BrandNew1pass')).statusCode).toBe(200);
        });
        test('no-login (inactive) -> standard stays unable to log in until made active', async () => {
            await put('nl_inactive', { account_type: 'standard', password: 'BrandNew1pass' });
            expect((await login('nl_inactive', 'BrandNew1pass')).statusCode).toBe(401);
            await put('nl_inactive', { status: 'active' });
            expect((await login('nl_inactive', 'BrandNew1pass')).statusCode).toBe(200);
        });
        test('standard -> no-login: password and MFA gone, signed out everywhere, cannot log in, status unchanged', async () => {
            await pool.query("UPDATE setup_users SET totp_enabled = 1, totp_secret = 'S' WHERE id = ?", [ids.std_active]);
            await pool.query('INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)', [ids.std_active, 'tok-1', new Date(Date.now() + 3600e3)]);
            expect((await put('std_active', { account_type: 'no_login' })).statusCode).toBe(200);
            const u = await row('std_active');
            expect([u.account_type, u.status, u.password_hash, u.totp_enabled, u.totp_secret]).toEqual(['no_login', 'active', accounts.NO_LOGIN_HASH, 0, null]);
            expect((await pool.query("SELECT revoked FROM core_refresh_tokens WHERE token = 'tok-1'"))[0].revoked).toBe(1);
            expect((await login('std_active')).statusCode).toBe(401);
        });
        test('status changes independently of type; invalid values are rejected', async () => {
            expect((await put('nl_active', { status: 'inactive' })).statusCode).toBe(200);
            expect((await row('nl_active')).account_type).toBe('no_login');
            expect((await put('std_active', { status: 'suspended' })).statusCode).toBe(400);
            expect((await put('std_active', { account_type: 'robot' })).statusCode).toBe(400);
        });
        test('making a pending registration active (edit form) settles it', async () => {
            await put('pending1', { status: 'active' });
            const u = await row('pending1');
            expect([u.status, u.registration_pending]).toEqual(['active', 0]);
        });
        test('an unrelated edit leaves type, status and password alone', async () => {
            await put('nl_active', { first_name: 'Renamed' });
            const u = await row('nl_active');
            expect([u.first_name, u.account_type, u.status, u.password_hash]).toEqual(['Renamed', 'no_login', 'active', accounts.NO_LOGIN_HASH]);
        });
    });

    describe('startup repair on an existing deployment', () => {
        test('adds the columns once, existing accounts stay standard, past self-registrations stay pending (one-time)', async () => {
            await pool.query('ALTER TABLE setup_users DROP COLUMN account_type, DROP COLUMN registration_pending');
            await pool.query("UPDATE setup_users SET last_login = NOW() WHERE username IN ('std_active','std_inactive')");
            const r = await accounts.ensureAccountSchema(pool);
            expect(r).toMatchObject({ addedType: true, addedPending: true });
            const rows = await pool.query('SELECT username, account_type, registration_pending, status FROM setup_users');
            expect(rows.every((u) => u.account_type === 'standard')).toBe(true);
            const pend = rows.filter((u) => u.registration_pending).map((u) => u.username).sort();
            // inactive and never logged in = what the approval list showed before (not std_inactive: it has logged in)
            expect(pend).toEqual(['nl_inactive', 'pending1']);
            expect(await accounts.ensureAccountSchema(pool)).toEqual({ addedType: false, addedPending: false, backfilled: 0 });
        });
        test('the 13 existing production accounts (all standard) keep logging in unchanged', async () => {
            await pool.query('ALTER TABLE setup_users DROP COLUMN account_type, DROP COLUMN registration_pending');
            await accounts.ensureAccountSchema(pool);
            expect((await login('std_active')).statusCode).toBe(200);
        });
    });

    test('canLogin: only standard + active', () => {
        expect(accounts.canLogin({ account_type: 'standard', status: 'active' })).toBe(true);
        for (const u of [{ account_type: 'standard', status: 'inactive' }, { account_type: 'no_login', status: 'active' }, { account_type: 'no_login', status: 'inactive' }, null]) {
            expect(accounts.canLogin(u)).toBe(false);
        }
    });
});
