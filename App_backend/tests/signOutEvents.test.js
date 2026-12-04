// "This user's sign-in has ended" (coreApi.onUserSignOut): which core routes tell a module, with whose user id, and
// that a module's handler can never hold one of them up. Real routes, real auth middleware and real tokens; only the
// database and the mail are stand-ins.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const jwt = require('jsonwebtoken');

const db = { users: {}, tokens: [], resets: [], mode: 'predetermined' };
const resetDb = () => {
    db.users = {
        1: { username: 'admin', roles: ['administrator'], status: 'active', account_type: 'standard', registration_pending: 0 },
        5: { username: 'alice', roles: ['facility_user'], status: 'active', account_type: 'standard', registration_pending: 0 }
    };
    db.tokens = [];
    db.resets = [];
};

const fakeQuery = async (sql, params = []) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.includes('FROM setup_users u LEFT JOIN') || (q.includes('FROM setup_users u') && !q.includes('REGEXP'))) {
        const u = db.users[params[0]];
        return u ? u.roles.map((role) => ({ ...u, id: Number(params[0]), role, group_id: null, email: `${u.username}@x` })) : [];
    }
    if (q.startsWith('SELECT') && q.includes('FROM core_refresh_tokens WHERE token = ?')) {
        return db.tokens.filter((t) => t.token === params[0]).map((t) => ({ ...t }));
    }
    if (q.startsWith('UPDATE core_refresh_tokens SET revoked = 1')) {
        const key = q.endsWith('WHERE id = ?') ? 'id' : q.endsWith('WHERE user_id = ?') ? 'user_id' : 'token';
        db.tokens.filter((t) => t[key] === params[0]).forEach((t) => { t.revoked = 1; });
        return {};
    }
    if (q.startsWith('INSERT INTO core_refresh_tokens')) {
        db.tokens.push({ id: db.tokens.length + 1, user_id: params[0], token: params[1], expires_at: params[2], revoked: 0 });
        return {};
    }
    if (q.includes('FROM setup_password_resets WHERE token_hash = ?')) return db.resets.map((r) => ({ ...r }));
    if (q.includes('FROM core_deployment_mode')) return [{ mode: db.mode }];
    if (q.includes("REGEXP '^tester[0-9]+$'")) {
        if (q.startsWith('UPDATE')) return { affectedRows: 2 };
        return [{ id: 21, username: 'tester001', role: 'facility_user' }, { id: 22, username: 'tester002', role: 'facility_user' }];
    }
    if (/^SELECT .* FROM setup_users WHERE id = \?$/.test(q)) {
        const u = db.users[params[0]];
        return u ? [{ ...u, id: Number(params[0]), email: `${u.username}@x`, first_name: 'A', last_name: 'B' }] : [];
    }
    return [];
};

jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));
jest.mock('../src/core/services/emailService', () => ({ sendEmail: async () => {}, sendLocalMail: async () => {} }));

const express = require('express');
const request = require('supertest');
const config = require('../src/core/config/app');
const signOutEvents = require('../src/core/services/signOutEvents');
const { createSignOutEvents } = signOutEvents;
const { signAccessToken, signRefreshToken } = require('../src/core/services/jwtService');
const predetermined = require('../src/core/services/predeterminedUsers');
const { tokenDigest } = require('../src/core/services/tokenDigest');

const app = express();
app.use(express.json());
app.use('/auth', require('../src/core/routes/authRoutes'));
app.use('/auth', require('../src/core/setup/routes/passwordRoutes'));
app.use('/users', require('../src/core/setup/routes/userRoutes'));

const told = [];
let handlerMode = 'ok';
signOutEvents.register('desk', async (event) => {
    told.push(event);
    if (handlerMode === 'throw') throw new Error('desk broke');
    if (handlerMode === 'hang') await new Promise(() => {});
});

const asAdmin = (req) => req.set('Authorization', `Bearer ${signAccessToken({ sub: 1, username: 'admin' })}`);
const store = (userId, token, { expiresAt = new Date(Date.now() + 3600e3), revoked = 0 } = {}) => {
    db.tokens.push({ id: db.tokens.length + 1, user_id: userId, token: tokenDigest(token), expires_at: expiresAt, revoked });
    return token;
};
const liveToken = (userId = 5) => signRefreshToken({ sub: userId, username: 'alice' });
const expiredToken = (userId = 5, secret = config.jwtRefreshSecret) =>
    jwt.sign({ sub: userId, username: 'alice', exp: Math.floor(Date.now() / 1000) - 60 }, secret, { algorithm: 'HS256' });
const settle = () => new Promise((resolve) => setImmediate(resolve));

let consoleError;
beforeAll(() => { consoleError = jest.spyOn(console, 'error').mockImplementation(() => {}); });
afterAll(() => consoleError.mockRestore());
beforeEach(() => { resetDb(); told.length = 0; handlerMode = 'ok'; });

describe('the events themselves', () => {
    const quiet = () => { const warnings = []; return { warnings, logger: { warn: (fields, message) => warnings.push(message) } }; };

    test('every handler is told { userId, reason }, each with its own copy; a throw stops nobody else', async () => {
        const { warnings, logger } = quiet();
        const events = createSignOutEvents({ logger });
        const got = [];
        events.register('a', (e) => { e.userId = 999; throw new Error('boom'); });
        events.register('a', async (e) => { got.push(['a2', e]); });
        events.register('b', (e) => { got.push(['b', e]); });
        await events.emit('7', 'logout');
        expect(got).toEqual([['a2', { userId: 7, reason: 'logout' }], ['b', { userId: 7, reason: 'logout' }]]);
        expect(warnings).toEqual(["module 'a': its sign-out handler failed"]);
    });

    test('only a real user id is passed on', async () => {
        const events = createSignOutEvents(quiet());
        const got = jest.fn();
        events.register('a', got);
        for (const id of [null, undefined, 0, -3, 1.5, 'x']) await events.emit(id, 'logout');
        expect(got).not.toHaveBeenCalled();
    });

    test('a handler must be a function, and a skipped module is forgotten', async () => {
        const events = createSignOutEvents(quiet());
        expect(() => events.register('a', 'nope')).toThrow(/must be a function/);
        const got = jest.fn();
        events.register('a', got);
        events.unregisterModule('a');
        await events.emit(5, 'logout');
        expect(got).not.toHaveBeenCalled();
    });

    test('a handler that does not finish is logged, and emit does not wait on the caller\'s behalf', async () => {
        const { warnings, logger } = quiet();
        const events = createSignOutEvents({ logger, slowMs: 20 });
        events.register('slow', () => new Promise((resolve) => setTimeout(resolve, 80)));
        await events.emit(5, 'logout');
        expect(warnings).toEqual(["module 'slow': its sign-out handler has not finished after 20 ms"]);
    });
});

describe('signing out', () => {
    test('two sign-ins made in the same second are two different tokens', () => {
        expect(liveToken()).not.toBe(liveToken());
    });

    test('logout tells the module who signed out, with no access token at all (it may have expired)', async () => {
        const token = store(5, liveToken());
        const res = await request(app).post('/auth/logout').send({ refreshToken: token });
        expect(res.status).toBe(200);
        expect(told).toEqual([{ userId: 5, reason: 'logout' }]);
        expect(db.tokens[0].revoked).toBe(1);
    });

    test('the user comes from the stored sign-in, even after the refresh token itself has expired', async () => {
        const token = store(5, expiredToken(), { expiresAt: new Date(Date.now() - 1000) });
        await request(app).post('/auth/logout').send({ refreshToken: token });
        expect(told).toEqual([{ userId: 5, reason: 'logout' }]);
    });

    test('a token core never issued tells nobody', async () => {
        const res = await request(app).post('/auth/logout').send({ refreshToken: liveToken() });
        expect(res.status).toBe(200);
        expect(told).toEqual([]);
    });

    test.each(['throw', 'hang'])('a handler that does "%s" does not block logout', async (mode) => {
        handlerMode = mode;
        const token = store(5, liveToken());
        const res = await request(app).post('/auth/logout').send({ refreshToken: token }).timeout(3000);
        expect(res.status).toBe(200);
        expect(db.tokens[0].revoked).toBe(1);
        expect(told).toHaveLength(1);
        await settle();
    });
});

describe('a sign-in that cannot be renewed', () => {
    test('an expired refresh token that core issued: told once', async () => {
        const token = store(5, expiredToken(), { expiresAt: new Date(Date.now() - 1000) });
        expect((await request(app).post('/auth/refresh').send({ refreshToken: token })).status).toBe(401);
        expect((await request(app).post('/auth/refresh').send({ refreshToken: token })).status).toBe(401);
        expect(told).toEqual([{ userId: 5, reason: 'expired' }]);
    });

    test('an expired token core never stored, or one signed by somebody else, tells nobody', async () => {
        await request(app).post('/auth/refresh').send({ refreshToken: expiredToken() });
        const forged = store(5, jwt.sign({ sub: 5 }, 'x'.repeat(40), { algorithm: 'HS256' }));
        await request(app).post('/auth/refresh').send({ refreshToken: forged });
        expect(told).toEqual([]);
    });

    test('run out by the stored date: told once', async () => {
        const token = store(5, liveToken(), { expiresAt: new Date(Date.now() - 1000) });
        await request(app).post('/auth/refresh').send({ refreshToken: token });
        await request(app).post('/auth/refresh').send({ refreshToken: token });
        expect(told).toEqual([{ userId: 5, reason: 'expired' }]);
    });

    test('a revoked token (already reported, or replaced by a renewal) tells nobody', async () => {
        const token = store(5, liveToken(), { revoked: 1 });
        expect((await request(app).post('/auth/refresh').send({ refreshToken: token })).status).toBe(401);
        expect(told).toEqual([]);
    });

    test('a normal renewal tells nobody', async () => {
        const token = store(5, liveToken());
        expect((await request(app).post('/auth/refresh').send({ refreshToken: token })).status).toBe(200);
        expect(told).toEqual([]);
    });

    test('renewal refused because the account may no longer sign in', async () => {
        db.users[5].status = 'inactive';
        const token = store(5, liveToken());
        expect((await request(app).post('/auth/refresh').send({ refreshToken: token })).status).toBe(401);
        expect(told).toEqual([{ userId: 5, reason: 'deactivated' }]);
    });
});

describe('ended by an administrator or a password reset', () => {
    test('deactivating (the status route) tells; activating does not', async () => {
        expect((await asAdmin(request(app).put('/users/5/status')).send({ status: 'inactive' })).status).toBe(200);
        expect(told).toEqual([{ userId: 5, reason: 'deactivated' }]);
        told.length = 0;
        expect((await asAdmin(request(app).put('/users/5/status')).send({ status: 'active' })).status).toBe(200);
        expect((await asAdmin(request(app).post('/users/5/activate')).send({})).status).toBe(200);
        expect(told).toEqual([]);
    });

    test('the edit form: deactivated, or made no-login, tells; another edit does not', async () => {
        expect((await asAdmin(request(app).put('/users/5')).send({ first_name: 'New' })).status).toBe(200);
        expect((await asAdmin(request(app).put('/users/5')).send({ status: 'active' })).status).toBe(200);
        expect(told).toEqual([]);
        expect((await asAdmin(request(app).put('/users/5')).send({ status: 'inactive' })).status).toBe(200);
        expect((await asAdmin(request(app).put('/users/5')).send({ account_type: 'no_login' })).status).toBe(200);
        expect(told).toEqual([{ userId: 5, reason: 'deactivated' }, { userId: 5, reason: 'deactivated' }]);
    });

    test('deleting the account tells; deleting an unknown one does not', async () => {
        expect((await asAdmin(request(app).delete('/users/77'))).status).toBe(404);
        expect(told).toEqual([]);
        expect((await asAdmin(request(app).delete('/users/5'))).status).toBe(200);
        expect(told).toEqual([{ userId: 5, reason: 'deleted' }]);
    });

    test('a refused request (not an administrator) tells nobody', async () => {
        const res = await request(app).put('/users/1/status')
            .set('Authorization', `Bearer ${signAccessToken({ sub: 5, username: 'alice' })}`).send({ status: 'inactive' });
        expect(res.status).toBe(403);
        expect(told).toEqual([]);
    });

    test('a password reset tells; a bad or used reset link does not', async () => {
        const body = { token: 'a'.repeat(64), password: 'Str0ngPassword' };
        expect((await request(app).post('/auth/reset-password').send(body)).status).toBe(400);
        db.resets = [{ id: 1, user_id: 5, expires_at: new Date(Date.now() + 60e3), used: 1 }];
        expect((await request(app).post('/auth/reset-password').send(body)).status).toBe(400);
        expect(told).toEqual([]);
        db.resets = [{ id: 1, user_id: 5, expires_at: new Date(Date.now() + 60e3), used: 0 }];
        expect((await request(app).post('/auth/reset-password').send(body)).status).toBe(200);
        expect(told).toEqual([{ userId: 5, reason: 'password_changed' }]);
    });

    test('tester accounts: new passwords and closing their logins tell; opening them does not', async () => {
        const before = process.env.FRONTEND_URL;
        process.env.FRONTEND_URL = 'https://facility.example.org';
        try {
            const pool = require('../src/core/config/database');
            await predetermined.resetPredeterminedTesterPasswords(pool);
            expect(told).toEqual([{ userId: 21, reason: 'password_changed' }, { userId: 22, reason: 'password_changed' }]);
            told.length = 0;
            await predetermined.setTesterLoginStatus(pool, true);
            expect(told).toEqual([]);
            await predetermined.setTesterLoginStatus(pool, false);
            expect(told).toEqual([{ userId: 21, reason: 'deactivated' }, { userId: 22, reason: 'deactivated' }]);
        } finally {
            if (before === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = before;
        }
    });
});
