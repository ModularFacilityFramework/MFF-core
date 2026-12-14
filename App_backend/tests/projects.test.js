// Core's projects service and /api/projects: a member sees a project and a non-member does not, whatever their grant on
// the module that owns projects; modules ask the same question through coreApi.projects, which fails closed.
const express = require('express');
const request = require('supertest');
const { createProjectsService, toProject } = require('../src/core/services/projectsService');
const { createProjectsRouter } = require('../src/core/routes/projectsRoutes');

const USERS = {
    owner: { id: 1, username: 'owner', roles: ['facility_user'], group_id: null },
    member: { id: 2, username: 'member', roles: ['facility_user'], group_id: null },
    outsider: { id: 3, username: 'outsider', roles: ['facility_user'], group_id: null },
    admin: { id: 4, username: 'admin', roles: ['administrator'], group_id: null }
};

// An owner module in miniature: membership rows decide everything.
function ownerModule() {
    const projects = [
        { id: 1, number: 'P-0001', title: 'Kinase', folder_path: '/secret/path', members: { 1: 'owner', 2: 'read' }, archived: false },
        { id: 2, number: 'P-0002', title: 'Old', members: { 1: 'owner' }, archived: true }
    ];
    const levelFor = (user, p) => (user.roles.includes('administrator') ? 'admin' : p.members[user.id]);
    const shape = (user, p) => {
        const level = levelFor(user, p);
        if (!level) return null;
        return {
            id: p.id, number: p.number, title: p.title, is_personal: p.is_personal, folder_path: p.folder_path, members: p.members, archived: p.archived,
            owner_label: 'Olive Owner', access: level, can_write: level !== 'read', can_manage: level === 'owner' || level === 'admin'
        };
    };
    return {
        projects,
        list: jest.fn(async (user, { search }) => projects.filter((p) => !search || p.title.includes(search)).map((p) => shape(user, p)).filter(Boolean)),
        get: jest.fn(async (user, id) => {
            const p = projects.find((x) => String(x.id) === String(id));
            return p ? shape(user, p) : null;
        }),
        create: jest.fn(async (user, { title }) => {
            const p = { id: projects.length + 1, number: 'P-0003', title, members: { [user.id]: 'owner' }, archived: false };
            projects.push(p);
            return shape(user, p);
        })
    };
}

const quiet = { error: jest.fn() };
function setup(provider = ownerModule()) {
    const service = createProjectsService({
        loadUserById: async (id) => Object.values(USERS).find((u) => u.id === Number(id)) || null,
        logger: quiet
    });
    if (provider) service.register('science', provider);
    const app = express();
    app.use(express.json());
    const authenticateToken = (req, res, next) => {
        const user = USERS[req.headers['x-user']];
        if (!user) return res.status(401).json({ error: 'Authentication required' });
        req.user = user;
        return next();
    };
    app.use('/api/projects', createProjectsRouter({ service, authenticateToken, logger: quiet }));
    const as = (who) => ({
        get: (url) => request(app).get(url).set('x-user', who),
        post: (url, body) => request(app).post(url).set('x-user', who).send(body)
    });
    return { service, provider, app, as };
}

describe('GET /api/projects', () => {
    test('needs a login', async () => {
        const { app } = setup();
        expect((await request(app).get('/api/projects')).status).toBe(401);
        expect((await request(app).get('/api/projects/provider')).status).toBe(401);
    });

    test('a member sees the project, a non-member does not (list and single, 404)', async () => {
        const { as } = setup();
        const member = await as('member').get('/api/projects');
        expect(member.status).toBe(200);
        expect(member.body.map((p) => p.number)).toEqual(['P-0001']);
        expect((await as('member').get('/api/projects/1')).body).toMatchObject({ title: 'Kinase', access: 'read', can_write: false });
        expect((await as('outsider').get('/api/projects')).body).toEqual([]);
        const refused = await as('outsider').get('/api/projects/1');
        expect(refused.status).toBe(404);
        expect(JSON.stringify(refused.body)).not.toMatch(/Kinase/);
    });

    test('only the documented Project fields leave core', async () => {
        const { as } = setup();
        const [row] = (await as('owner').get('/api/projects')).body;
        expect(Object.keys(row).sort()).toEqual(['access', 'archived', 'can_manage', 'can_write', 'id', 'is_personal', 'is_template', 'number', 'owner_label', 'title']);
    });

    test('is_personal is passed on as a boolean (false unless the provider says true)', async () => {
        const { as, provider } = setup();
        provider.projects.push({ id: 3, number: 'P-0003', title: 'ALL', members: { 1: 'owner' }, archived: false, is_personal: true });
        const rows = (await as('owner').get('/api/projects')).body;
        expect(rows.find((p) => p.id === 3).is_personal).toBe(true);
        expect(rows.find((p) => p.id === 1).is_personal).toBe(false);
        expect((await as('owner').get('/api/projects/3')).body.is_personal).toBe(true);
    });

    test('scope all is refused to anyone who is not administrator or developer, before the provider is asked', async () => {
        const { as, provider } = setup();
        expect((await as('member').get('/api/projects?scope=all')).status).toBe(403);
        expect(provider.list).not.toHaveBeenCalled();
        expect((await as('admin').get('/api/projects?scope=all')).status).toBe(200);
        expect((await as('admin').get('/api/projects?scope=everything')).status).toBe(400);
    });

    test('search and archived are passed on; archived projects are left out unless asked for', async () => {
        const { as, provider } = setup();
        expect((await as('owner').get('/api/projects?search=Kin')).body).toHaveLength(1);
        expect(provider.list).toHaveBeenLastCalledWith(USERS.owner, { scope: 'mine', search: 'Kin', includeArchived: false });
        expect((await as('owner').get('/api/projects')).body.map((p) => p.id)).toEqual([1]);
        expect((await as('owner').get('/api/projects?archived=1')).body.map((p) => p.id)).toEqual([1, 2]);
    });

    test('without a provider: status says unavailable and the list is 404', async () => {
        const { as } = setup(null);
        expect((await as('member').get('/api/projects/provider')).body).toEqual({ available: false, module_id: null, can_create: false });
        expect((await as('member').get('/api/projects')).status).toBe(404);
    });

    test('a failing provider is a 500 without its internals; a 4xx it raises keeps its message', async () => {
        const provider = ownerModule();
        provider.list.mockRejectedValueOnce(new Error('ER_ACCESS_DENIED password=hunter2'));
        provider.create.mockRejectedValueOnce(Object.assign(new Error('That title is taken'), { status: 409 }));
        const { as } = setup(provider);
        const broken = await as('owner').get('/api/projects');
        expect(broken.status).toBe(500);
        expect(JSON.stringify(broken.body)).not.toMatch(/hunter2/);
        const taken = await as('owner').post('/api/projects', { title: 'Kinase' });
        expect([taken.status, taken.body.message]).toEqual([409, 'That title is taken']);
    });
});

describe('POST /api/projects', () => {
    test('creates for the signed-in user and returns the flat project', async () => {
        const { as } = setup();
        // creating needs a project already (or being an administrator): the owner has one
        const made = await as('owner').post('/api/projects', { title: '  Mine  ', owner_user_id: 2 });
        expect(made.status).toBe(201);
        expect(made.body).toMatchObject({ title: 'Mine', access: 'owner', can_write: true });
        expect((await as('member').get(`/api/projects/${made.body.id}`)).status).toBe(404);
    });

    test('a title is required; canCreate false refuses and hides the button', async () => {
        const provider = ownerModule();
        provider.canCreate = async (user) => user.roles.includes('administrator');
        const { as } = setup(provider);
        expect((await as('member').get('/api/projects/provider')).body).toEqual({ available: true, module_id: 'science', can_create: false });
        expect((await as('member').post('/api/projects', { title: 'x' })).status).toBe(403);
        expect(provider.create).not.toHaveBeenCalled();
        expect((await as('admin').post('/api/projects', { title: '   ' })).status).toBe(400);
    });
});

describe('coreApi.projects (membership checks for other modules)', () => {
    test('access by req.user or by user id', async () => {
        const { service } = setup();
        expect(await service.publicApi.access(USERS.member, 1)).toMatchObject({ ok: true, access: 'read', can_read: true, can_write: false, can_manage: false });
        expect(await service.publicApi.access(1, '1')).toMatchObject({ ok: true, access: 'owner', can_read: true, can_write: true, can_manage: true });
        expect(await service.publicApi.access(USERS.outsider, 1)).toMatchObject({ ok: true, access: 'none', can_read: false, can_write: false, project: null });
        expect((await service.publicApi.get(2, 1)).title).toBe('Kinase');
        expect(await service.publicApi.get(3, 1)).toBeNull();
        expect(await service.publicApi.list(3)).toEqual([]);
    });

    test('fails closed: unknown user, no id, provider error, no provider, wrong project returned, loose booleans', async () => {
        const provider = ownerModule();
        const { service } = setup(provider);
        const denied = (r) => expect(r).toMatchObject({ can_read: false, can_write: false, can_manage: false, project: null });
        denied(await service.publicApi.access(999, 1));
        denied(await service.publicApi.access(undefined, 1));
        denied(await service.publicApi.access({ username: 'no id' }, 1));
        denied(await service.publicApi.access(USERS.owner, ''));
        provider.get.mockRejectedValueOnce(new Error('db down'));
        const broken = await service.publicApi.access(USERS.owner, 1);
        denied(broken);
        expect(broken.ok).toBe(false);
        provider.get.mockResolvedValueOnce({ id: 2, access: 'owner', can_write: true });
        denied(await service.publicApi.access(USERS.owner, 1));
        provider.get.mockResolvedValueOnce({ id: 1, access: 'read', can_write: 'false', can_manage: 'no' });
        expect(await service.publicApi.access(USERS.owner, 1)).toMatchObject({ can_read: true, can_write: false, can_manage: false });
        provider.get.mockRejectedValueOnce(Object.assign(new Error('nope'), { status: 404 }));
        expect(await service.publicApi.access(USERS.owner, 1)).toMatchObject({ ok: true, access: 'none' });
        const none = setup(null).service;
        expect(none.publicApi.available()).toBe(false);
        denied(await none.publicApi.access(USERS.owner, 1));
        expect(await none.publicApi.list(USERS.owner)).toEqual([]);
    });
});

describe('coreApi.projects.createFor (a project owned by somebody else)', () => {
    function creating(createFor) {
        const provider = ownerModule();
        provider.createFor = jest.fn(createFor || (async (acting, ownerId, { title }) => ({
            id: 9, number: 'P-0009', title, access: 'admin', can_write: true, folder_path: '/secret'
        })));
        return { provider, ...setup(provider) };
    }
    const refused = (promise, status, message) => expect(promise).rejects.toMatchObject({ status, message: expect.stringMatching(message) });

    test('an administrator, as req.user or by id, gets the flat project; the provider is given the owner', async () => {
        const { service, provider } = creating();
        const made = await service.publicApi.createFor(USERS.admin, 2, { title: '  Theirs  ' });
        expect(made).toMatchObject({ id: 9, number: 'P-0009', title: 'Theirs', can_write: true });
        expect(made.folder_path).toBeUndefined();
        expect(provider.createFor).toHaveBeenLastCalledWith(USERS.admin, 2, { title: 'Theirs', description: '' }, { via: '' });
        await service.publicApi.createFor(4, 3, { title: 'By id', description: ' d ' }, { via: 'cryoEM' });
        expect(provider.createFor).toHaveBeenLastCalledWith(USERS.admin, 3, { title: 'By id', description: 'd' }, { via: 'cryoEM' });
    });

    test('a module that names no via is recorded by its id', async () => {
        const { service, provider } = creating();
        const api = service.publicApiFor('cryoem');
        expect(typeof api.createFor).toBe('function');
        await api.createFor(USERS.admin, 2, { title: 'x' });
        expect(provider.createFor.mock.calls[0][3]).toEqual({ via: 'cryoem' });
        await api.createFor(USERS.admin, 2, { title: 'x' }, { via: 'cryoEM' });
        expect(provider.createFor.mock.calls[1][3]).toEqual({ via: 'cryoEM' });
    });

    test('anyone else is refused before the provider is asked', async () => {
        const { service, provider } = creating();
        await refused(service.publicApi.createFor(USERS.owner, 2, { title: 'x' }), 403, /administrators and developers/);
        await refused(service.publicApi.createFor({ ...USERS.admin, roles: ['facility_user'] }, 2, { title: 'x' }), 403, /administrators/);
        await refused(service.publicApi.createFor(999, 2, { title: 'x' }), 404, /not a known person/);
        expect(provider.createFor).not.toHaveBeenCalled();
    });

    test('no way to do it is 501; a provider 4xx keeps its message; anything else hides it', async () => {
        await refused(setup(null).service.publicApi.createFor(USERS.admin, 2, { title: 'x' }), 501, /No installed module/);
        await refused(setup().service.publicApi.createFor(USERS.admin, 2, { title: 'x' }), 501, /No installed module/);
        const noLogin = creating(async () => { throw Object.assign(new Error('That person cannot sign in'), { status: 400 }); });
        await refused(noLogin.service.publicApi.createFor(USERS.admin, 2, { title: 'x' }), 400, /^That person cannot sign in$/);
        const broken = creating(async () => { throw new Error('ER_ACCESS_DENIED password=hunter2'); });
        await refused(broken.service.publicApi.createFor(USERS.admin, 2, { title: 'x' }), 500, /^The project could not be created$/);
        const silent = creating(async () => null);
        await refused(silent.service.publicApi.createFor(USERS.admin, 2, { title: 'x' }), 500, /did not return the new project/);
    });
});

describe('registration', () => {
    test('shape is checked, a second module cannot take over, a skipped module is removed', () => {
        const { service, provider } = setup();
        expect(() => service.register('science', { list() {} })).toThrow(/needs list/);
        expect(() => service.register('other', ownerModule())).toThrow(/already provides projects/);
        expect(() => service.register('science', provider)).not.toThrow();
        service.unregisterModule('other');
        expect(service.publicApi.available()).toBe(true);
        service.unregisterModule('science');
        expect(service.publicApi.available()).toBe(false);
    });
    test('toProject drops anything not marked readable', () => {
        expect(toProject(null)).toBeNull();
        expect(toProject({ title: 'no id' })).toBeNull();
        expect(toProject({ id: 1, access: 'none' })).toBeNull();
        expect(toProject({ id: 1, can_read: false })).toBeNull();
    });
});

describe('coreApi.getProjectWorkspace (work in a project is kept in the owner\'s storage)', () => {
    // the module says who owns each project; only the owner (user 1) has storage
    const withOwner = (ownerId = 1) => {
        const provider = ownerModule();
        const get = provider.get.getMockImplementation();
        provider.get.mockImplementation(async (user, id) => {
            const p = await get(user, id);
            return p && ownerId !== null ? { ...p, owner_id: ownerId } : p;
        });
        return provider;
    };
    const storage = jest.fn(async ({ id }) => (id === 1
        ? { active: true, path: `/store/${id}`, reason: null }
        : { active: false, path: null, reason: 'forbidden' }));
    const make = (provider) => {
        const byId = async (id) => Object.values(USERS).find((u) => u.id === Number(id)) || null;
        const service = createProjectsService({
            loadUserById: byId, loadActiveUserById: byId, getWorkspacePath: storage, logger: quiet
        });
        if (provider) service.register('science', provider);
        return service;
    };
    beforeEach(() => storage.mockClear());

    test('somebody who may write gets the owner\'s folder, never their own', async () => {
        const service = make(withOwner());
        for (const who of [USERS.owner, USERS.admin, 4]) {
            expect(await service.workspace(who, 1)).toMatchObject({ active: true, path: '/store/1', reason: null, owner_id: 1, can_write: true });
        }
        expect(storage.mock.calls.every(([u]) => u.id === 1)).toBe(true);
    });

    test('a reader gets it only for reading; an outsider and an unknown id get nothing', async () => {
        const service = make(withOwner());
        expect(await service.workspace(USERS.member, 1)).toMatchObject({ active: false, path: null, reason: 'no_access', can_write: false });
        expect(await service.workspace(USERS.member, 1, { forReading: true })).toMatchObject({ active: true, path: '/store/1', can_write: false });
        for (const who of [USERS.outsider, 99, null]) {
            expect(await service.workspace(who, 1, { forReading: true })).toMatchObject({ active: false, path: null, reason: 'no_access', owner_id: null });
        }
    });

    test('an owner without storage, a module that names no owner, no module at all', async () => {
        expect(await make(withOwner(3)).workspace(USERS.admin, 1)).toMatchObject({ active: false, path: null, reason: 'forbidden', owner_id: 3 });
        expect(await make(withOwner(null)).workspace(USERS.owner, 1)).toMatchObject({ active: false, path: null, reason: 'no_owner' });
        expect(await make(null).workspace(USERS.owner, 1)).toMatchObject({ active: false, path: null, reason: 'unavailable' });
    });

    test('a module sees the owner id on a project, and only a real one', async () => {
        expect((await make(withOwner()).publicApi.get(USERS.owner, 1)).owner_id).toBe(1);
        for (const bad of [0, -2, 'x', null, 1.5]) {
            expect(toProject({ id: 1, owner_id: bad }).owner_id).toBeUndefined();
        }
        expect(toProject({ id: 1, owner_id: 7n }).owner_id).toBe(7);
    });
});
