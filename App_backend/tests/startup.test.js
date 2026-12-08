// A start that answers within seconds: files read together beforehand, and the server listening while modules load.
require('./testEnv').ensureTestEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createStartupGate } = require('../src/core/services/startupGate');
const startupWarm = require('../src/core/services/startupWarm');
const { loadModulesSteadily, moduleFolders } = require('../src/core/services/moduleLoader');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mff-startup-'));

describe('while the modules are still loading', () => {
    const gate = createStartupGate({ apiBasePath: '/api' });
    const app = express();
    app.use(gate.middleware);
    app.use((req, res) => res.json({ ok: true }));

    it('answers what no module has a part in, and says "starting" to everything else', async () => {
        gate.begin();
        for (const open of ['/api/health', '/api/config', '/api/app-version', '/api/auth/me', '/api/auth/login', '/api/auth/mfa/verify-totp', '/api/page-state/x', '/api/modules-management/job']) {
            expect([open, (await request(app).get(open)).status]).toEqual([open, 200]);
        }
        for (const closed of ['/api/modules', '/api/modules-management', '/api/auth/logout', '/api/projects', '/api/user-help', '/api/users/3', '/api/somemodule/things', '/api/healthy']) {
            const res = await request(app).get(closed);
            expect([closed, res.status]).toEqual([closed, 503]);
            expect(res.body.starting).toBe(true);
            expect(res.headers['retry-after']).toBe('2');
        }
    });

    it('lets everything through once they are loaded', async () => {
        gate.ready();
        expect((await request(app).get('/api/modules')).status).toBe(200);
        expect(gate.starting()).toBe(false);
    });
});

describe('the files of the last start', () => {
    it('are listed with the package files, core and modules apart, and read together', async () => {
        const dir = tmp();
        const modules = path.join(dir, 'modules') + path.sep;
        const lib = path.join(dir, 'node_modules', '@scope', 'lib');
        const own = path.join(modules, 'one', 'backend');
        fs.mkdirSync(lib, { recursive: true });
        fs.mkdirSync(own, { recursive: true });
        for (const f of [path.join(lib, 'index.js'), path.join(lib, 'package.json'), path.join(own, 'index.js')]) fs.writeFileSync(f, '{}');
        const file = path.join(dir, 'list.json');
        startupWarm.remember([path.join(lib, 'index.js'), path.join(own, 'index.js'), path.join(dir, 'gone.js')], { file, modulesDir: modules });
        const list = startupWarm.readList(file);
        expect(list.core).toEqual(expect.arrayContaining([path.join(lib, 'index.js'), path.join(lib, 'package.json')]));
        expect(list.modules).toEqual([path.join(own, 'index.js')]);
        expect(await startupWarm.readAll(list.core)).toBe(2);   // the one that is gone is passed over
        expect(() => startupWarm.warm('core', file)).not.toThrow();
        await expect(startupWarm.warmAsync('modules', file)).resolves.toBeUndefined();
    });

    it('may be missing or broken: the start goes on', async () => {
        const dir = tmp();
        fs.writeFileSync(path.join(dir, 'broken.json'), 'not json');
        expect(startupWarm.readList(path.join(dir, 'broken.json'))).toEqual({ core: [], modules: [] });
        expect(() => startupWarm.warm('core', path.join(dir, 'none.json'))).not.toThrow();
        await expect(startupWarm.warmAsync('core', path.join(dir, 'none.json'))).resolves.toBeUndefined();
    });
});

describe('modules loaded one at a time', () => {
    const fixtures = () => {
        const dir = tmp();
        for (const id of ['alpha', 'beta']) {
            fs.mkdirSync(path.join(dir, id));
            fs.writeFileSync(path.join(dir, id, 'module.manifest.json'), JSON.stringify({ id, label: id, mountPath: `/${id}`, backendEntry: 'index.js' }));
            fs.writeFileSync(path.join(dir, id, 'index.js'), `module.exports = () => ({ router: (req, res) => res.end('${id}'), moduleId: '${id}', label: '${id}' });`);
        }
        fs.mkdirSync(path.join(dir, 'not-a-module'));
        return dir;
    };
    const coreApi = { apiBasePath: '/api', authenticateToken: (req, res, next) => next(), authenticateTokenFromHeaderOrQuery: (req, res, next) => next() };

    it('gives the process a turn between two, and says how far it is', async () => {
        const dir = fixtures();
        expect(moduleFolders(dir).map((m) => m.name)).toEqual(['alpha', 'beta']);
        const mounted = [];
        const seen = [];
        let turns = 0;
        const timer = setInterval(() => { turns += 1; }, 1);
        const all = await loadModulesSteadily({ use: (prefix) => mounted.push(prefix) }, coreApi, { dir, onProgress: (p) => seen.push(`${p.done}/${p.total} ${p.name}`) });
        clearInterval(timer);
        expect(all).toBe(true);
        expect(mounted).toEqual(['/api/alpha', '/api/beta']);
        expect(seen).toEqual(['0/2 alpha', '1/2 beta', '2/2 null']);
        expect(turns).toBeGreaterThan(0);
    });

    it('stops loading when the server is told to stop', async () => {
        const mounted = [];
        const all = await loadModulesSteadily({ use: (prefix) => mounted.push(prefix) }, coreApi, { dir: fixtures(), shouldStop: () => mounted.length >= 1 });
        expect(all).toBe(false);
        expect(mounted).toEqual(['/api/alpha']);
    });
});
