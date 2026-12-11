// Core's own rules about projects, the same for every module: "having a project", who may create one, requests,
// items, giving a project at registration approval, the facility setting, and coreApi.notify / hasPage.
// The last block uses real SQL (opt-in like accounts.test.js: MFF_TEST_DB_SOCKET, see scripts/isolated-db.sh).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const mariadb = require('mariadb');
const { createProjectsService } = require('../src/core/services/projectsService');
const { createProjectsRouter } = require('../src/core/routes/projectsRoutes');
const { createProjectSettingsService } = require('../src/core/services/projectSettingsService');
const { createModuleNotifyService, createModulePagesService } = require('../src/core/services/moduleNotifyService');

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));
jest.mock('../src/core/services/emailService', () => ({
    sendEmail: jest.fn().mockResolvedValue(true), sendLocalMail: jest.fn().mockResolvedValue(true)
}));

const USERS = {
    writer: { id: 1, username: 'writer', roles: ['facility_user'] },
    reader: { id: 2, username: 'reader', roles: ['facility_user'] },
    nobody: { id: 3, username: 'nobody', roles: ['facility_user'] },
    admin: { id: 4, username: 'admin', roles: ['administrator'] },
    dev: { id: 5, username: 'dev', roles: ['developer'] }
};

function provider(extra = {}) {
    const rows = [
        { id: 1, number: 'P-0001', title: 'Project template', is_template: true, members: { 4: 'owner', '*': 'read' } },
        { id: 2, number: 'P-0002', title: 'Live', members: { 1: 'write', 2: 'read' } },
        { id: 3, number: 'P-0003', title: 'Closed', archived: true, members: { 2: 'write' } },
        // a template the user may write to is still not "their project"
        { id: 4, number: 'P-0004', title: 'Second template', is_template: true, members: { 3: 'write' } }
    ];
    const shape = (user, p) => {
        const level = p.members[user.id] || p.members['*'];
        return level ? {
            id: p.id, number: p.number, title: p.title, access: level, can_write: level !== 'read', archived: !!p.archived,
            is_template: !!p.is_template, item_counts: { abcfold: 2, 'bad key!': 1, cryoem: -1, xchem: 'many' }, secret: 'x'
        } : null;
    };
    return {
        rows,
        list: jest.fn(async (user) => rows.map((p) => shape(user, p)).filter(Boolean)),
        get: jest.fn(async (user, id) => { const p = rows.find((x) => String(x.id) === String(id)); return p ? shape(user, p) : null; }),
        create: jest.fn(async (user, { title }) => ({ id: 9, number: 'P-0009', title, access: 'owner', can_write: true })),
        ...extra
    };
}

const quiet = { error: jest.fn() };
function setup({ owner = provider(), membersMayCreate = true, access = async () => false } = {}) {
    const settings = {
        value: membersMayCreate,
        getMembersMayCreate: jest.fn(async () => settings.value),
        setMembersMayCreate: jest.fn(async (v) => { settings.value = v; return v; })
    };
    const service = createProjectsService({
        loadUserById: async (id) => Object.values(USERS).find((u) => u.id === Number(id)) || null,
        canAccessModule: access, settings, logger: quiet
    });
    if (owner) service.register('science', owner);
    const app = express();
    app.use(express.json());
    app.use('/api/projects', createProjectsRouter({
        service, settings, logger: quiet,
        authenticateToken: (req, res, next) => {
            req.user = USERS[req.headers['x-user']];
            return req.user ? next() : res.status(401).json({ error: 'no' });
        }
    }));
    const as = (who) => ({
        get: (url) => request(app).get(url).set('x-user', who),
        post: (url, body) => request(app).post(url).set('x-user', who).send(body),
        put: (url, body) => request(app).put(url).set('x-user', who).send(body)
    });
    return { service, owner, settings, as, app };
}

describe('having a project', () => {
    test('only write access to a live, non-template project counts', async () => {
        const { service } = setup();
        expect(await service.publicApi.hasWritableProject(USERS.writer)).toBe(true);
        expect(await service.publicApi.hasWritableProject(USERS.reader)).toBe(false);   // read, and write on an archived one
        expect(await service.publicApi.hasWritableProject(USERS.nobody)).toBe(false);   // write on a template only
        expect(await service.publicApi.hasWritableProject(999)).toBe(false);
    });

    test('is_template and item_counts reach the browser; anything else does not', async () => {
        const { as } = setup();
        const [template] = (await as('writer').get('/api/projects')).body;
        expect(template).toMatchObject({ is_template: true, item_counts: { abcfold: 2 } });
        expect(template.item_counts).toEqual({ abcfold: 2 });
        expect(template.secret).toBeUndefined();
    });

    test('the provider\'s own has_project wins when it gives one', async () => {
        const { service } = setup({ owner: provider({ status: async () => ({ has_project: true }) }) });
        expect(await service.publicApi.hasWritableProject(USERS.nobody)).toBe(true);
    });

    test('when it cannot be told, the status says null (nothing is locked) and a server gate refuses', async () => {
        const owner = provider();
        owner.list.mockRejectedValue(new Error('db down'));
        const { service, as } = setup({ owner });
        expect((await as('writer').get('/api/projects/status')).body.has_writable_project).toBeNull();
        expect(await service.publicApi.hasWritableProject(USERS.writer)).toBe(false);
        expect(await service.publicApi.mayCreate(USERS.writer)).toBe(false);
    });
});

describe('who may create a project', () => {
    test('someone with a project may; someone without may not; administrators and developers always may', async () => {
        const { service, as, owner } = setup();
        expect(await service.publicApi.mayCreate(1)).toBe(true);
        expect(await service.publicApi.mayCreate(2)).toBe(false);
        expect(await service.publicApi.mayCreate(3)).toBe(false);
        expect(await service.publicApi.mayCreate(4)).toBe(true);
        expect(await service.publicApi.mayCreate(5)).toBe(true);
        const refused = await as('nobody').post('/api/projects', { title: 'Mine' });
        expect(refused.status).toBe(403);
        expect(refused.body.message).toMatch(/Request one/);
        expect(owner.create).not.toHaveBeenCalled();
        expect((await as('writer').post('/api/projects', { title: 'Mine' })).status).toBe(201);
    });

    test('with the facility setting off only administrators and developers may', async () => {
        const { service, as } = setup({ membersMayCreate: false });
        expect(await service.publicApi.mayCreate(USERS.writer)).toBe(false);
        expect(await service.publicApi.mayCreate(USERS.admin)).toBe(true);
        expect((await as('writer').get('/api/projects/provider')).body.can_create).toBe(false);
        expect((await as('writer').get('/api/projects/status')).body.can_create).toBe(false);
    });

    test('the provider can still refuse, and nobody may when it cannot create', async () => {
        const refusing = setup({ owner: provider({ canCreate: async () => false }) });
        expect(await refusing.service.publicApi.mayCreate(USERS.writer)).toBe(false);
        const noCreate = setup({ owner: provider({ create: undefined }) });
        expect(await noCreate.service.publicApi.mayCreate(USERS.admin)).toBe(false);
        expect(await setup({ owner: null }).service.publicApi.mayCreate(USERS.admin)).toBe(false);
    });

    test('people the provider names with createsDirectly may create with no project, whatever the setting says', async () => {
        const direct = (user) => user.id === USERS.nobody.id;
        const { service, as, owner } = setup({ membersMayCreate: false, owner: provider({ createsDirectly: jest.fn(async (user) => direct(user)) }) });
        // nobody has no project and the setting is off: still may
        expect(await service.publicApi.hasWritableProject(USERS.nobody)).toBe(false);
        expect(await service.publicApi.mayCreate(USERS.nobody)).toBe(true);
        expect((await as('nobody').get('/api/projects/status')).body).toMatchObject({ has_writable_project: false, can_create: true });
        expect((await as('nobody').get('/api/projects/provider')).body.can_create).toBe(true);
        expect((await as('nobody').post('/api/projects', { title: 'Mine' })).status).toBe(201);
        expect(owner.create).toHaveBeenCalledTimes(1);
        // everyone else keeps the ordinary rule (setting off: no)
        expect(await service.publicApi.mayCreate(USERS.writer)).toBe(false);
        expect(await service.publicApi.mayCreate(USERS.admin)).toBe(true);
        // a createsDirectly that fails or says no changes nothing
        const failing = setup({ owner: provider({ createsDirectly: async () => { throw new Error('boom'); } }) });
        expect(await failing.service.publicApi.mayCreate(USERS.writer)).toBe(true);
        expect(await failing.service.publicApi.mayCreate(USERS.nobody)).toBe(false);
        // with no create() nobody may, createsDirectly or not
        const noCreate = setup({ owner: provider({ create: undefined, createsDirectly: async () => true }) });
        expect(await noCreate.service.publicApi.mayCreate(USERS.nobody)).toBe(false);
        // asking core back from inside createsDirectly does not loop
        let api;
        const asking = setup({ owner: provider({ createsDirectly: async (user) => { await api.mayCreate(user); return false; } }) });
        api = asking.service.publicApi;
        expect(await api.mayCreate(USERS.writer)).toBe(true);
    });

    // What Science does: its status() asks coreApi.projects.mayCreate() to fill can_request. Before this was handled,
    // the two called each other until the backend ran out of memory.
    test('a provider that asks core back, from any of its functions, gets an answer instead of a loop', async () => {
        let api;
        const calls = { status: 0, canCreate: 0, list: 0 };
        const base = provider();
        const owner = {
            ...base,
            list: async (user, options) => { calls.list += 1; await api.hasWritableProject(user); await api.mayCreate(user); return base.list(user, options); },
            status: async (user) => {
                calls.status += 1;
                return { can_request: !(await api.mayCreate(user)), has_project: undefined, pending_request: null, is_approver: await api.hasWritableProject(user.id) };
            },
            canCreate: async (user) => { calls.canCreate += 1; await api.mayCreate(user); await api.status(user); return true; },
            requests: { create: async () => null, mine: async () => [], cancel: async () => {} }
        };
        const { service, as } = setup({ owner });
        api = service.publicApi;
        expect(await api.mayCreate(USERS.writer)).toBe(true);
        expect(await api.hasWritableProject(USERS.reader)).toBe(false);
        expect((await as('writer').get('/api/projects/status')).body).toMatchObject({ has_writable_project: true, can_create: true });
        expect((await as('nobody').get('/api/projects/status')).body).toMatchObject({ has_writable_project: false, can_create: false, can_request: true });
        expect((await as('writer').post('/api/projects', { title: 'Mine' })).status).toBe(201);
        expect(calls.status + calls.canCreate + calls.list).toBeLessThan(400);
    }, 10000);

    test('the guard is per chain of calls: two requests at once each ask the provider', async () => {
        const status = jest.fn(async () => { await new Promise((r) => setTimeout(r, 20)); return { has_project: true }; });
        const { service } = setup({ owner: provider({ status }) });
        expect(await Promise.all([service.publicApi.hasWritableProject(USERS.nobody), service.publicApi.hasWritableProject(USERS.nobody)])).toEqual([true, true]);
        expect(status).toHaveBeenCalledTimes(2);
    });

    test('anyone reads the setting; only administrators and developers change it', async () => {
        const { as, settings } = setup();
        expect((await as('nobody').get('/api/projects/settings')).body).toEqual({ members_may_create: true });
        expect((await as('writer').put('/api/projects/settings', { members_may_create: false })).status).toBe(403);
        expect(settings.setMembersMayCreate).not.toHaveBeenCalled();
        expect((await as('dev').put('/api/projects/settings', { members_may_create: 'no' })).status).toBe(400);
        expect((await as('admin').put('/api/projects/settings', { members_may_create: false })).body).toEqual({ members_may_create: false });
    });
});

describe('GET /api/projects/status', () => {
    test('what the tabs and the locked banner need', async () => {
        const { as } = setup({ access: async (user) => user.id === 3 });
        expect((await as('nobody').get('/api/projects/status')).body).toEqual({
            available: true, module_id: 'science', can_create: false, has_writable_project: false, can_request: false,
            is_approver: false, pending_request: null, request_link: '/dashboard?tab=science', can_open_owner: true
        });
        expect((await as('writer').get('/api/projects/status')).body).toMatchObject({ has_writable_project: true, can_open_owner: false, can_create: true });
    });

    test('the provider\'s request details are passed on; a link off the app is replaced', async () => {
        const requests = { create: async () => null, mine: async () => [], cancel: async () => {} };
        for (const bad of ['https://evil.example/x', '//evil.example', '/\\evil', 'javascript:alert(1)']) {
            const { as } = setup({
                owner: provider({
                    requests,
                    status: async () => ({ has_project: false, is_approver: true, request_link: bad, pending_request: { id: 7, title: 'Mine', secret: 1 } })
                })
            });
            expect((await as('nobody').get('/api/projects/status')).body).toMatchObject({
                can_request: true, is_approver: true, request_link: '/dashboard?tab=science', pending_request: { id: 7, title: 'Mine' }
            });
        }
        const { as } = setup({ owner: provider({ requests, status: async () => ({ can_request: false, request_link: '/dashboard?tab=science&view=request' }) }) });
        expect((await as('nobody').get('/api/projects/status')).body).toMatchObject({ can_request: false, request_link: '/dashboard?tab=science&view=request' });
    });

    test('without a provider, and a failing status(), nothing breaks', async () => {
        expect((await setup({ owner: null }).as('nobody').get('/api/projects/status')).body).toMatchObject({ available: false, has_writable_project: null });
        const { as } = setup({ owner: provider({ status: async () => { throw new Error('boom'); } }) });
        expect((await as('writer').get('/api/projects/status')).body).toMatchObject({ has_writable_project: true, pending_request: null });
    });
});

describe('project requests and items', () => {
    const requestsProvider = () => ({
        create: jest.fn(async (user, data) => ({ id: 1, ...data, status: 'pending', secret: 1 })),
        mine: jest.fn(async () => [{ id: 1, title: 'x', status: 'pending' }, { title: 'no id' }]),
        cancel: jest.fn(async () => {})
    });

    test('anyone signed in can request, list their own and cancel; input is checked', async () => {
        const requests = requestsProvider();
        const { as } = setup({ owner: provider({ requests }) });
        const made = await as('nobody').post('/api/projects/requests', { title: ' New ', description: ' why ', group_id: '3', status: 'approved' });
        expect(made.status).toBe(201);
        expect(requests.create).toHaveBeenCalledWith(USERS.nobody, { title: 'New', description: 'why', group_id: 3, pi_user_id: null });
        expect(made.body.secret).toBeUndefined();
        expect((await as('nobody').post('/api/projects/requests', { title: '  ' })).status).toBe(400);
        expect((await as('nobody').post('/api/projects/requests', { title: 'x', pi_user_id: -1 })).status).toBe(400);
        expect((await as('nobody').get('/api/projects/requests')).body).toEqual([{ id: 1, title: 'x', status: 'pending' }]);
        expect((await as('nobody').post('/api/projects/requests/1/cancel')).body).toEqual({ cancelled: true });
        expect(requests.cancel).toHaveBeenCalledWith(USERS.nobody, '1');
    });

    test('a provider without requests or items answers 404', async () => {
        const { as } = setup();
        expect((await as('writer').get('/api/projects/requests')).status).toBe(404);
        expect((await as('writer').get('/api/projects/2/items')).status).toBe(404);
    });

    test('items only for a project the user can read; module filter passed on; links stay inside the app', async () => {
        const items = jest.fn(async () => [
            { id: 1, module_id: 'abcfold', title: 'a', link: '/dashboard?tab=abcfold', path: '/secret' },
            { id: 2, title: 'b', link: 'https://evil.example' }
        ]);
        const { as } = setup({ owner: provider({ items }) });
        const rows = (await as('reader').get('/api/projects/2/items?module_id=abcfold')).body;
        expect(rows).toEqual([{ id: 1, module_id: 'abcfold', title: 'a', link: '/dashboard?tab=abcfold' }, { id: 2, title: 'b' }]);
        expect(items).toHaveBeenCalledWith(USERS.reader, '2', { moduleId: 'abcfold' });
        items.mockClear();
        expect((await as('nobody').get('/api/projects/2/items')).status).toBe(404);
        expect(items).not.toHaveBeenCalled();
    });
});

describe('giving a project at approval (service)', () => {
    const assignment = () => ({
        options: jest.fn(async () => ({ projects: [{ id: 2, number: 'P-0002', title: 'Live', owner_label: 'O', target_access: 'weird', secret: 1 }] })),
        apply: jest.fn(async (approver, target, { create }) => ({ created: create ? { id: 9, title: create.title, access: 'write', can_write: true } : null, granted: 1 }))
    });

    test('options are cleaned; without support it says unavailable', async () => {
        const { service } = setup({ owner: provider({ assignment: assignment() }) });
        expect(await service.assignmentOptions(USERS.admin, 3)).toEqual({ available: true, projects: [{ id: 2, number: 'P-0002', title: 'Live', owner_label: 'O', target_access: 'none' }] });
        expect(await setup().service.assignmentOptions(USERS.admin, 3)).toEqual({ available: false, projects: [] });
        await expect(setup().service.applyAssignment(USERS.admin, 3, { create: { title: 'x' } })).rejects.toMatchObject({ status: 404 });
    });

    test('only administrators and developers; the body is checked before the provider sees it', async () => {
        const part = assignment();
        const { service } = setup({ owner: provider({ assignment: part }) });
        await expect(service.assignmentOptions(USERS.writer, 3)).rejects.toMatchObject({ status: 403 });
        await expect(service.applyAssignment(USERS.writer, 3, { create: { title: 'x' } })).rejects.toMatchObject({ status: 403 });
        for (const bad of [{}, { grants: [] }, { create: { title: ' ' } }, { grants: [{ project_id: 2, access: 'owner' }] },
            { grants: [{ access: 'read' }] }, { grants: 'all' }, { grants: [{ project_id: 2, access: 'read' }, { project_id: '2', access: 'write' }] }]) {
            await expect(service.applyAssignment(USERS.admin, 3, bad)).rejects.toMatchObject({ status: 400 });
        }
        expect(part.apply).not.toHaveBeenCalled();
        const done = await service.applyAssignment(USERS.dev, 3, { create: { title: ' Theirs ' }, grants: [{ project_id: 2, access: 'read', extra: 1 }] });
        expect(part.apply).toHaveBeenCalledWith(USERS.dev, 3, { create: { title: 'Theirs', description: '' }, grants: [{ project_id: 2, access: 'read' }] });
        expect(done).toMatchObject({ granted: 1, created: { id: 9, title: 'Theirs' } });
    });

    test('a provider with a half-made part is refused at registration', () => {
        for (const bad of [{ requests: { create() {} } }, { assignment: {} }, { status: true }, { items: 'x' }]) {
            expect(() => setup({ owner: provider(bad) })).toThrow(/needs list/);
        }
    });
});

describe('coreApi.notify', () => {
    const make = (users, sendEmail = jest.fn().mockResolvedValue(true), logger = quiet) => {
        const inserted = [];
        const run = jest.fn(async (sql, params) => {
            if (/^INSERT/.test(sql)) { inserted.push(params); return {}; }
            return users.filter((u) => params.includes(u.id));
        });
        return { service: createModuleNotifyService({ run, sendEmail, logger }), inserted, sendEmail, run };
    };

    test('stores and e-mails each person once; text is escaped; only active login accounts are asked for', async () => {
        const { service, inserted, sendEmail, run } = make([{ id: 1, email: 'a@x.org', first_name: '<b>A</b>' }, { id: 2, email: '' }]);
        const done = await service.notify('science', [1, '1', 2, -4, 'x'], { title: 'Approved\r\nBcc: x', message: '<script>', link: '/dashboard?tab=science' });
        expect(done).toEqual({ ok: true, notified: 2, emailed: 1, error: null });
        expect(run.mock.calls[0][0]).toMatch(/status = 'active'/);
        expect(run.mock.calls[0][0]).not.toMatch(/account_type/);      // a no-login account is told like any other
        expect(inserted[0][1]).toBe('module:science');
        expect(JSON.parse(inserted[0][2])).toEqual({ title: 'Approved Bcc: x', message: '<script>', link: '/dashboard?tab=science', module_id: 'science' });
        const mail = sendEmail.mock.calls[0][0];
        expect(mail.subject).not.toMatch(/[\r\n]/);
        expect(mail.html).not.toMatch(/<script>|<b>A/);
    });

    describe('web addresses in the message', () => {
        const send = async (message, extra = {}) => {
            const { service, sendEmail } = make([{ id: 1, email: 'a@x.org', first_name: 'A' }]);
            await service.notify('cryoem', 1, { title: 't', message, ...extra });
            return sendEmail.mock.calls[0][0];
        };

        test('every http(s) address becomes a link, the "*" included, in the HTML; the text part has it as written', async () => {
            const url = 'http://files.example.org:8000/browse/PRJ1-A*';
            const mail = await send(`Export done.\nBrowse: ${url}\nOther: https://example.org/a?x=1&y=2#top`);
            expect(mail.html).toContain(`<a href="${url}">${url}</a>`);
            expect(mail.html).toContain('<a href="https://example.org/a?x=1&amp;y=2#top">https://example.org/a?x=1&amp;y=2#top</a>');
            expect(mail.html).toMatch(/Export done\.<br>Browse: <a /);
            expect(mail.text).toBe(`Hello A,\n\nExport done.\nBrowse: ${url}\nOther: https://example.org/a?x=1&y=2#top\n`);
        });

        test('the end of a sentence is not part of the address; brackets that belong to it are', async () => {
            const mail = await send('See http://h.org/p/*. Or (http://h.org/q), or http://h.org/w_(x), or <http://h.org/z>; done: http://h.org/a?b=1!');
            for (const url of ['http://h.org/p/*', 'http://h.org/q', 'http://h.org/w_(x)', 'http://h.org/z', 'http://h.org/a?b=1']) {
                expect(mail.html).toContain(`<a href="${url}">${url}</a>`);
            }
            expect(mail.html).toContain('</a>.');
            expect(mail.html).toContain('(<a href="http://h.org/q">http://h.org/q</a>)');
        });

        test('nothing from the message can become markup or another kind of link', async () => {
            const mail = await send('<script>x</script> javascript:alert(1) ftp://h.org/f http://h.org/"onmouseover="x <b>http://</b> "><img src=x> http://');
            expect(mail.html).not.toMatch(/<script|<img|<b>/);
            expect(mail.html).not.toMatch(/href="(?!https?:\/\/h\.org\/)/);
            expect(mail.html).not.toMatch(/"onmouseover/);
            expect(mail.html).toContain('&lt;script&gt;');
            expect(mail.html).not.toContain('<a href="ftp');
            expect(mail.html).not.toContain('<a href="javascript');
        });

        test('the same in an e-mail to several people, and the Open link is in both parts', async () => {
            const config = require('../src/core/config/app');
            const before = config.frontendUrl;
            config.frontendUrl = 'https://mff.example.org/MFF';
            const { service, sendEmail } = make([{ id: 1, email: 'a@x.org' }, { id: 2, email: 'b@x.org' }]);
            try {
                await service.notify('cryoem', 1, { title: 't', message: 'Look at http://h.org/x', link: '/cryoem', cc: [2] });
            } finally {
                config.frontendUrl = before;
            }
            const mail = sendEmail.mock.calls[0][0];
            expect(mail.html).toContain('<a href="http://h.org/x">http://h.org/x</a>');
            expect(mail.text).toMatch(/^Hello,\n\nLook at http:\/\/h\.org\/x\n/);
            expect(mail.text).toContain('Open: https://mff.example.org/MFF/cryoem');
            expect(mail.html).toContain('>Open</a>');
        });

        test('a message without an address is as before', async () => {
            const mail = await send('Line 1\nLine 2 & <more>');
            expect(mail.html).toBe('<p>Hello A,</p><p>Line 1<br>Line 2 &amp; &lt;more&gt;</p>');
            expect(mail.text).toBe('Hello A,\n\nLine 1\nLine 2 & <more>\n');
        });
    });

    describe('with cc: one e-mail everyone sees', () => {
        const people = [
            { id: 1, email: 'a@x.org', first_name: 'A' }, { id: 2, email: 'B@x.org', first_name: 'B' },
            { id: 3, email: 'boss@x.org', first_name: 'Boss' }, { id: 4, email: '' }, { id: 5, email: 'not an address' },
            { id: 6, email: 'b@x.org', first_name: 'Same address as 2' }
        ];

        test('To for the first list, Cc for the second, one message, a row for each person', async () => {
            const { service, inserted, sendEmail } = make(people, jest.fn().mockResolvedValue({ accepted: ['a@x.org', 'B@x.org', 'boss@x.org'], rejected: [] }));
            const done = await service.notify('cryoem', [1, 2], { title: 'Export done', message: 'Line 1\nLine 2', link: '/cryoem', cc: [3, 2, 1] });
            expect(done).toEqual({ ok: true, notified: 3, emailed: 3, error: null });
            expect(sendEmail).toHaveBeenCalledTimes(1);
            const mail = sendEmail.mock.calls[0][0];
            expect(mail.to).toEqual(['a@x.org', 'B@x.org']);
            expect(mail.cc).toEqual(['boss@x.org']);          // a person in both lists is in To only
            expect(mail.subject).toBe('Export done');
            expect(mail.html).toMatch(/^<p>Hello,<\/p>/);
            expect(mail.html).not.toMatch(/Hello A|Hello B/);
            expect(mail.html).toMatch(/Line 1<br>Line 2/);
            expect(inserted.map((p) => p[0])).toEqual([1, 2, 3]);
        });

        test('emailed counts what the mail server accepted; an empty cc still means one message', async () => {
            const { service, sendEmail } = make(people, jest.fn().mockResolvedValue({ accepted: ['a@x.org'], rejected: ['B@x.org'] }));
            expect(await service.notify('cryoem', [1, 2], { title: 'x', cc: [] })).toEqual({ ok: true, notified: 2, emailed: 1, error: null });
            expect(sendEmail).toHaveBeenCalledTimes(1);
            expect(sendEmail.mock.calls[0][0]).not.toHaveProperty('cc');
        });

        test('a mailer that gives no answer is counted by recipients; a duplicate or bad address is left out', async () => {
            const { service, sendEmail } = make(people);
            expect(await service.notify('cryoem', [2, 4, 5], { title: 'x', cc: [6, 3] })).toMatchObject({ notified: 5, emailed: 2 });
            expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: ['B@x.org'], cc: ['boss@x.org'] });
        });

        test('nobody to address in To: the Cc people are addressed instead; nobody at all sends nothing', async () => {
            const { service, sendEmail } = make(people);
            expect(await service.notify('cryoem', [4], { title: 'x', cc: [3] })).toMatchObject({ ok: true, notified: 2, emailed: 1 });
            expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: ['boss@x.org'] });
            expect(sendEmail.mock.calls[0][0]).not.toHaveProperty('cc');
            expect(await service.notify('cryoem', [4], { title: 'x', cc: [5] })).toMatchObject({ ok: true, notified: 2, emailed: 0 });
            expect(sendEmail).toHaveBeenCalledTimes(1);
        });

        test('a failing mailer is not an error; the limit counts both lists; inactive people are not asked for', async () => {
            const { service, run } = make(people, jest.fn().mockRejectedValue(new Error('no smtp')));
            expect(await service.notify('cryoem', 1, { title: 'x', cc: 3 })).toEqual({ ok: true, notified: 2, emailed: 0, error: null });
            const many = Array.from({ length: 101 }, (_, i) => i + 1);
            expect(await service.notify('cryoem', many, { title: 'x', cc: Array.from({ length: 100 }, (_, i) => i + 500) })).toMatchObject({ ok: false, notified: 0 });
            expect(run.mock.calls[0][0]).toMatch(/status = 'active'/);
            expect(run.mock.calls[0][0]).not.toMatch(/account_type/);
            expect(await service.notify('cryoem', [], { title: 'x', cc: [3] })).toMatchObject({ ok: false });
        });

        test('without cc nothing changes: one message for each person', async () => {
            const { service, sendEmail } = make(people);
            await service.notify('cryoem', [1, 2], { title: 'x' });
            expect(sendEmail.mock.calls.map((c) => c[0].to)).toEqual(['a@x.org', 'B@x.org']);
        });
    });

    describe('extraTo: addresses of people with no account', () => {
        const people = [
            { id: 1, email: 'a@x.org', first_name: 'A' }, { id: 2, email: 'B@x.org', first_name: 'B' },
            { id: 3, email: 'boss@x.org', first_name: 'Boss' }
        ];
        const ask = (mail) => jest.fn().mockResolvedValue(mail);

        test('they join To of the one e-mail, with or without cc; no row for them; the answer counts them', async () => {
            const { service, inserted, sendEmail } = make(people, ask({ accepted: ['a@x.org', 'student@lab.org', 'boss@x.org'], rejected: [] }));
            const done = await service.notify('cryoem', [1], { title: 'Export done', cc: [3], extraTo: ['student@lab.org'] });
            expect(done).toEqual({ ok: true, notified: 2, emailed: 3, error: null, extraEmailed: 1, extraDropped: 0 });
            expect(sendEmail).toHaveBeenCalledTimes(1);
            const mail = sendEmail.mock.calls[0][0];
            expect(mail.to).toEqual(['a@x.org', 'student@lab.org']);
            expect(mail.cc).toEqual(['boss@x.org']);
            expect(mail.html).toMatch(/^<p>Hello,<\/p>/);
            expect(inserted.map((p) => p[0])).toEqual([1, 3]);           // accounts only
            // without cc: still ONE e-mail (the extra address is in it), not one per person
            const second = make(people, ask({ accepted: ['a@x.org', 'B@x.org', 'student@lab.org'], rejected: [] }));
            expect(await second.service.notify('cryoem', [1, 2], { title: 'x', extraTo: 'student@lab.org' }))
                .toEqual({ ok: true, notified: 2, emailed: 3, error: null, extraEmailed: 1, extraDropped: 0 });
            expect(second.sendEmail).toHaveBeenCalledTimes(1);
            expect(second.sendEmail.mock.calls[0][0].to).toEqual(['a@x.org', 'B@x.org', 'student@lab.org']);
        });

        test('malformed ones are dropped and counted, an address listed twice or also an account is sent once', async () => {
            const { service, sendEmail } = make(people);
            const done = await service.notify('cryoem', [1], {
                title: 'x', extraTo: ['not an address', '', 42, 'x@y', 'A@X.ORG', ' new@lab.org ', 'NEW@lab.org', 'a@b.org\nBcc: z@z.org']
            });
            expect(done).toMatchObject({ ok: true, extraDropped: 5, emailed: 2, extraEmailed: 1 });
            expect(sendEmail.mock.calls[0][0].to).toEqual(['a@x.org', 'new@lab.org']);
            // an extra address that is also an account in Cc goes to To only
            const other = make(people);
            await other.service.notify('cryoem', [1], { title: 'x', cc: [3], extraTo: ['BOSS@x.org'] });
            expect(other.sendEmail.mock.calls[0][0]).toMatchObject({ to: ['a@x.org', 'BOSS@x.org'] });
            expect(other.sendEmail.mock.calls[0][0]).not.toHaveProperty('cc');
        });

        test('no accounts but a valid extra address still sends; only bad addresses is an error; more than 20 is refused', async () => {
            const { service, inserted, sendEmail } = make(people, ask({ accepted: ['student@lab.org'], rejected: [] }));
            expect(await service.notify('cryoem', [], { title: 'x', extraTo: ['student@lab.org'] }))
                .toEqual({ ok: true, notified: 0, emailed: 1, error: null, extraEmailed: 1, extraDropped: 0 });
            expect(sendEmail.mock.calls[0][0].to).toEqual(['student@lab.org']);
            expect(inserted).toEqual([]);
            expect(await service.notify('cryoem', [], { title: 'x', extraTo: ['nope'] })).toMatchObject({ ok: false, extraDropped: 1 });
            const many = Array.from({ length: 21 }, (_, i) => `p${i}@lab.org`);
            expect(await service.notify('cryoem', [1], { title: 'x', extraTo: many })).toMatchObject({ ok: false, notified: 0, emailed: 0 });
            expect(sendEmail).toHaveBeenCalledTimes(1);
            const twenty = many.slice(0, 20);
            expect(await service.notify('cryoem', [1], { title: 'x', extraTo: twenty })).toMatchObject({ ok: true, extraDropped: 0 });
        });

        test('extraEmailed counts only the extra addresses the mail server accepted; a mailer with no answer counts them all; a failure is 0', async () => {
            const partial = make(people, ask({ accepted: ['a@x.org', 'one@lab.org'], rejected: ['two@lab.org'] }));
            expect(await partial.service.notify('cryoem', [1], { title: 'x', extraTo: ['one@lab.org', 'two@lab.org'] }))
                .toMatchObject({ emailed: 2, extraEmailed: 1 });
            const silent = make(people);
            expect(await silent.service.notify('cryoem', [1], { title: 'x', extraTo: ['one@lab.org', 'two@lab.org'] }))
                .toMatchObject({ emailed: 3, extraEmailed: 2 });
            const failing = make(people, jest.fn().mockRejectedValue(new Error('no smtp')));
            expect(await failing.service.notify('cryoem', [1], { title: 'x', extraTo: ['one@lab.org'] }))
                .toMatchObject({ ok: true, emailed: 0, extraEmailed: 0 });
        });

        test('the addresses are never logged or returned', async () => {
            const logs = { error: jest.fn() };
            const { service } = make(people, jest.fn().mockRejectedValue(new Error('no smtp')), logs);
            const done = await service.notify('cryoem', [1], { title: 'x', extraTo: ['secret.person@lab.org', 'bad'] });
            expect(JSON.stringify(done)).not.toMatch(/secret/);
            expect(JSON.stringify(logs.error.mock.calls)).not.toMatch(/secret/);
        });

        test('without extraTo the answer has the same fields as before', async () => {
            const { service } = make(people);
            expect(await service.notify('cryoem', [1], { title: 'x' })).toEqual({ ok: true, notified: 1, emailed: 1, error: null });
        });
    });

    test('never throws: bad input, an outside link, a failing mailer or database', async () => {
        const { service } = make([{ id: 1, email: 'a@x.org' }], jest.fn().mockRejectedValue(new Error('no smtp')));
        expect(await service.notify('science', [], { title: 'x' })).toMatchObject({ ok: false });
        expect(await service.notify('science', 1, {})).toMatchObject({ ok: false });
        expect(await service.notify('science', 1, { title: 'x', link: 'https://evil.example' })).toMatchObject({ ok: false, notified: 0 });
        expect(await service.notify('science', 1, { title: 'x' })).toEqual({ ok: true, notified: 1, emailed: 0, error: null });
        const broken = createModuleNotifyService({ run: async () => { throw new Error('down'); }, sendEmail: jest.fn(), logger: quiet });
        expect(await broken.notify('science', 1, { title: 'x' })).toMatchObject({ ok: false, error: 'Could not send the notification' });
    });
});

describe('coreApi.hasPage / listPageUsers', () => {
    const rows = [{ id: 1, username: 'a', first_name: 'A', last_name: 'A', email: 'a@x.org' }, { id: 2, username: 'b', first_name: 'B', last_name: 'B', email: 'b@x.org' }];
    const service = createModulePagesService({
        run: async (sql, params) => (params.length ? rows.filter((r) => r.id === params[0]) : rows),
        loadUserById: async (id) => ({ id: Number(id), roles: [] }),
        canAccessPage: async (user, moduleId, key) => moduleId === 'science' && key === 'project_approvals' && user.id === 2,
        getDeclaredPageKeys: (id) => (id === 'science' ? ['project_approvals'] : []),
        logger: quiet
    });

    test('only the module\'s own declared pages, only active people', async () => {
        expect(await service.hasPage('science', 2, 'project_approvals')).toBe(true);
        expect(await service.hasPage('science', 1, 'project_approvals')).toBe(false);
        expect(await service.hasPage('science', 99, 'project_approvals')).toBe(false);
        expect(await service.hasPage('science', 2, 'undeclared')).toBe(false);
        expect(await service.hasPage('abcfold', 2, 'project_approvals')).toBe(false);
        expect((await service.listPageUsers('science', 'project_approvals')).map((u) => u.id)).toEqual([2]);
        expect(await service.listPageUsers('abcfold', 'project_approvals')).toEqual([]);
    });
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const DB = `mff_test_prj_${process.pid}`;
const conf = (database) => ({
    ...(SOCKET ? { socketPath: SOCKET } : { host: HOST }),
    user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});
const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('projectRules.test.js real-SQL tests skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');

d('projects at approval and the setting (real SQL)', () => {
    let admin, pool, app, signAccessToken, assignment;
    const ids = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        assignment = {
            options: jest.fn(async () => ({ projects: [{ id: 2, number: 'P-0002', title: 'Live', target_access: 'none' }] })),
            apply: jest.fn(async () => ({ created: null, granted: 1 }))
        };
        app.projectsService.register('science', provider({ assignment }));
        const mk = async (u, role, extra = {}) => {
            const r = await pool.query(
                "INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, registration_pending) VALUES (?, 'x', ?, 'T', ?, ?, ?)",
                [u, u, `${u}@example.org`, extra.status || 'active', extra.pending ? 1 : 0]);
            ids[u] = r.insertId;
            await pool.query('UPDATE setup_users SET totp_enabled = 1 WHERE id = ?', [r.insertId]);   // two-factor set up, as a signed-in person has
            await pool.query('INSERT INTO setup_user_roles (user_id, role_id) SELECT ?, id FROM setup_roles WHERE role = ?', [r.insertId, role]);
        };
        await mk('adm', 'administrator');
        await mk('fm', 'facility_manager');
        await mk('newbie', 'facility_user', { status: 'inactive', pending: true });
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (pool) await pool.end();
    });

    test('options before approval; applying waits for the approval; only administrators and developers', async () => {
        const options = await request(app).get(`${API}/users/${ids.newbie}/project-options`).set(as('adm'));
        expect(options.status).toBe(200);
        expect(options.body).toMatchObject({ success: true, available: true, projects: [{ id: 2 }] });
        expect(assignment.options).toHaveBeenCalledWith(expect.objectContaining({ id: ids.adm }), ids.newbie);
        const body = { grants: [{ project_id: 2, access: 'write' }] };
        const early = await request(app).post(`${API}/users/${ids.newbie}/project-assignment`).set(as('adm')).send(body);
        expect(early.status).toBe(409);
        expect(assignment.apply).not.toHaveBeenCalled();
        expect((await request(app).get(`${API}/users/${ids.newbie}/project-options`).set(as('fm'))).status).toBe(403);
        expect((await request(app).post(`${API}/users/${ids.newbie}/project-assignment`).set(as('fm')).send(body)).status).toBe(403);

        expect((await request(app).post(`${API}/users/${ids.newbie}/approve`).set(as('adm'))).status).toBe(200);
        const done = await request(app).post(`${API}/users/${ids.newbie}/project-assignment`).set(as('adm')).send(body);
        expect(done.status).toBe(200);
        expect(done.body).toMatchObject({ success: true, granted: 1 });
    });

    test('a refusal by the owner module keeps its message; a failure hides its details; unknown users are 404', async () => {
        assignment.apply.mockRejectedValueOnce(Object.assign(new Error('That project is archived'), { status: 400 }));
        const body = { grants: [{ project_id: 2, access: 'read' }] };
        const refused = await request(app).post(`${API}/users/${ids.newbie}/project-assignment`).set(as('adm')).send(body);
        expect([refused.status, refused.body.message]).toEqual([400, 'That project is archived']);
        assignment.apply.mockRejectedValueOnce(new Error('password=hunter2'));
        const broken = await request(app).post(`${API}/users/${ids.newbie}/project-assignment`).set(as('adm')).send(body);
        expect(broken.status).toBe(500);
        expect(JSON.stringify(broken.body)).not.toMatch(/hunter2/);
        expect((await request(app).get(`${API}/users/999999/project-options`).set(as('adm'))).status).toBe(404);
    });

    test('the setting: default yes without its table, which the first change creates', async () => {
        const run = (sql, params) => pool.query(sql, params);
        await pool.query('DROP TABLE core_settings');
        const settings = createProjectSettingsService({ run });
        expect(await settings.getMembersMayCreate()).toBe(true);
        await settings.setMembersMayCreate(false, ids.adm);
        expect(await settings.getMembersMayCreate()).toBe(false);
        expect((await request(app).get(`${API}/projects/settings`).set(as('adm'))).body).toEqual({ members_may_create: false });
        await settings.setMembersMayCreate(true, ids.adm);
        expect(await settings.getMembersMayCreate()).toBe(true);
    });
});
