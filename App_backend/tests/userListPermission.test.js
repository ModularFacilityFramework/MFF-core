// /auth/me tells the frontend whether this user may read the list of accounts, by the very rule GET /users applies
// (SUPERUSER_ROLE included), so the frontend never asks when the answer would be 403.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
process.env.SUPERUSER_ROLE = 'facility_superuser';

const users = { 1: ['developer'], 2: ['administrator'], 3: ['facility_user'], 4: ['facility_manager'], 5: ['facility_superuser'], 6: ['facility_staff'] };
const fakeQuery = async (sql, params = []) => {
    if (sql.includes('FROM setup_users u')) {
        const roles = users[params[0]];
        return roles ? roles.map((role) => ({ id: params[0], username: `u${params[0]}`, status: 'active', account_type: 'standard', registration_pending: 0, role, group_id: null, email: 'a@x' })) : [];
    }
    if (sql.includes('totp_enabled FROM setup_users WHERE id = ?')) return [{ id: params[0], username: `u${params[0]}`, status: 'active', totp_enabled: 0 }];
    if (sql.includes('COUNT(')) return [{ total: 0 }];
    return [];
};
jest.mock('../src/core/config/database', () => ({
    getConnection: async () => ({ query: (sql, params) => fakeQuery(sql, params), release: () => {} }),
    query: (sql, params) => fakeQuery(sql, params)
}));

const express = require('express');
const request = require('supertest');
const { signAccessToken } = require('../src/core/services/jwtService');

const app = express();
app.use(express.json());
app.use('/auth', require('../src/core/routes/authRoutes'));
app.use('/users', require('../src/core/setup/routes/userRoutes'));

const get = (url, id) => request(app).get(url).set('Authorization', `Bearer ${signAccessToken({ sub: id, username: `u${id}` })}`);

test.each([
    [1, 'developer', true], [2, 'administrator', true], [3, 'facility_user', false],
    [4, 'facility_manager', false], [5, 'the superuser role', true], [6, 'facility_staff', false]
])('user %i (%s): /auth/me says %s, and GET /users agrees', async (id, role, may) => {
    const me = await get('/auth/me', id);
    expect(me.status).toBe(200);
    expect(me.body.user.can_list_users).toBe(may);
    expect((await get('/users', id)).status).toBe(may ? 200 : 403);
});
