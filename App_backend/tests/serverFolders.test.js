// The server folder browser (services/serverFoldersService.js, coreApi.serverFolders), on real folders and real links
// in a temporary directory that stands for /home. Needs no database.
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createServerFolders, ROOT } = require('../src/core/services/serverFoldersService');
const { readFolder } = require('../src/core/services/serverFoldersWorker');

const AS_ROOT = process.getuid() === 0;   // root reads anything: the permission test would prove nothing
const quiet = { warn: () => {} };

let base;      // a temporary directory
let home;      // base/home stands for /home
let outside;   // base/outside: never to be shown
const dir = (...parts) => fs.mkdirSync(path.join(...parts), { recursive: true });

beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mff-folders-')));
    home = path.join(base, 'home');
    outside = path.join(base, 'outside');
    dir(home, 'alice', 'data', 'run20');
    dir(home, 'alice', 'data', 'run3');
    dir(home, 'alice', 'data', 'Run1');
    dir(home, 'alice', '.ssh', 'keys');
    dir(home, 'bob', 'shared folder é', 'a\nb');
    dir(home, 'deaddisk', 'inside');
    dir(home, '.hidden');
    dir(outside, 'secret');
    dir(base, 'home-evil', 'x');   // same beginning as the root's name
    fs.writeFileSync(path.join(home, 'alice', 'data', 'notes.txt'), 'x');
    const link = (target, ...at) => fs.symlinkSync(target, path.join(home, ...at));
    link(outside, 'alice', 'to-outside');
    link('../../../outside', 'alice', 'relative-out');
    link('/', 'alice', 'to-slash');
    link(path.join(home, 'bob'), 'alice', 'to-bob');                 // stays inside: still not followed
    link(path.join(home, 'alice', '.ssh'), 'alice', 'to-hidden');
    link(path.join(home, 'alice', 'data', 'notes.txt'), 'alice', 'to-file');
    link('nowhere', 'alice', 'dangling');
    link('loop', 'alice', 'loop');
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const service = (extra = {}) => createServerFolders({ root: home, logger: quiet, ...extra });
const names = (result) => result.folders.map((f) => f.name);

describe('listing', () => {
    test('core itself always uses /home', () => {
        expect(ROOT).toBe('/home');
        expect(createServerFolders({}).forModule('mx', []).root).toBe('/home');
    });

    test('sub-folders only, in natural order; no files, hidden folders or links', async () => {
        const top = await service().list();
        expect(top).toMatchObject({ ok: true, root: home, path: home, parent: null, truncated: false });
        expect(names(top)).toEqual(['alice', 'bob', 'deaddisk']);
        expect(top.folders[0]).toEqual({ name: 'alice', path: `${home}/alice` });
        const alice = await service().list(`${home}/alice`);
        expect(names(alice)).toEqual(['data']);
        expect(alice.parent).toBe(home);
        expect(names(await service().list(`${home}/alice/data`))).toEqual(['Run1', 'run3', 'run20']);
        expect((await service().list(`${home}//alice/data/`)).path).toBe(`${home}/alice/data`);
    });

    test('names with spaces, accents or a line break work, and can be opened', async () => {
        const bob = await service().list(`${home}/bob`);
        expect(names(bob)).toEqual(['shared folder é']);
        const inner = await service().list(bob.folders[0].path);
        expect(names(inner)).toEqual(['a\nb']);
        expect((await service().check(inner.folders[0].path)).ok).toBe(true);
    });

    test('a very large folder is cut, and says so', async () => {
        const cut = await service({ maxFolders: 2 }).list();
        expect(names(cut)).toEqual(['alice', 'bob']);
        expect(cut.truncated).toBe(true);
    });

    test('a folder that is not there, or a file, is "not found"', async () => {
        for (const p of [`${home}/nobody`, `${home}/alice/data/notes.txt`, `${home}/${'x'.repeat(300)}`]) {
            expect(await service().list(p)).toEqual({ ok: false, reason: 'not_found', error: 'No such folder under /home' });
        }
    });

    (AS_ROOT ? test.skip : test)('a folder core may not read is "denied"; one it may only pass through can be passed', async () => {
        dir(home, 'carol', 'closed', 'open');
        const closed = path.join(home, 'carol', 'closed');
        fs.chmodSync(closed, 0o100);
        try {
            expect(await service().list(closed)).toMatchObject({ ok: false, reason: 'denied' });
            expect(await service().check(closed)).toMatchObject({ ok: false, reason: 'denied' });
            expect((await service().list(`${closed}/open`)).ok).toBe(true);
        } finally {
            fs.chmodSync(closed, 0o700);
            fs.rmSync(path.join(home, 'carol'), { recursive: true });
        }
    });
});

describe('escape attempts', () => {
    // A listing process that cannot start: whatever still answers "not_found" was refused from the text, before any disk call.
    const noDisk = () => service({ workerPath: '/nonexistent/worker.js' });

    test('the service itself has no way to touch the disk', () => {
        const source = fs.readFileSync(require.resolve('../src/core/services/serverFoldersService'), 'utf8');
        expect(source).not.toMatch(/require\('(node:)?fs(\/promises)?'\)/);
    });

    test('outside the root, "..", "." and hidden folders are refused from the text alone', async () => {
        const attempts = () => [
            '/', '/etc', '/root', base, outside, `${base}/home-evil`, `${base}/home-evil/x`, `${home}x`,
            `${home}/..`, `${home}/../outside`, `${home}/alice/../../outside`, `${home}/alice/..`, `${home}/./alice`, `${home}/alice/.`,
            `${home}/.hidden`, `${home}/alice/.ssh`, `${home}/alice/.ssh/keys`, `${home}/...`, `//etc`, `${home}/../home/alice`
        ];
        for (const p of attempts()) {
            expect([p, (await noDisk().list(p)).reason]).toEqual([p, 'not_found']);
            expect([p, (await noDisk().check(p)).reason]).toEqual([p, 'not_found']);
        }
        // and the control: a good path does reach the (broken) listing process
        expect((await noDisk().list(`${home}/alice`)).reason).toBe('error');
    });

    test('what is not a path is "invalid"', async () => {
        for (const bad of ['home/alice', '../etc', './x', 5, ['a', 'b'], { toString: () => home }, `${home}/a\0b`, `${home}/${'a/'.repeat(3000)}`]) {
            expect((await noDisk().list(bad)).reason).toBe('invalid');
            expect((await noDisk().check(bad)).reason).toBe('invalid');
        }
    });

    test('check never takes "no path" to mean the root', async () => {
        for (const bad of [undefined, null, '']) expect((await noDisk().check(bad)).reason).toBe('invalid');
    });

    test('text that only looks like an escape is just a name', async () => {
        for (const p of [`${home}/%2e%2e`, `${home}/%2E%2E%2Foutside`, `${home}/\\..\\outside`]) {
            expect((await service().list(p)).reason).toBe('not_found');
        }
    });

    test('no link is listed, opened, passed through or accepted: out of the root, inside it, or broken', async () => {
        const links = ['to-outside', 'relative-out', 'to-slash', 'to-bob', 'to-hidden', 'to-file', 'dangling', 'loop'];
        const through = ['to-outside/secret', 'relative-out/secret', 'to-slash/etc', 'to-bob/shared folder é', 'to-hidden/keys'];
        for (const p of [...links, ...through].map((x) => `${home}/alice/${x}`)) {
            expect([p, (await service().list(p)).reason]).toEqual([p, 'not_found']);
            expect([p, (await service().check(p)).reason]).toEqual([p, 'not_found']);
        }
        expect(names(await service().list(`${home}/alice`))).toEqual(['data']);
    });

    test('check gives back the tidied path of a real folder', async () => {
        expect(await service().check(`${home}//alice/data/`)).toEqual({ ok: true, path: `${home}/alice/data` });
        expect(await service().check(home)).toEqual({ ok: true, path: home });
    });

    test('the root may itself be a link: paths keep its name, and exclusions work in either spelling', async () => {
        const alias = path.join(base, 'home-alias');
        fs.symlinkSync(home, alias);
        const via = createServerFolders({ root: alias, logger: quiet });
        expect((await via.list(`${alias}/alice`)).folders[0].path).toBe(`${alias}/alice/data`);
        expect((await via.list(`${home}/alice`)).reason).toBe('not_found');
        expect((await via.list(`${alias}/alice/to-outside`)).reason).toBe('not_found');
        expect(names(await via.list(alias, { exclude: [`${home}/bob`] }))).toEqual(['alice', 'deaddisk']);
        expect((await via.list(`${alias}/bob`, { exclude: [`${home}/bob`] })).reason).toBe('not_found');
        fs.unlinkSync(alias);
    });

    // The walk itself, with a folder swapped for a link at the worst moments.
    const swapping = (when, victim) => {
        let done = false;
        const swap = () => { done = true; fs.renameSync(victim, `${victim}.moved`); fs.symlinkSync(outside, victim); };
        return {
            fs: new Proxy(fs, {
                get: (target, name) => (typeof target[name] !== 'function' ? target[name] : (...args) => {
                    if (!done && when(name, args)) swap();
                    return target[name](...args);
                })
            }),
            undo: () => { if (done) { fs.unlinkSync(victim); fs.renameSync(`${victim}.moved`, victim); } return done; }
        };
    };

    test('a folder replaced by a link just before it is opened is not followed', () => {
        dir(home, 'swap', 'a', 'b');
        const s = swapping((name, args) => name === 'openSync' && String(args[0]).endsWith('/a'), path.join(home, 'swap', 'a'));
        const result = readFolder({ mode: 'list', root: home, path: `${home}/swap/a` }, s.fs);
        expect(s.undo()).toBe(true);
        expect(result).toEqual({ ok: false, reason: 'not_found' });
        fs.rmSync(path.join(home, 'swap'), { recursive: true });
    });

    test('a folder replaced by a link after it was opened: what is read is still that folder', () => {
        dir(home, 'swap', 'a', 'b');
        const s = swapping((name) => name === 'readdirSync', path.join(home, 'swap', 'a'));
        const result = readFolder({ mode: 'list', root: home, path: `${home}/swap/a` }, s.fs);
        expect(s.undo()).toBe(true);
        expect(result.names).toEqual(['b']);   // not "secret", which the link points to
        fs.rmSync(path.join(home, 'swap'), { recursive: true });
    });
});

describe('excluded places', () => {
    const excluded = () => [`${home}/deaddisk`];

    test('not listed; the place and everything under it are refused from the text', async () => {
        expect(names(await service().list(home, { exclude: excluded() }))).toEqual(['alice', 'bob']);
        const noDisk = service({ workerPath: '/nonexistent/worker.js' });
        for (const p of [`${home}/deaddisk`, `${home}/deaddisk/`, `${home}/deaddisk/inside`]) {
            expect((await noDisk.list(p, { exclude: excluded() })).reason).toBe('not_found');
            expect((await noDisk.check(p, { exclude: [`${home}/deaddisk/`] })).reason).toBe('not_found');
        }
        // a name that only begins the same is not excluded
        expect((await service().list(`${home}/alice`, { exclude: [`${home}/ali`] })).ok).toBe(true);
        // the root, or something above it, excluded: nothing at all
        for (const all of [[home], [base], ['/']]) expect((await noDisk.list(home, { exclude: all })).reason).toBe('not_found');
        // places elsewhere do not matter
        expect(names(await service().list(home, { exclude: ['/mnt/other'] }))).toEqual(['alice', 'bob', 'deaddisk']);
    });

    test('are never looked at: no disk call names one, whether or not it is next to what is listed', () => {
        const seen = [];
        const opened = new Map();   // fd -> the real path it holds
        const real = (p) => String(p).replace(/^\/proc\/self\/fd\/(\d+)/, (_, fd) => opened.get(Number(fd)) || `fd${fd}`);
        const recording = new Proxy(fs, {
            get: (target, name) => (typeof target[name] !== 'function' ? target[name] : (...args) => {
                if (typeof args[0] === 'string') seen.push({ name, path: real(args[0]), options: args[1] });
                const out = target[name](...args);
                if (name === 'openSync') opened.set(out, real(args[0]));
                return out;
            })
        });
        const result = readFolder({ mode: 'list', root: home, path: home, exclude: excluded() }, recording);
        expect(result.names).toEqual(['alice', 'bob']);
        expect(seen.filter((c) => c.path.startsWith(`${home}/deaddisk`))).toEqual([]);
        // and with it next door, the types are not asked of readdir (Node would then look at every entry itself)
        expect(seen.filter((c) => c.name === 'readdirSync').map((c) => c.options)).toEqual([undefined]);
        expect(seen.filter((c) => c.name === 'lstatSync').map((c) => path.basename(c.path)).sort()).toEqual(['alice', 'bob']);
        // with nothing excluded here, nothing in the folder is looked at at all
        seen.length = 0;
        readFolder({ mode: 'list', root: home, path: home }, recording);
        expect(seen.filter((c) => c.name === 'lstatSync' && c.path.startsWith(`${home}/`))).toEqual([]);
    });

    test('a list that cannot be understood shows nothing', async () => {
        for (const bad of ['x', [''], ['relative'], [5], [null], [`${home}/a/../b`], { 0: home }]) {
            expect(await service().list(home, { exclude: bad })).toMatchObject({ ok: false, reason: 'error', error: 'The list of excluded folders is not valid' });
            expect((await service().check(`${home}/alice`, { exclude: bad })).ok).toBe(false);
        }
    });
});

describe('one entry never fails its folder', () => {
    // fs as the listing sees it, with a made-up mount list and chosen failures; records every entry looked at
    const faked = ({ mounts = [], mountList, noTypes = false, failing = {} } = {}) => {
        const looked = [];
        const lines = mounts.map((at, i) => `${40 + i} 25 0:${50 + i} / ${at.replace(/[ \t\n\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)} rw - nfs4 server:/x rw`);
        const fake = {
            readFileSync: (file, ...rest) => {
                if (file !== '/proc/self/mountinfo') return fs.readFileSync(file, ...rest);
                if (mountList instanceof Error) throw mountList;
                return `25 1 8:1 / / rw - ext4 /dev/x rw\n${lines.join('\n')}\n`;
            },
            // a file system without types, with an entry that cannot be looked at: Node's own look fails the whole call
            readdirSync: (p, options) => {
                if (noTypes && options && options.withFileTypes) throw Object.assign(new Error('EIO'), { code: 'EIO' });
                return fs.readdirSync(p, options);
            },
            lstatSync: (p) => {
                const name = path.basename(p);
                looked.push(name);
                if (failing[name]) throw Object.assign(new Error(failing[name]), { code: failing[name] });
                return fs.lstatSync(p);
            }
        };
        return { looked, fs: new Proxy(fs, { get: (target, name) => fake[name] || target[name] }) };
    };
    let parent;
    beforeAll(() => {
        parent = path.join(home, 'local');
        for (const name of ['R', 'Data3', 'my lab', 'plain', '.hid']) dir(parent, name);
        fs.writeFileSync(path.join(parent, 'file.txt'), 'x');
    });
    afterAll(() => fs.rmSync(parent, { recursive: true, force: true }));
    const read = (f, exclude = []) => readFolder({ mode: 'list', root: home, path: parent, exclude }, f.fs);

    test('a disk mounted in the folder is listed without being looked at, with or without an exclusion beside it', () => {
        for (const exclude of [[], [`${parent}/R`]]) {
            // would fail if it were looked at: a disk that is gone
            const f = faked({ mounts: [`${parent}/Data3`, `${parent}/my lab`, `${parent}/plain/deeper`, `${parent}/.hid`], failing: { Data3: 'ESTALE', 'my lab': 'EIO' } });
            const result = read(f, exclude);
            expect(result.names).toEqual(['Data3', 'my lab', 'plain', ...(exclude.length ? [] : ['R'])]);
            expect(f.looked.sort()).toEqual(['file.txt', 'plain', ...(exclude.length ? [] : ['R'])].sort());
        }
    });

    test('an excluded mount point is neither listed nor looked at', () => {
        const f = faked({ mounts: [`${parent}/Data3`] });
        expect(read(f, [`${parent}/Data3`]).names).toEqual(['my lab', 'plain', 'R']);
        expect(f.looked).not.toContain('Data3');
    });

    test('where no types are given and one entry cannot be looked at, the others are listed', () => {
        for (const code of ['EACCES', 'EIO', 'ESTALE', 'ENOENT']) {
            expect(read(faked({ noTypes: true, failing: { Data3: code } }))).toEqual({ ok: true, names: ['my lab', 'plain', 'R'], truncated: false });
        }
    });

    test('without a mount list the folder is still listed', () => {
        expect(read(faked({ mountList: new Error('no /proc') })).names).toEqual(['Data3', 'my lab', 'plain', 'R']);
    });

    test('the folder itself being unreadable is still said', () => {
        const f = faked();
        const broken = new Proxy(f.fs, { get: (target, name) => (name === 'readdirSync' ? () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } : target[name]) });
        expect(readFolder({ mode: 'list', root: home, path: parent }, broken)).toEqual({ ok: false, reason: 'denied' });
    });
});

describe('a dead disk', () => {
    let worker;
    let starts;
    beforeAll(() => {
        // reads like the real one, but a path ending in "dead" never answers (blocked, as on a disk that is gone)
        worker = path.join(base, 'slow-worker.js');
        starts = path.join(base, 'starts.log');
        fs.writeFileSync(worker, `
            const fs = require('fs');
            const { readFolder } = require(${JSON.stringify(require.resolve('../src/core/services/serverFoldersWorker'))});
            let input = '';
            process.stdin.on('data', (c) => { input += c; });
            process.stdin.on('end', () => {
                const request = JSON.parse(input);
                fs.appendFileSync(${JSON.stringify(starts)}, request.path + '\\n');
                if (/dead\\d*$/.test(request.path)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
                process.stdout.write(JSON.stringify(readFolder(request)));
            });
        `);
    });
    beforeEach(() => fs.writeFileSync(starts, ''));
    const started = () => fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    test('is given up after the time limit while the backend carries on', async () => {
        const slow = service({ workerPath: worker, timeoutMs: 700 });
        let ticks = 0;
        const clock = setInterval(() => { ticks += 1; }, 50);
        const began = Date.now();
        const [hung, fine] = await Promise.all([slow.list(`${home}/dead`), slow.list(`${home}/alice`)]);
        clearInterval(clock);
        expect(hung).toMatchObject({ ok: false, reason: 'timeout' });
        expect(fine.ok).toBe(true);
        expect(Date.now() - began).toBeLessThan(5000);
        expect(ticks).toBeGreaterThan(5);
        await settle();
        expect((await slow.list(`${home}/bob`)).ok).toBe(true);
    });

    test('only so many listing processes run at once; the places are free again when they end', async () => {
        const slow = service({ workerPath: worker, timeoutMs: 700, maxRunning: 2 });
        const first = slow.list(`${home}/dead1`);
        const second = slow.list(`${home}/dead2`);
        expect(await slow.list(`${home}/alice`)).toMatchObject({ ok: false, reason: 'busy' });
        expect((await first).reason).toBe('timeout');
        expect((await second).reason).toBe('timeout');
        await settle();
        expect((await slow.list(`${home}/alice`)).ok).toBe(true);
        expect(started()).not.toContain(`${home}/dead3`);
    });

    test('the real listing process ends by itself and leaves nothing running', async () => {
        const one = service({ maxRunning: 1 });
        for (let i = 0; i < 4; i += 1) expect((await one.list(home)).ok).toBe(true);
    });
});

describe('the route: who may browse', () => {
    const allowedPages = { ann: ['rawdata_manage'], cy: ['cryosparc_manage'], bob: [], view: ['rawdata_manage'] };
    const canAccessPage = jest.fn(async (user, moduleId, pageKey) => {
        if (user.username === 'boom') throw new Error('database down');
        return moduleId === 'mx' && (allowedPages[user.username] || []).includes(pageKey);
    });
    const authenticate = (req, res, next) => {
        const who = req.headers['x-test-user'];
        if (!who) return res.status(401).json({ error: 'Authentication required' });
        if (who !== 'nobody') req.user = { id: 1, username: who, ...(req.headers['x-test-background'] ? { backgroundBy: 'other' } : {}) };
        if (req.headers['x-test-delegated']) req.delegatedFrom = 'other';
        return next();
    };
    let excludeNow;
    const make = (pages, options) => {
        const api = createServerFolders({ root: home, logger: quiet, canAccessPage, authenticate }).forModule('mx', ['rawdata_manage', 'cryosparc_manage', 'view']);
        const app = express();
        app.get('/folders', api.route(pages, options));
        return (user, query, headers = {}) => request(app).get('/folders').query(query || {}).set({ ...(user ? { 'x-test-user': user } : {}), ...headers });
    };

    test('a page of the module must be named', () => {
        for (const bad of [undefined, '', [], 'nonsense', ['rawdata_manage', 'nonsense'], 5]) {
            expect(() => make(bad)).toThrow(/pages of module 'mx'/);
        }
        expect(() => make('rawdata_manage', { exclude: '/home/x' })).toThrow(/exclude/);
    });

    test('only a signed-in user holding the page; any of several pages', async () => {
        const get = make('rawdata_manage');
        expect((await get(null)).status).toBe(401);
        const ok = await get('ann');
        expect(ok.status).toBe(200);
        expect(ok.headers['cache-control']).toBe('no-store');
        expect(names(ok.body)).toEqual(['alice', 'bob', 'deaddisk']);
        for (const who of ['bob', 'cy', 'nobody']) {
            const res = await get(who);
            expect([who, res.status, res.body]).toEqual([who, 403, { ok: false, reason: 'forbidden', error: 'You are not allowed to browse folders here' }]);
        }
        const either = make(['cryosparc_manage', 'rawdata_manage']);
        expect((await either('cy')).status).toBe(200);
        expect((await either('ann')).status).toBe(200);
        expect((await either('bob')).status).toBe(403);
    });

    test('refused when the permission cannot be checked, and for another module\'s call', async () => {
        const get = make('rawdata_manage');
        expect((await get('boom')).status).toBe(403);
        expect((await get('ann', {}, { 'x-test-delegated': '1' })).status).toBe(403);
        expect((await get('ann', {}, { 'x-test-background': '1' })).status).toBe(403);
    });

    test('each reason has its own status, none of those the web app repeats by itself', async () => {
        const get = make('rawdata_manage');
        expect((await get('ann', { path: `${home}/alice/data` })).status).toBe(200);
        expect((await get('ann', { path: '/etc' })).status).toBe(404);
        expect((await get('ann', { path: `${home}/alice/to-outside` })).status).toBe(404);
        expect((await get('ann', 'path=a&path=b')).status).toBe(400);
        expect((await get('ann', { path: 'relative' })).status).toBe(400);
    });

    test('exclude is asked on every request, and nothing is shown when it cannot be had', async () => {
        excludeNow = async () => [`${home}/deaddisk`];
        const get = make('rawdata_manage', { exclude: (req) => excludeNow(req) });
        expect(names((await get('ann')).body)).toEqual(['alice', 'bob']);
        expect((await get('ann', { path: `${home}/deaddisk` })).status).toBe(404);
        excludeNow = async () => [`${home}/bob`];
        expect(names((await get('ann')).body)).toEqual(['alice', 'deaddisk']);
        for (const broken of [async () => { throw new Error('x'); }, () => undefined, () => '/home/x', () => ['relative']]) {
            excludeNow = broken;
            const res = await get('ann');
            expect(res.status).toBe(500);
            expect(res.body.folders).toBeUndefined();
        }
        const fixed = make('rawdata_manage', { exclude: [`${home}/alice`] });
        expect(names((await fixed('ann')).body)).toEqual(['bob', 'deaddisk']);
    });
});
