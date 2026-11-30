// The apps origin as index.js sets it up: the real app and its second app with both settings in the environment, and
// the backend refusing to start on a bad pair. No database is needed: none of these requests, and no refused start,
// reaches one.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
Object.assign(process.env, {
    APPS_ORIGIN: 'https://facility.example.org:8443', APPS_BACKEND_PORT: '5999', BACKEND_PORT: '5998',
    FRONTEND_URL: 'https://facility.example.org/app', CORS_ORIGINS: 'https://facility.example.org'
});

const path = require('path');
const { spawnSync } = require('child_process');
const request = require('supertest');
const app = require('../src/core/index');

const base = process.env.API_BASE_PATH;

describe('the real app with an apps origin', () => {
    test('has a second app that serves none of core', async () => {
        expect(app.appsListener.origin).toBe('https://facility.example.org:8443');
        expect(app.appsListener.port).toBe(5999);
        for (const [method, target] of [['get', `${base}/health`], ['get', `${base}/config`], ['get', `${base}/modules`],
            ['post', `${base}/auth/login`], ['get', `${base}/auth/me`], ['get', `${base}/public-files/x.png`],
            ['get', `${base}/files/x`], ['get', `${base}/users`], ['get', '/']]) {
            const res = await request(app.appsListener.app)[method](target);
            expect([method, target, res.status]).toEqual([method, target, 404]);
            expect(res.headers['content-security-policy']).toBe('frame-ancestors https://facility.example.org \'self\'');
            expect(res.headers['x-frame-options']).toBeUndefined();
        }
    });
    test('has no CORS there: no Allow-Origin, and no refusal of an unlisted origin by that step', async () => {
        for (const origin of ['https://facility.example.org', 'https://facility.example.org:8443']) {
            const res = await request(app.appsListener.app).options(`${base}/health`).set('Origin', origin).set('Access-Control-Request-Method', 'POST');
            expect(res.status).toBe(404);
            expect(Object.keys(res.headers).filter((h) => h.startsWith('access-control-'))).toEqual([]);
        }
    });
    test('leaves the app\'s own port as it was: its frame header and its CORS list', async () => {
        const res = await request(app).get(`${base}/health`).set('Origin', 'https://facility.example.org');
        expect(res.status).toBe(200);
        expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
        expect(res.headers['access-control-allow-origin']).toBe('https://facility.example.org');
        // the apps origin is not one of the app's origins: its pages cannot call the app
        expect((await request(app).post(`${base}/auth/login`).set('Origin', 'https://facility.example.org:8443')).status).toBe(500);
    });
});

describe('a bad pair stops the backend', () => {
    test.each([
        ['one setting alone', { APPS_BACKEND_PORT: '' }, /set both, or neither/],
        ['the app\'s own origin', { APPS_ORIGIN: 'https://facility.example.org' }, /must differ from the app's own address/],
        ['the backend\'s own port', { APPS_BACKEND_PORT: '5998' }, /differ from BACKEND_PORT/],
        ['no app address', { FRONTEND_URL: '', CORS_ORIGINS: '' }, /FRONTEND_URL or CORS_ORIGINS/]
    ])('%s', (_name, change, message) => {
        const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'src', 'core', 'index.js')], {
            env: { ...process.env, ...change }, encoding: 'utf8', timeout: 30000
        });
        expect(run.status).not.toBe(0);
        expect(run.signal).toBeNull();
        expect(run.stderr).toMatch(message);
    });
});
