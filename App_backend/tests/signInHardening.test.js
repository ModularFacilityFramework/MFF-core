// Sign-in and who may see what, through the real app. Run with scripts/isolated-db.sh (sets MFF_TEST_DB_SOCKET);
// skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');
const bcrypt = require('bcrypt');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_signin_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('signInHardening.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('sign-in and access rules (real app)', () => {
    let admin, pool, app, request, jwt, config;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const PW = 'Str0ngPassword';
    const bearer = (token) => ({ Authorization: `Bearer ${token}` });
    const tokenFor = (name) => jwt.signAccessToken({ sub: ids[name], username: name });
    const get = (url, name) => request(app).get(`${API}${url}`).set(bearer(tokenFor(name)));

    async function addUser(username, role, { totp = 1, status = 'active' } = {}) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled)
             VALUES (?, ?, ?, 'Person', ?, ?, 'standard', 0, ?)`,
            [username, await bcrypt.hash(PW, 4), username, `${username}@example.org`, status, totp]);
        ids[username] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
    }

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        jwt = require('../src/core/services/jwtService');
        config = require('../src/core/config/app');
        app = require('../src/core/index');
        request = require('supertest');
        await addUser('boss', 'administrator');
        await addUser('ann', 'facility_user');
        await addUser('bob', 'facility_user');
        await addUser('fresh', 'facility_user', { totp: 0 });
        await addUser('gone', 'facility_user', { status: 'inactive' });
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });

    test('the token between password and code opens nothing', async () => {
        const login = await request(app).post(`${API}/auth/login`).send({ username: 'ann', password: PW });
        expect(login.body.mfa_required).toBe(true);
        expect(login.body.accessToken).toBeUndefined();
        for (const url of ['/auth/me', '/directory', '/files']) {
            const res = await request(app).get(`${API}${url}`).set(bearer(login.body.mfa_session_token));
            expect([401, 403]).toContain(res.status);
        }
        // nor does a step token signed with the access key's payload shape pass as the access token
        const setup = jwt.signStepToken('mfa_setup', { sub: ids.ann });
        expect(() => jwt.verifyAccessToken(setup)).toThrow();
        expect(() => jwt.verifyStepToken('mfa_pending', setup)).toThrow();
        expect(() => jwt.verifyStepToken('mfa_pending', tokenFor('ann'))).toThrow();
    });

    test('without two-factor only what is needed to set it up is open', async () => {
        const refused = await get('/directory', 'fresh');
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('MFA_SETUP_REQUIRED');
        expect((await get('/auth/me', 'fresh')).status).toBe(200);
        expect((await get('/auth/mfa/setup/status', 'fresh')).body.code).toBeUndefined();
        expect((await get('/page-state', 'fresh')).status).toBe(200);
    });

    test('a predetermined-mode deployment does not require it', async () => {
        const before = config.deploymentMode;
        config.deploymentMode = 'predetermined';
        try {
            expect((await get('/directory', 'fresh')).status).toBe(200);
        } finally {
            config.deploymentMode = before;
        }
    });

    test('an account that may no longer sign in is refused with the token it still holds', async () => {
        expect([401, 403]).toContain((await get('/directory', 'gone')).status);
    });

    test('search: people by name only unless the searcher manages users; only files the searcher may open', async () => {
        await pool.query(
            `INSERT INTO core_file_uploads (file_name, original_name, file_path, file_type, file_size, uploaded_by)
             VALUES ('p1', 'private-person.txt', '/x/p1', 'text/plain', 1, ?)`, [ids.boss]);
        const plain = await get('/search?q=person', 'ann');
        expect(plain.status).toBe(200);
        expect(JSON.stringify(plain.body)).not.toContain('@example.org');
        expect(JSON.stringify(plain.body)).not.toContain('private-person.txt');
        expect(JSON.stringify(plain.body)).not.toContain('"gone"');
        const managed = JSON.stringify((await get('/search?q=person', 'boss')).body);
        expect(managed).toContain('bob@example.org');
        expect(managed).toContain('private-person.txt');
    });

    test('a file with no record is only for administrators', async () => {
        const files = require('../src/core/services/fileService');
        await files.initializeUploadsDirectory();
        const name = `no-record-${process.pid}.txt`;
        fs.writeFileSync(files.getFilePath(name), 'left behind');
        try {
            expect((await get(`/files/${name}`, 'ann')).status).toBe(403);
            expect((await get(`/files/${name}`, 'boss')).status).toBe(200);
        } finally {
            fs.unlinkSync(files.getFilePath(name));
        }
    });

    test('only administrators send mail through the server', async () => {
        const res = await request(app).post(`${API}/email/send-local-mail`).set(bearer(tokenFor('ann')))
            .send({ to: 'someone@example.org', subject: 's', body: 'b' });
        expect(res.status).toBe(403);
    });

    test('refresh tokens are stored as digests, and stored ones are converted', async () => {
        const { tokenDigest, digestStoredTokens } = require('../src/core/services/tokenDigest');
        const token = jwt.signRefreshToken({ sub: ids.ann, username: 'ann' });
        await pool.query('INSERT INTO core_refresh_tokens (user_id, token, expires_at, revoked) VALUES (?, ?, ?, 0)',
            [ids.ann, token, new Date(Date.now() + 3600e3)]);
        await digestStoredTokens(pool);
        await digestStoredTokens(pool);
        const stored = (await pool.query('SELECT token FROM core_refresh_tokens WHERE user_id = ?', [ids.ann])).map((r) => r.token);
        expect(stored).toEqual([tokenDigest(token)]);
        const renewed = await request(app).post(`${API}/auth/refresh`).send({ refreshToken: token });
        expect(renewed.status).toBe(200);
        // the stored digest is not itself a token
        expect((await request(app).post(`${API}/auth/refresh`).send({ refreshToken: tokenDigest(token) })).status).toBe(401);
    });

    test('only those who manage users choose who gets the facility e-mails', async () => {
        const { recipientIds } = require('../src/core/services/notificationRecipients');
        const save = (name, list) => request(app).put(`${API}/user-preferences`).set(bearer(tokenFor(name)))
            .send({ ticket_notification_user_ids: list });
        await save('boss', `${ids.bob}`);
        await save('ann', `${ids.ann}`);
        expect(await recipientIds(pool, 'ticket_notification_user_ids')).toEqual(expect.arrayContaining([ids.bob]));
        expect(await recipientIds(pool, 'ticket_notification_user_ids')).not.toContain(ids.ann);
        // a row left by somebody who does not manage users does not count
        await pool.query(`INSERT INTO setup_user_preferences (user_id, project_info_user_ids) VALUES (?, ?)
                          ON DUPLICATE KEY UPDATE project_info_user_ids = VALUES(project_info_user_ids)`, [ids.ann, `${ids.ann}`]);
        expect(await recipientIds(pool, 'project_info_user_ids')).toEqual([]);
        const seen = (await get('/user-preferences', 'ann')).body;
        expect(JSON.stringify(seen)).not.toMatch(/"ticket_notification_user_ids":"/);
    });

    test('the request log keeps no secret from a link', () => {
        const { redactUrl } = require('../src/core/services/logger');
        const hex = 'a1'.repeat(24);
        expect(redactUrl(`/api/x/jobs/7/report/${hex}/index.html`)).toBe('/api/x/jobs/7/report/[redacted]/index.html');
        expect(redactUrl(`/api/x/jobs/7/download-all/${hex}`)).toBe('/api/x/jobs/7/download-all/[redacted]');
        expect(redactUrl(`/api/auth/verify-reset-token/${hex}?a=1`)).toBe('/api/auth/verify-reset-token/[redacted]?a=1');
        expect(redactUrl('/api/files/a.png?token=abc.def&x=1')).toBe('/api/files/a.png?token=[redacted]&x=1');
        expect(redactUrl('/api/users/12345')).toBe('/api/users/12345');
    });
});
