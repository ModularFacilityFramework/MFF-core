// A module's sandboxed report must keep its inner frames and its new tabs: helmet's X-Frame-Options and
// Cross-Origin-Opener-Policy are left off such a page, and off nothing else. The real app is loaded; the module is only
// an entry in the registry plus a stand-in router, and none of these requests needs the database.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const express = require('express');
const request = require('supertest');
const app = require('../src/core/index');
const { registerModule, setPublicRoutes, setQueryTokenRoutes } = require('../src/core/services/moduleRegistry');
const { hasNoOrigin } = require('../src/core/services/sandboxedPages');

const base = `${process.env.API_BASE_PATH}/reports-mod`;
const REPORT_CSP = 'sandbox allow-scripts allow-popups allow-downloads';

beforeAll(() => {
    registerModule({ id: 'reports-mod', label: 'Reports', version: '1', mountPath: '/reports-mod' });
    setPublicRoutes('reports-mod', [{ method: 'GET', path: '/jobs/:id/report/:ticket/*' }]);
    setQueryTokenRoutes('reports-mod', [{ method: 'GET', path: '/view/:id' }]);
    const router = express.Router();
    router.use((req, res) => {
        const csp = req.query.csp === undefined ? REPORT_CSP : req.query.csp;
        // The way a proxy answers: headers handed straight to writeHead.
        if (req.query.direct) { res.writeHead(200, { 'content-security-policy': csp }); return res.end('ok'); }
        if (csp) res.setHeader('Content-Security-Policy', csp);
        return res.send('ok');
    });
    app.use(base, router);
});

const get = (path, query = {}) => request(app).get(`${base}${path}`).query(query);
const blocking = (res) => [res.headers['x-frame-options'], res.headers['cross-origin-opener-policy']];
const OFF = [undefined, undefined];
const ON = ['SAMEORIGIN', 'same-origin'];

test('a sandboxed report, its nested plot included, carries neither blocking header and keeps the rest', async () => {
    for (const path of ['/jobs/1/report/TICKET/index.html', '/jobs/1/report/TICKET/.plots/plddt_plot.html', '/view/7']) {
        for (const query of [{}, { direct: '1' }]) {
            const res = await get(path, query);
            expect([path, res.status, ...blocking(res)]).toEqual([path, 200, ...OFF]);
            expect(res.headers['content-security-policy']).toBe(REPORT_CSP);
            expect(res.headers['x-content-type-options']).toBe('nosniff');
            expect(res.headers['strict-transport-security']).toBeDefined();
        }
    }
});

test('a page that is not cut off from the origin keeps both', async () => {
    for (const csp of ['', "default-src 'self'", 'sandbox allow-scripts allow-same-origin']) {
        const res = await get('/jobs/1/report/TICKET/index.html', { csp });
        expect([csp, ...blocking(res)]).toEqual([csp, ...ON]);
    }
});

test('a sandboxed answer anywhere else keeps both', async () => {
    for (const path of ['/jobs/1', '/jobs/1/report/TICKET', '/view/7/more']) {
        expect([path, ...blocking(await get(path))]).toEqual([path, ...ON]);
    }
    const posted = await request(app).post(`${base}/jobs/1/report/TICKET/index.html`);
    expect(blocking(posted)).toEqual(ON);
    // core's own routes are untouched
    expect(blocking(await request(app).get(`${process.env.API_BASE_PATH}/health`))).toEqual(ON);
});

test('reading a policy', () => {
    expect(hasNoOrigin('sandbox')).toBe(true);
    expect(hasNoOrigin("default-src 'none'; SANDBOX Allow-Scripts")).toBe(true);
    expect(hasNoOrigin(["frame-ancestors 'self'", 'sandbox allow-forms'])).toBe(true);
    expect(hasNoOrigin("frame-ancestors 'self', sandbox")).toBe(true);
    expect(hasNoOrigin('sandbox allow-same-origin')).toBe(false);
    expect(hasNoOrigin("default-src 'self' https://sandbox.example.org")).toBe(false);
    expect(hasNoOrigin(undefined)).toBe(false);
});
