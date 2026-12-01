// What GET /app-version says (services/appVersionService.js): pages left open reload on it. Needs no database.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createAppVersionService } = require('../src/core/services/appVersionService');

describe('app version', () => {
    let dir;
    const write = (entries, { index = true, mtime } = {}) => {
        fs.mkdirSync(dir, { recursive: true });
        const manifest = path.join(dir, 'asset-manifest.json');
        fs.writeFileSync(manifest, JSON.stringify({ files: {}, entrypoints: entries }));
        if (mtime) fs.utimesSync(manifest, mtime, mtime);
        if (index) fs.writeFileSync(path.join(dir, 'index.html'), '<html></html>');
    };
    const entries = ['static/css/main.aaaa1111.css', 'static/js/main.bbbb2222.js'];
    const make = (more = {}) => createAppVersionService({ buildDir: dir, revision: '10', ...more });
    beforeEach(() => { dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mff-version-')), 'build'); });
    afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

    test('nothing while there is no complete build', () => {
        const service = make();
        expect(service.get()).toEqual({ version: null, assets: null, updating: false });
        write(entries, { index: false });                              // a build being written
        expect(service.get().version).toBeNull();
        fs.writeFileSync(path.join(dir, 'index.html'), 'x');
        expect(service.get()).toEqual({ version: expect.stringMatching(/^[0-9a-f]{16}$/), assets: entries, updating: false });
        fs.writeFileSync(path.join(dir, 'asset-manifest.json'), '{ half');
        fs.utimesSync(path.join(dir, 'asset-manifest.json'), new Date(1), new Date(1));
        expect(service.get().version).toBeNull();
        write(['static/js/bundle.js']);
        expect(make().get().version).toBeNull();
    });

    test('the version stays over a restart and changes with a build, a core update or a module version', () => {
        const at = new Date('2026-01-02T10:00:00Z');
        write(entries, { mtime: at });
        const modules = [{ id: 'b', version: '1.0.0' }, { id: 'a', version: '2.0.0' }];
        const first = make({ modules: () => modules }).get().version;
        expect(make({ modules: () => [...modules].reverse() }).get().version).toBe(first);   // a restart
        expect(make({ modules: () => modules, revision: '11' }).get().version).not.toBe(first);
        expect(make({ modules: () => [{ id: 'a', version: '2.0.1' }, modules[0]] }).get().version).not.toBe(first);
        const service = make({ modules: () => modules });
        write(entries, { mtime: new Date('2026-01-02T11:00:00Z') });   // the same files built again
        expect(service.get().version).not.toBe(first);
        write(['static/js/main.cccc3333.js'], { mtime: new Date('2026-01-02T12:00:00Z') });
        expect(service.get().assets).toEqual(['static/js/main.cccc3333.js']);
    });

    test('updating while a module job is not finished, a restart still owed by hand included', () => {
        write(entries);
        let current = null;
        const service = make({ job: () => current, startedAt: 1000 });
        expect(service.get().updating).toBe(false);
        for (const status of ['updating', 'building', 'swapping', 'restarting']) {
            current = { status };
            expect([status, service.get().updating]).toEqual([status, true]);
        }
        for (const status of ['done', 'failed']) {
            current = { status, finishedAt: 5000 };
            expect([status, service.get().updating]).toEqual([status, false]);
        }
        current = { status: 'needs_manual_restart', finishedAt: 5000 };   // ended while this process was running
        expect(service.get().updating).toBe(true);
        current = { status: 'needs_manual_restart', finishedAt: 500 };    // this process started after it: restarted
        expect(service.get().updating).toBe(false);
        expect(make({ job: () => { throw new Error('unreadable'); } }).get().updating).toBe(false);
    });
});
