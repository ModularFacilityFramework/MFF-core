// A sandboxed page (CSP "sandbox" without allow-same-origin) sends "Origin: null" on its module scripts and fetches.
// With CORS_ORIGINS set, core's CORS step must let those READS reach a module's publicRoutes, adding no CORS header of
// its own, and must keep refusing every other request from an origin it does not list. The real app is loaded; the
// module is only an entry in the registry plus a stand-in router, and none of these requests needs the database.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
process.env.CORS_ORIGINS = 'https://facility.example.org';

const express = require('express');
const request = require('supertest');
const app = require('../src/core/index');
const { registerModule, setPublicRoutes } = require('../src/core/services/moduleRegistry');

const base = `${process.env.API_BASE_PATH}/pics`;
const report = `${base}/jobs/1/report/TICKET`;

beforeAll(() => {
    registerModule({ id: 'pics', label: 'Pics', version: '1', mountPath: '/pics' });
    setPublicRoutes('pics', [{ method: 'GET', path: '/jobs/:id/report/:ticket/*' }]);
    const router = express.Router();
    router.use((req, res) => {
        res.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.json({ reached: true });
    });
    app.use(base, router);
});

const send = (method, path, origin) => {
    const r = request(app)[method](path);
    return origin === undefined ? r : r.set('Origin', origin);
};

describe('Origin: null and a module\'s publicRoutes', () => {
    test('a read reaches the module, and the module\'s own headers arrive unchanged', async () => {
        for (const method of ['get', 'head']) {
            const res = await send(method, `${report}/js/app.js?v=2`, 'null');
            expect([method, res.status]).toEqual([method, 200]);
            expect(res.headers['access-control-allow-origin']).toBe('*');
            expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
            expect(res.headers['content-security-policy']).toBe('sandbox allow-scripts');
            expect(res.headers['x-content-type-options']).toBe('nosniff');
            expect(res.headers['access-control-allow-credentials']).toBeUndefined();
        }
    });
    test('core adds no CORS header of its own to it', async () => {
        const quiet = express.Router();
        quiet.use((req, res) => res.json({ reached: true }));
        setPublicRoutes('quiet', [{ method: 'GET', path: '/open/*' }]);
        registerModule({ id: 'quiet', label: 'Quiet', version: '1', mountPath: '/quiet' });
        app.use(`${process.env.API_BASE_PATH}/quiet`, quiet);
        const res = await send('get', `${process.env.API_BASE_PATH}/quiet/open/a`, 'null');
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
    test('everything else from "null" is refused as before', async () => {
        const refused = [
            ['post', `${report}/js/app.js`], ['put', `${report}/x`], ['delete', `${report}/x`], ['options', `${report}/x`],
            ['get', `${base}/jobs/1`], ['get', `${base}/jobs/1/report/TICKET`],
            ['get', `${report}/../../../data`], ['get', `${report}/..;/data`],
            ['get', `${process.env.API_BASE_PATH}/nomodule/jobs/1/report/TICKET/x`],
            ['get', `${process.env.API_BASE_PATH}/picsx/jobs/1/report/TICKET/x`],
            ['get', `${process.env.API_BASE_PATH}/health`], ['post', `${process.env.API_BASE_PATH}/auth/login`]
        ];
        for (const [method, path] of refused) {
            const res = await send(method, path, 'null');
            expect([method, path, res.status, res.body.reached]).toEqual([method, path, 500, undefined]);
        }
    });
    test('another site\'s origin is refused on the public route too', async () => {
        expect((await send('get', `${report}/a.js`, 'https://evil.example.com')).status).toBe(500);
    });
    test('a listed origin and a request with no Origin work as before', async () => {
        expect((await send('get', `${report}/a.js`, 'https://facility.example.org')).status).toBe(200);
        expect((await send('get', `${report}/a.js`)).status).toBe(200);
        const health = await send('get', `${process.env.API_BASE_PATH}/health`, 'https://facility.example.org');
        expect(health.headers['access-control-allow-origin']).toBe('https://facility.example.org');
    });
});
