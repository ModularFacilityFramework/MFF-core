// User help (services/helpService.js, routes/helpRoutes.js): made from what the help module's source gives (markdown
// pages, or pages in html parts), keeping staff text from everyone else. No database.
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { createHelpService, applyAudience } = require('../src/core/services/helpService');
const { createHelpRouter } = require('../src/core/routes/helpRoutes');
const { createHelpProviderRegistry } = require('../src/core/services/helpProvider');

const silent = { error() {}, warn() {} };
let root;
let helpDir;
const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(helpDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(helpDir, rel), text);
};

beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'help-'));
    helpDir = path.join(root, 'help');
    write('lab/overview.md', '---\ntitle: The lab\naudience: all\nupdated: 04/12/2026\n---\n\nWelcome.\n\n## Start here {#start}\nBook a bench.\n\n<!-- staff -->\n## Keys {#keys}\nThe cupboard code is in the office.\n<!-- /staff -->\n\n## After {#after}\nTidy up.\n<!-- a note to self -->\n');
    write('lab/benches.md', '---\ntitle: Benches\nupdated: 2026-12-04\n---\n## Booking {#booking}\nPick a **bench** and a [date](lab/overview#start).\n### Details\nBring gloves.\n');
    write('lab/admin.md', '---\ntitle: Administration\naudience: staff\n---\nOnly the team. gloves\n');
    write('lab/whats-new.md', '## 04/12/2026 (version 1.2.0)\nBenches.\n');
    write('lab/faq.md', '---\ntitle: Questions\n---\nNone yet.\n');
    write('lab/tips.md', '---\ntitle: Tips\n---\n## common\n- project: The project this work belongs to.\n## Benches\n- bench_id: The number on the door.\n- run_log (staff): Where the log is.\n<!-- staff -->\n- hidden: Also for staff.\n<!-- /staff -->\n- __proto__: no harm\n');
    write('core/overview.md', 'Core help.\n');
    write('secretstaff/overview.md', '---\naudience: staff\n---\nStaff only module help.\n');
    write('other/overview.md', 'Another module.\n');
    write('lab/Upper.md', 'ignored');
    write('lab/big.md', 'x'.repeat(100 * 1024 + 1));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

// a help source over a folder of files, as a help module with no wiki would give it
const dirSource = () => ({
    modules: async () => fs.readdirSync(helpDir),
    pages: async (id) => {
        const dir = path.join(helpDir, id);
        if (!/^[a-z]+$/.test(id) || !fs.existsSync(dir)) return [];
        return fs.readdirSync(dir).map((f) => ({ page: f.replace(/\.md$/, ''), markdown: fs.readFileSync(path.join(dir, f), 'utf8') }));
    },
    tips: async (id) => {
        const file = path.join(helpDir, id, 'tips.md');
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    }
});
const service = () => createHelpService({ source: dirSource(), logger: silent });

describe('help service', () => {
    test('lists the pages in order, without staff pages, big or upper-case names', async () => {
        const data = await service().getModule('lab');
        expect(data.pages.map((p) => p.page)).toEqual(['overview', 'benches', 'faq', 'whats-new']);
        expect(data.pages[0].anchors).toEqual([{ id: 'start', title: 'Start here', level: 2 }, { id: 'after', title: 'After', level: 2 }]);
        // a date that is not day month year is never passed on
        expect(data.pages[1].updated).toBeNull();
        expect(data.pages[0].updated).toBe('04/12/2026');
    });

    test('staff text never reaches anyone else', async () => {
        const page = await service().getPage('lab', 'overview');
        expect(page.markdown).not.toMatch(/cupboard|staff|note to self/);
        expect(page.markdown).toMatch(/Tidy up/);
        expect(await service().getPage('lab', 'admin')).toBeNull();
        expect(await service().search('lab', 'cupboard')).toEqual([]);
        const tips = (await service().getModule('lab')).tips;
        expect(Object.keys(tips.benches)).toEqual(['bench_id', '__proto__']);
        expect(JSON.stringify(tips)).not.toMatch(/Where the log|Also for staff/);
    });

    test('staff get it, marked', async () => {
        const page = await service().getPage('lab', 'overview', { staff: true });
        expect(page.markdown).toMatch(/<!-- staff -->\n[\s\S]*cupboard[\s\S]*<!-- \/staff -->/);
        expect(page.markdown).not.toMatch(/note to self/);
        expect((await service().getPage('lab', 'admin', { staff: true })).staff).toBe(true);
        const tips = (await service().getModule('lab', { staff: true })).tips;
        expect(tips.benches.run_log).toEqual({ text: 'Where the log is.', staff: true });
        expect(tips.benches.hidden.staff).toBe(true);
    });

    test('a slip in the markers hides text rather than showing it', () => {
        expect(applyAudience('a\n<!-- staff -->\nsecret', false)).not.toMatch(/secret/);
        expect(applyAudience('a <!--STAFF only--> secret <!--/staff--> b', false)).toBe('a  b');
        expect(applyAudience('<!-- staff -->\n<!-- staff -->\nx\n<!-- /staff -->\nsecret\n<!-- /staff -->\nz', false).trim()).toBe('z');
        expect(applyAudience('a\n<!-- /staff -->\nb', false)).toBe('a\n\nb');
    });

    test('search finds every word and opens at the nearest anchor', async () => {
        const hits = await service().search('lab', 'gloves');
        expect(hits).toEqual([expect.objectContaining({ page: 'benches', anchor: 'booking', heading: 'Details' })]);
        expect((await service().search('lab', 'GLOVES', { staff: true })).map((h) => h.page)).toEqual(['admin', 'benches']);
        expect(await service().search('lab', 'bench date')).toEqual([expect.objectContaining({ page: 'benches', anchor: 'booking' })]);
        expect(await service().search('lab', '   ')).toEqual([]);
    });

    test('a page that cannot be used is left out', async () => {
        const s = service();
        for (const bad of ['..', 'LAB', 'lab/..', '']) expect(await s.getModule(bad)).toBeNull();
        for (const bad of ['../outside', 'big', 'Upper', 'tips', '', '..']) expect(await s.getPage('lab', bad, { staff: true })).toBeNull();
        const odd = createHelpService({
            source: { modules: async () => ['lab', '../x', 7, 'lab'], pages: async () => [null, { page: 'empty' }, { markdown: 'no name' }, { page: 'huge', parts: [{ level: 0, audience: 'all', html: 'x'.repeat(20) }] }], tips: async () => null },
            maxHtml: 10, logger: silent
        });
        expect(await odd.listModules()).toEqual(['lab']);
        expect(await odd.getModule('lab', { staff: true })).toBeNull();
    });
});

describe('pages in parts (from the wiki)', () => {
    const part = (anchor, level, html, audience = 'all') => ({ anchor, level, title: anchor, audience, html });
    const pages = [
        { page: 'overview', title: 'The lab', updated: '2026-12-07', audience: 'all', parts: [
            part('', 0, '<p>Welcome &amp; hello.</p>'),
            part('booking', 2, '<h2>Booking</h2><p>Pick a <b>bench</b>.</p>'),
            part('', 0, '<p>The override code.</p>', 'staff'),
            part('', 0, '<p>Then go.</p>'),
            part('keys', 2, '<h2>Keys</h2><p>Cupboard.</p>', 'staff'),
            part('spare', 3, '<h3>Spare</h3><p>Under a staff heading.</p>'),
            part('after', 2, '<h2>After</h2><p>Tidy up.</p>'),
            { anchor: 'unsaid', level: 2, title: 'No audience', html: '<p>Not said.</p>' }
        ] },
        { page: 'admin', title: 'Admin', audience: 'staff', parts: [part('', 0, '<p>Team only.</p>')] },
        { page: 'unclear', title: 'No audience', parts: [part('', 0, '<p>Team only too.</p>')] }
    ];
    const wiki = createHelpService({ source: { modules: async () => ['lab'], pages: async () => pages, tips: async () => '## common\n- project: The project.\n' }, logger: silent });

    test('staff parts, their sub-sections and anything with no audience are for staff only', async () => {
        const data = await wiki.getModule('lab');
        expect(data.pages.map((p) => p.page)).toEqual(['overview']);
        expect(data.pages[0]).toMatchObject({ title: 'The lab', updated: '07/12/2026' });
        expect(data.pages[0].anchors.map((a) => a.id)).toEqual(['booking', 'after']);
        expect(data.tips.common.project.text).toBe('The project.');
        const page = await wiki.getPage('lab', 'overview');
        expect(page.markdown).toBeUndefined();
        expect(JSON.stringify(page)).not.toMatch(/override|Cupboard|staff heading|Not said/);
        expect(await wiki.getPage('lab', 'admin')).toBeNull();
        expect(await wiki.getPage('lab', 'unclear')).toBeNull();
        const staff = await wiki.getPage('lab', 'overview', { staff: true });
        expect(staff.parts.filter((p) => p.staff).map((p) => p.anchor)).toEqual(['', 'keys', 'spare', 'unsaid']);
        expect((await wiki.getModule('lab', { staff: true })).pages).toHaveLength(3);
    });

    test('search reads the text of the parts', async () => {
        expect(await wiki.search('lab', 'pick bench')).toEqual([expect.objectContaining({ page: 'overview', anchor: 'booking', heading: 'booking' })]);
        expect(await wiki.search('lab', 'welcome & hello')).toHaveLength(1);
        expect(await wiki.search('lab', 'override')).toEqual([]);
        expect(await wiki.search('lab', 'then go')).toEqual([expect.objectContaining({ anchor: 'booking' })]);
        expect(await wiki.search('lab', 'override', { staff: true })).toHaveLength(1);
    });
});

describe('help routes', () => {
    const app = (roles) => {
        const server = express();
        server.use('/api/user-help', createHelpRouter({
            service: service(),
            authenticate: (req, res, next) => (roles ? (req.user = { id: 1, roles }, next()) : res.status(401).end()),
            getModules: () => [{ id: 'lab' }, { id: 'other' }, { id: 'secretstaff' }],
            canAccess: async (_user, id) => id !== 'other',
            logger: silent
        }));
        return server;
    };

    test('needs a signed-in user', async () => {
        await request(app(null)).get('/api/user-help/core').expect(401);
    });

    test('only the modules this person has, with something to read', async () => {
        const user = await request(app(['facility_user'])).get('/api/user-help').expect(200);
        expect(user.body.modules).toEqual(['core', 'lab']);
        const staff = await request(app(['facility_staff'])).get('/api/user-help').expect(200);
        expect(staff.body.modules).toEqual(['core', 'lab', 'secretstaff']);
        await request(app(['facility_user'])).get('/api/user-help/other').expect(404);
        await request(app(['facility_user'])).get('/api/user-help/other/page/overview').expect(404);
        await request(app(['facility_user'])).get('/api/user-help/other/search?q=module').expect(404);
        await request(app(['facility_user'])).get('/api/user-help/notinstalled').expect(404);
    });

    test('facility_superuser is not staff for help', async () => {
        const res = await request(app(['facility_superuser'])).get('/api/user-help/lab/page/overview').expect(200);
        expect(res.body.markdown).not.toMatch(/cupboard/);
        const staff = await request(app(['facility_manager'])).get('/api/user-help/lab/page/overview').expect(200);
        expect(staff.body.markdown).toMatch(/cupboard/);
        expect((await request(app(['administrator'])).get('/api/user-help/lab')).body.staff).toBe(true);
    });

    test('help named after a page of the module needs that page', async () => {
        const server = express();
        server.use('/api/user-help', createHelpRouter({
            service: service(),
            authenticate: (req, res, next) => { req.user = { id: 1, roles: [] }; next(); },
            getModules: () => [{ id: 'lab' }],
            canAccess: async () => true,
            getPageKeys: () => ['benches', 'other_page'],
            canAccessPage: async (_user, _id, key) => key !== 'benches',
            logger: silent
        }));
        const index = await request(server).get('/api/user-help/lab').expect(200);
        expect(index.body.pages.map((p) => p.page)).not.toContain('benches');
        expect(index.body.tips.benches).toBeUndefined();
        expect(index.body.tips.common).toBeDefined();
        await request(server).get('/api/user-help/lab/page/benches').expect(404);
        await request(server).get('/api/user-help/lab/page/BENCHES').expect(404);
        expect((await request(server).get('/api/user-help/lab/search?q=bring')).body.results).toEqual([]);
    });

    test('search', async () => {
        const res = await request(app(['facility_user'])).get('/api/user-help/lab/search?q=bench').expect(200);
        expect(res.body.results.length).toBeGreaterThan(0);
    });
});

describe('the help module as provider', () => {
    const articles = [
        { id: 'booking-rules', title: 'Booking rules', text: '## Rules {#rules}\nCancel early. gloves\n<!-- staff -->\nThe override code.\n<!-- /staff -->', updated: '2026-12-04', audience: 'all', modules: ['lab', 'other'] },
        { id: 'welcome', title: 'Welcome', text: 'Welcome to the facility. zebra', updated: '2026-12-04T10:00:00Z', audience: 'all', modules: [] },
        { id: 'rota', title: 'Rota', text: 'Staff rota. zebra', audience: 'staff', modules: [] },
        { id: 'unclear', title: 'No audience given', text: 'zebra', modules: [] },
        { id: 'BAD ID', title: 'x', text: 'zebra', audience: 'all' },
        { id: 'tagged-wrong', title: 'x', text: 'zebra', audience: 'all', modules: ['../x'] }
    ];
    const received = [];
    const app = (roles, given = { list: async () => articles, feedback: async (user, message) => { received.push({ user, message }); } }, modules = [{ id: 'lab' }, { id: 'other' }, { id: 'quiet' }], extra = {}) => {
        const provider = createHelpProviderRegistry({ logger: silent, timeoutMs: 50, ...extra });
        if (given) provider.register('help', given);
        const server = express();
        server.use('/api/user-help', createHelpRouter({
            service: service(), provider,
            authenticate: (req, res, next) => { req.user = { id: 5, username: 'u', roles, secret: 'not passed on' }; next(); },
            getModules: () => modules,
            canAccess: async () => true,
            logger: silent
        }));
        return server;
    };
    const get = async (server, url) => (await request(server).get(url).expect(200)).body;

    test('only the module "help" can register, and needs a source or list()', () => {
        const provider = createHelpProviderRegistry({ logger: silent });
        expect(() => provider.register('lab', { list: () => [] })).toThrow(/only the module/);
        expect(() => provider.register('help', {})).toThrow(/needs source/);
        expect(() => provider.register('help', { source: { modules: () => [] } })).toThrow(/needs source/);
        provider.register('help', { source: { modules: () => [], pages: () => [] } });
        provider.register('help', { list: () => [] });
        expect(provider.hasFeedback()).toBe(false);
    });

    test('articles show under each tagged module and general ones under core, by audience', async () => {
        const user = app(['facility_user']);
        const index = await get(user, '/api/user-help');
        expect(index).toEqual({ modules: ['core', 'lab', 'other'], feedback: true });
        const lab = await get(user, '/api/user-help/lab');
        expect(lab.pages.map((p) => p.page)).toEqual(['overview', 'benches', 'article-booking-rules', 'faq', 'whats-new']);
        const core = await get(user, '/api/user-help/core');
        expect(core.pages.map((p) => p.page)).toEqual(['overview', 'article-welcome']);
        const page = await get(user, '/api/user-help/lab/page/article-booking-rules');
        expect(page.updated).toBe('04/12/2026');
        expect(page.markdown).not.toMatch(/override code/);
        await request(user).get('/api/user-help/core/page/article-rota').expect(404);
        await request(user).get('/api/user-help/core/page/article-unclear').expect(404);
        const staff = app(['facility_staff']);
        expect((await get(staff, '/api/user-help/core')).pages.map((p) => p.page)).toEqual(['overview', 'article-unclear', 'article-rota', 'article-welcome']);
        expect((await get(staff, '/api/user-help/lab/page/article-booking-rules')).markdown).toMatch(/override code/);
    });

    test('a module that is not installed gets nothing from an article', async () => {
        const server = app(['facility_user'], undefined, [{ id: 'lab' }]);
        await request(server).get('/api/user-help/other').expect(404);
        await request(server).get('/api/user-help/other/page/article-booking-rules').expect(404);
    });

    test('search across everything lists an article once', async () => {
        const user = app(['facility_user']);
        const found = (await get(user, '/api/user-help/_search?q=gloves')).results;
        expect(found.map((r) => `${r.module}/${r.page}`)).toEqual(['lab/benches', 'lab/article-booking-rules']);
        expect((await get(user, '/api/user-help/_search?q=zebra')).results.map((r) => r.page)).toEqual(['article-welcome']);
        expect((await get(user, '/api/user-help/_search?q=override')).results).toEqual([]);
        expect((await get(user, '/api/user-help/_search?q=')).results).toEqual([]);
        expect((await get(user, '/api/user-help/core/search?q=zebra')).results).toHaveLength(1);
    });

    test('feedback goes to the help module, only about a page the person can read', async () => {
        received.length = 0;
        const user = app(['facility_user']);
        const send = (url, body) => request(user).post(url).send(body);
        await send('/api/user-help/lab/page/benches/feedback', { useful: false }).expect(200);
        await send('/api/user-help/core/page/article-welcome/feedback', { problem: '  Out of date  ' }).expect(200);
        await send('/api/user-help/core/page/article-rota/feedback', { useful: true }).expect(404);
        await send('/api/user-help/lab/page/admin/feedback', { useful: true }).expect(404);
        await send('/api/user-help/lab/page/benches/feedback', {}).expect(400);
        await send('/api/user-help/lab/page/benches/feedback', { useful: true, problem: 'x' }).expect(400);
        await send('/api/user-help/lab/page/benches/feedback', { problem: 'x'.repeat(2001) }).expect(400);
        expect(received).toEqual([
            { user: { id: 5, username: 'u', roles: ['facility_user'] }, message: { module: 'lab', page: 'benches', useful: false } },
            { user: { id: 5, username: 'u', roles: ['facility_user'] }, message: { module: 'core', page: 'article-welcome', problem: 'Out of date' } }
        ]);
        for (let i = 0; i < 18; i += 1) await send('/api/user-help/lab/page/benches/feedback', { useful: true }).expect(200);
        await send('/api/user-help/lab/page/benches/feedback', { useful: true }).expect(429);
    });

    test('the help itself is asked of the module: none without it, an error when it fails or hangs', async () => {
        const served = (given) => {
            const provider = createHelpProviderRegistry({ logger: silent, sourceTimeoutMs: 50 });
            if (given) provider.register('help', given);
            const server = express();
            server.use('/api/user-help', createHelpRouter({
                provider, service: createHelpService({ source: provider.source, logger: silent }),
                authenticate: (req, res, next) => { req.user = { id: 5, roles: [] }; next(); },
                getModules: () => [{ id: 'lab' }], canAccess: async () => true, logger: silent
            }));
            return server;
        };
        expect(await get(served(null), '/api/user-help')).toEqual({ modules: [], feedback: false });
        await request(served(null)).get('/api/user-help/lab').expect(404);
        const with_ = served({ source: dirSource() });
        expect((await get(with_, '/api/user-help')).modules).toEqual(['core', 'lab']);
        expect((await get(with_, '/api/user-help/lab/page/benches')).title).toBe('Benches');
        await request(served({ source: { modules: () => { throw new Error('away'); }, pages: () => [] } })).get('/api/user-help').expect(500);
        await request(served({ source: { modules: () => [], pages: () => new Promise(() => {}) } })).get('/api/user-help/lab').expect(500);
    });

    test('without a provider, or with one that fails or hangs, the other help is unchanged', async () => {
        expect(await get(app(['facility_user'], null), '/api/user-help')).toEqual({ modules: ['core', 'lab', 'other'], feedback: false });
        await request(app(['facility_user'], null)).post('/api/user-help/lab/page/benches/feedback').send({ useful: true }).expect(404);
        const failing = app(['facility_user'], { list: async () => { throw new Error('database away'); } });
        expect((await get(failing, '/api/user-help/lab')).pages.map((p) => p.page)).toEqual(['overview', 'benches', 'faq', 'whats-new']);
        const hanging = app(['facility_user'], { list: () => new Promise(() => {}) });
        expect((await get(hanging, '/api/user-help/lab')).pages).toHaveLength(4);
    });
});
