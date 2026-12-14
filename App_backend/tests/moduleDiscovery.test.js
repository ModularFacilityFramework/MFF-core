// Module discovery lists everything online in the org, whatever the repos are called: all pages are read, a repo
// without a manifest is skipped (and named), two repos with the same manifest id are both listed and flagged, the
// log names every repo seen and which were taken, and Install targets the repo that was clicked.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64');
const manifests = {};   // repo name -> manifest object | raw string | undefined (404)
const calls = [];
let orgNames = [];

function installFetch() {
    global.fetch = jest.fn(async (url) => {
        calls.push(url);
        const u = new URL(url);
        const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, statusText: String(status), json: async () => body, text: async () => JSON.stringify(body) });
        if (u.pathname === '/orgs/ModularFacilityFramework/repos') {
            const page = parseInt(u.searchParams.get('page') || '1', 10);
            const per = parseInt(u.searchParams.get('per_page') || '30', 10);
            return resp(200, orgNames.slice((page - 1) * per, page * per).map((name) => ({ name, archived: name === 'old-archived' })));
        }
        const m = u.pathname.match(/^\/repos\/ModularFacilityFramework\/([^/]+)\/contents\/module\.manifest\.json$/);
        if (m) {
            const name = decodeURIComponent(m[1]);
            if (!(name in manifests)) return resp(404, { message: 'Not Found' });
            return resp(200, { content: b64(manifests[name]) });
        }
        return resp(500, { message: 'unexpected ' + url });
    });
}

let discovery;
let logSpy;
let warnSpy;
beforeEach(() => {
    process.env.GITHUB_TOKEN = 'test-token';
    for (const k of Object.keys(manifests)) delete manifests[k];
    calls.length = 0;
    installFetch();
    jest.isolateModules(() => { discovery = require('../src/core/services/moduleDiscovery'); });
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { logSpy.mockRestore(); warnSpy.mockRestore(); delete global.fetch; });

function buildOrg() {
    // 230 repos in total: the interesting ones first, the rest are plain repos without a manifest
    const names = ['MFF-Module-template', 'MMF-Module-AI', 'copy-of-template', 'MFF-Module-Science', 'no-manifest-here', 'bad-json', 'no-id', 'old-archived'];
    manifests['MFF-Module-template'] = { id: 'example', label: 'Example Module' };
    manifests['MMF-Module-AI'] = { id: 'ai', label: 'AI' };
    manifests['copy-of-template'] = { id: 'example', label: 'Example Module' };
    manifests['MFF-Module-Science'] = { id: 'science', label: 'Science' };
    manifests['bad-json'] = '{ not json';
    manifests['no-id'] = { label: 'No id' };
    manifests['old-archived'] = { id: 'legacy', label: 'Legacy' };
    for (let i = 0; i < 222; i += 1) names.push(`filler-${i}`);
    manifests['filler-221'] = { id: 'last_page', label: 'On page three' };   // only reachable by following the pagination
    orgNames = names;
}

describe('discoverModules', () => {
    test('reads every page of the org, with no name filter', async () => {
        buildOrg();
        const r = await discovery.discoverModules();
        expect(r.error).toBeNull();
        expect(r.reposSeen).toHaveLength(230);
        const pages = calls.filter((c) => c.includes('/orgs/')).map((c) => new URL(c).searchParams.get('page'));
        expect(pages).toEqual(['1', '2', '3']);
        const ids = r.modules.map((m) => m.id).sort();
        expect(ids).toEqual(['ai', 'example', 'example', 'last_page', 'legacy', 'science']);
        const ai = r.modules.find((m) => m.id === 'ai');
        expect(ai).toMatchObject({ repo: 'MMF-Module-AI', label: 'AI', duplicateId: false });
    });

    test('a repo without a manifest (or with an unusable one) is skipped and named, never an error', async () => {
        buildOrg();
        const r = await discovery.discoverModules();
        expect(r.error).toBeNull();
        const byRepo = Object.fromEntries(r.skipped.map((s) => [s.repo, s.reason]));
        expect(byRepo['no-manifest-here']).toMatch(/no module\.manifest\.json/);
        expect(byRepo['bad-json']).toMatch(/not valid JSON/);
        expect(byRepo['no-id']).toMatch(/no "id"/);
        expect(r.modules.length + r.skipped.length).toBe(230);
    });

    test('two repos with the same manifest id are both listed, each with its repo name, both flagged', async () => {
        buildOrg();
        const r = await discovery.discoverModules();
        const ex = r.modules.filter((m) => m.id === 'example');
        expect(ex.map((m) => m.repo).sort()).toEqual(['MFF-Module-template', 'copy-of-template']);
        expect(ex.every((m) => m.duplicateId === true)).toBe(true);
        expect(r.modules.filter((m) => m.id !== 'example').every((m) => m.duplicateId === false)).toBe(true);
    });

    test('an archived repo is still listed (marked), nothing is hidden', async () => {
        buildOrg();
        const r = await discovery.discoverModules();
        expect(r.modules.find((m) => m.repo === 'old-archived')).toMatchObject({ id: 'legacy', archived: true });
    });

    test('the log names every repo seen and which ones were taken as modules', async () => {
        buildOrg();
        await discovery.discoverModules();
        const line = logSpy.mock.calls.map((c) => c.join(' ')).find((l) => l.includes('moduleDiscovery'));
        expect(line).toMatch(/has 230 repo\(s\)/);
        expect(line).toContain('MMF-Module-AI');
        expect(line).toContain('MMF-Module-AI (id ai)');
        expect(line).toContain('copy-of-template (id example, DUPLICATE id)');
        expect(line).toContain('no-manifest-here: no module.manifest.json');
        expect(line).toContain('filler-5');
        expect(warnSpy.mock.calls.map((c) => c.join(' ')).join('\n')).toMatch(/more than one repo declares the module id\(s\): example/);
    });

    test('exactly 100 repos: the next page is asked for (an empty one ends the listing)', async () => {
        orgNames = Array.from({ length: 100 }, (_, i) => `r${i}`);
        manifests.r99 = { id: 'x99', label: 'X' };
        const r = await discovery.discoverModules();
        expect(r.reposSeen).toHaveLength(100);
        expect(calls.filter((c) => c.includes('/orgs/'))).toHaveLength(2);
        expect(r.modules.map((m) => m.id)).toEqual(['x99']);
    });

    test('a failing or rate-limited org listing is an error, and no earlier list is served', async () => {
        buildOrg();
        expect((await discovery.discoverModules()).modules).toHaveLength(6);
        global.fetch = jest.fn(async () => ({ ok: false, status: 403, statusText: 'Forbidden', text: async () => 'API rate limit exceeded' }));
        const r = await discovery.discoverModules();
        expect(r.error).toMatch(/403.*rate limit/);
        expect(r.modules).toEqual([]);
        expect(r.reposSeen).toEqual([]);
    });

    test('a manifest GitHub does not give is reported as unread, never dropped as "no manifest"', async () => {
        orgNames = ['one', 'two'];
        manifests.one = { id: 'one' };
        manifests.two = { id: 'two' };
        const real = global.fetch;
        global.fetch = jest.fn(async (url) => (url.includes('/repos/ModularFacilityFramework/two/')
            ? { ok: false, status: 429, statusText: 'Too Many Requests', text: async () => 'secondary rate limit' }
            : real(url)));
        const r = await discovery.discoverModules();
        expect(r.modules.map((m) => m.id)).toEqual(['one']);
        expect(r.unread).toEqual([{ repo: 'two', reason: expect.stringMatching(/429/) }]);
        expect(r.skipped).toEqual([]);
    });

    test('no GITHUB_TOKEN is reported as an error', async () => {
        delete process.env.GITHUB_TOKEN;
        const r = await discovery.discoverModules();
        expect(r.error).toMatch(/GITHUB_TOKEN/);
    });

    test('every call asks GitHub again: a repo added or changed is seen at once', async () => {
        orgNames = ['one'];
        manifests.one = { id: 'one', label: 'One' };
        expect((await discovery.discoverModules()).modules.map((m) => m.id)).toEqual(['one']);
        orgNames = ['one', 'just-transferred'];
        manifests.one = { id: 'one', label: 'Renamed' };
        manifests['just-transferred'] = { id: 'bindcraft', label: 'New' };
        const r = await discovery.discoverModules();
        expect(r.modules.map((m) => `${m.id} ${m.label}`)).toEqual(['one Renamed', 'bindcraft New']);
    });
});

describe('routes: /available and Install by repo', () => {
    const express = require('express');
    const request = require('supertest');
    let app;
    let reqFor;
    const entries = [
        { id: 'example', repo: 'MFF-Module-template', label: 'Example Module', duplicateId: true, archived: false },
        { id: 'example', repo: 'copy-of-template', label: 'Example Module', duplicateId: true, archived: false },
        { id: 'ai', repo: 'MMF-Module-AI', label: 'AI', duplicateId: false, archived: false, manifest: { id: 'ai', requires: ['science'] } }
    ];
    let unread = [];
    beforeAll(() => {
        jest.resetModules();
        jest.doMock('../src/core/config/database', () => ({ getConnection: async () => ({ query: async () => [], release() {} }), query: async () => [], end: async () => {} }));
        jest.doMock('../src/core/middleware/auth', () => ({ authenticateToken: (req, res, next) => { req.user = { id: 1, roles: ['developer'] }; next(); }, checkRole: () => (req, res, next) => next() }));
        jest.doMock('../src/core/services/moduleDiscovery', () => ({ discoverModules: jest.fn(async () => ({ modules: entries, skipped: [{ repo: 'no-manifest-here', reason: 'no module.manifest.json on the default branch' }], unread, reposSeen: [], error: null })) }));
        reqFor = jest.fn((entry) => ({ requires: null, error: `stop-after-check:${entry.repo}` }));
        jest.doMock('../src/core/services/moduleManifestFetcher', () => ({ ...jest.requireActual('../src/core/services/moduleManifestFetcher'), getRequirementsFor: (e) => reqFor(e) }));
        const router = require('../src/core/setup/routes/modulesManagementRoutes');
        app = express();
        app.use(express.json());
        app.use('/mm', router);
    });

    test('/available lists both example repos (flagged), the MMF repo, and the skipped repos', async () => {
        reqFor.mockImplementation(() => ({ requires: [], error: null }));
        const res = await request(app).get('/mm/available');
        expect(res.statusCode).toBe(200);
        expect(res.body.available.map((m) => `${m.id}@${m.repo}`).sort()).toEqual(['ai@MMF-Module-AI', 'example@MFF-Module-template', 'example@copy-of-template']);
        expect(res.body.available.filter((m) => m.id === 'example').every((m) => m.duplicateId)).toBe(true);
        expect(res.body.skippedRepos).toEqual([{ repo: 'no-manifest-here', reason: expect.stringMatching(/no module\.manifest\.json/) }]);
    });

    test('/available takes requirements from the manifests just read, without cloning, and reports unread repos', async () => {
        reqFor.mockClear();
        unread = [{ repo: 'two', reason: 'GitHub API 429 for x: slow down' }];
        const res = await request(app).get('/mm/available');
        unread = [];
        const ai = res.body.available.find((m) => m.id === 'ai');
        expect(ai.requires).toEqual(['science']);
        expect(ai.missingRequirements).toEqual(['science']);
        expect(ai.manifest).toBeUndefined();
        expect(reqFor).not.toHaveBeenCalled();
        expect(res.body.discoveryError).toMatch(/could not be read.*two.*429/);
    });

    test('Install of an ambiguous id without a repo is refused and names the repos', async () => {
        const res = await request(app).post('/mm/example/install').send({});
        expect(res.statusCode).toBe(409);
        expect(res.body.message).toMatch(/MFF-Module-template, copy-of-template/);
    });

    test('Install with a repo that does not declare the id is 404', async () => {
        const res = await request(app).post('/mm/example/install').send({ repo: 'MMF-Module-AI' });
        expect(res.statusCode).toBe(404);
    });

    test('Install targets the repo that was clicked, not the first match by id', async () => {
        reqFor.mockClear();
        reqFor.mockImplementation((entry) => ({ requires: null, error: `stop-after-check:${entry.repo}` }));
        const res = await request(app).post('/mm/example/install').send({ repo: 'copy-of-template' });
        expect(res.statusCode).toBe(409);
        expect(res.body.message).toContain('stop-after-check:copy-of-template');
        expect(reqFor).toHaveBeenCalledWith(expect.objectContaining({ repo: 'copy-of-template', id: 'example' }));
    });

    test('Install of a unique id still works without a repo in the body', async () => {
        reqFor.mockClear();
        reqFor.mockImplementation((entry) => ({ requires: null, error: `stop-after-check:${entry.repo}` }));
        const res = await request(app).post('/mm/ai/install').send({});
        expect(res.body.message).toContain('stop-after-check:MMF-Module-AI');
    });
});
