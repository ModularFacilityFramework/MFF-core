// The one place "projects" come from on the server. The module that owns projects registers a provider
// (coreApi.registerProjectsProvider, bound to that module's id by moduleLoader.js). Core then:
//   - serves it to every signed-in user's browser (routes/projectsRoutes.js -> /api/projects), so core's shared
//     ProjectTabs and ProjectPicker work for a project member who has no grant on the owner module itself;
//   - answers other modules' membership checks (coreApi.projects.access/get/list/status), with no HTTP call and no
//     manifest "requires".
// WHO MAY SEE OR CHANGE A PROJECT IS THE PROVIDER'S DECISION (its own membership rules), always for the user core
// passes in. Core never adds access: it only drops what is not marked readable and fails closed on any error.
//
// Core's own rules, the same for every module:
//   - "having a project" = write access to at least one project that is not archived and not the Project template.
//     Without one, project tasks are locked and the person cannot create a project: they request one.
//   - administrators and developers may always create. So may anyone the provider names with createsDirectly(user)
//     (the provider owns that list, e.g. by role or job position): with no project yet, no request, whatever the
//     facility setting says. Everyone else only when they have a project AND the facility setting "people who have a
//     project may create more" is on (default on) AND the provider agrees (canCreate).
//
//   provider = {
//     list(user, { scope, search, includeArchived }) -> Project[]   scope 'mine'|'shared'|'all'; only readable ones
//     get(user, id)                                  -> Project | null   (null: absent OR not readable by this user)
//     // everything below is optional
//     create(user, { title, description })           -> Project
//     createFor(acting, ownerUserId, { title, description }, { via }) -> Project as the acting person sees it. Answers
//                  coreApi.projects.createFor (a module making a project owned by somebody else). Refuses with an Error
//                  with a 4xx .status and a plain message, having written nothing.
//     canCreate(user)                                -> boolean     (the provider's own reason to refuse; default true)
//     createsDirectly(user)                          -> boolean     (default false: may create with no project and no request)
//     status(user)    -> { has_project?, can_request?, is_approver?, pending_request?: { id, title, created_at }, request_link? }
//     requests: { create(user, { title, description, group_id, pi_user_id }) -> Request, mine(user) -> Request[], cancel(user, id) }
//     items(user, projectId, { moduleId })           -> Item[] | null   (null: not readable)
//     assignment: { options(approver, targetUserId) -> { projects: [...] },
//                   apply(approver, targetUserId, { create, grants }) -> { created: Project | null, granted: n } }
//   }
//   user = { id, username, email, group_id, roles: [names] }  (core's req.user)

const { AsyncLocalStorage } = require('async_hooks');

const SCOPES = ['mine', 'shared', 'all'];
const ADMIN_ROLES = ['administrator', 'developer'];
const FIELDS = ['id', 'number', 'title', 'owner_id', 'owner_label', 'access', 'item_count', 'updated_at'];
const REQUEST_FIELDS = ['id', 'title', 'description', 'group_id', 'group_label', 'pi_user_id', 'pi_label', 'status',
    'decision_note', 'project_id', 'created_at', 'decided_at'];
const ITEM_FIELDS = ['id', 'module_id', 'item_type', 'item_id', 'title', 'status', 'created_by', 'created_by_label',
    'created_at', 'updated_at'];
const OPTION_FIELDS = ['id', 'number', 'title', 'owner_label'];
const TARGET_ACCESS = ['none', 'read', 'write', 'owner'];
const GRANT_LEVELS = ['read', 'write'];

const yes = (v) => v === true || v === 1;
const pick = (source, fields) => {
    const out = {};
    for (const f of fields) {
        if (source[f] !== undefined) out[f] = source[f];
    }
    return out;
};
const present = (v) => v !== undefined && v !== null && v !== '';
const isAdmin = (user) => ((user && user.roles) || []).some((r) => ADMIN_ROLES.includes(r));

// A link a provider hands to a browser: only a path inside this app.
const appLink = (v) => (typeof v === 'string' && /^\/(?![/\\])/.test(v) && !/[\u0000-\u001f]/.test(v) ? v : null);

// { "<moduleid>": count } with anything else dropped.
function toItemCounts(counts) {
    if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return undefined;
    const out = {};
    for (const [key, value] of Object.entries(counts)) {
        const n = Number(value);
        if (/^[a-z0-9_-]{1,64}$/i.test(key) && Number.isInteger(n) && n >= 0) out[key] = n;
    }
    return out;
}

// The Project shape core passes on, and nothing else (a provider's internal fields - paths, member lists - never
// reach a browser or another module through here). null for anything that is not a readable project.
function toProject(p) {
    if (!p || typeof p !== 'object' || !present(p.id)) return null;
    if (p.access === 'none' || p.can_read === false) return null;
    const out = pick(p, FIELDS);
    const ownerId = Number(out.owner_id);      // a user id, or not there at all
    if (Number.isSafeInteger(ownerId) && ownerId > 0) out.owner_id = ownerId;
    else delete out.owner_id;
    out.can_write = yes(p.can_write);
    out.can_manage = yes(p.can_manage);
    out.archived = yes(p.archived);
    out.is_template = yes(p.is_template);
    out.is_personal = yes(p.is_personal);
    const counts = toItemCounts(p.item_counts);
    if (counts) out.item_counts = counts;
    return out;
}

// A project someone can put new work in. The only definition of "having a project".
const isOwnWork = (p) => !!p && p.can_write === true && !p.archived && !p.is_template;

const toRequest = (r) => (r && typeof r === 'object' && present(r.id) ? pick(r, REQUEST_FIELDS) : null);

function toItem(i) {
    if (!i || typeof i !== 'object' || !present(i.id)) return null;
    const out = pick(i, ITEM_FIELDS);
    const link = appLink(i.link);
    if (link) out.link = link;
    return out;
}

class ProjectsError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'ProjectsError';
        this.status = status;
    }
}

const isFn = (v) => typeof v === 'function';
const optionalFns = (object, names) => object === undefined || (!!object && typeof object === 'object' && names.every((n) => isFn(object[n])));

function createProjectsService({ loadUserById, loadActiveUserById, canAccessModule, settings, getWorkspacePath, logger = console } = {}) {
    let owner = null; // { moduleId, provider }

    // A provider may ask core the same questions core is asking it (its status() calling coreApi.projects.mayCreate()
    // is the natural way to fill can_request). Core must then answer without calling that provider function again, or
    // the two call each other until the process runs out of memory. This remembers, along each chain of calls, which
    // question about which user is already being asked.
    const asking = new AsyncLocalStorage();
    const isAsking = (what, user) => !!asking.getStore() && asking.getStore().has(`${what}:${user && user.id}`);
    const whileAsking = (what, user, fn) => asking.run(new Set([...(asking.getStore() || []), `${what}:${user && user.id}`]), fn);

    function register(moduleId, provider) {
        const ok = provider && isFn(provider.list) && isFn(provider.get)
            && ['create', 'createFor', 'canCreate', 'createsDirectly', 'status', 'items'].every((n) => provider[n] === undefined || isFn(provider[n]))
            && optionalFns(provider.requests, ['create', 'mine', 'cancel'])
            && optionalFns(provider.assignment, ['options', 'apply']);
        if (!ok) {
            throw new Error('registerProjectsProvider: provider needs list(user, options), get(user, id); optional: create, createFor, canCreate, createsDirectly, status, items, '
                + 'requests { create, mine, cancel }, assignment { options, apply }');
        }
        if (owner && owner.moduleId !== moduleId) {
            throw new Error(`registerProjectsProvider: module '${owner.moduleId}' already provides projects - only one module can`);
        }
        owner = { moduleId, provider };
    }

    // Used by the module loader when a module is skipped after it had registered.
    function unregisterModule(moduleId) {
        if (owner && owner.moduleId === moduleId) owner = null;
    }

    function requireProvider() {
        if (!owner) throw new ProjectsError(404, 'Projects are not available: no installed module provides them');
        return owner.provider;
    }

    function requirePart(name, message) {
        const provider = requireProvider();
        if (!provider[name]) throw new ProjectsError(404, message);
        return provider;
    }

    // A req.user, or a user id (for work with no live request).
    async function resolveUser(userOrId) {
        if (userOrId && typeof userOrId === 'object') {
            return present(userOrId.id) ? userOrId : null;
        }
        return loadUserById ? loadUserById(userOrId) : null;
    }

    async function list(user, { scope = 'mine', search = '', includeArchived = false } = {}) {
        const provider = requireProvider();
        if (!SCOPES.includes(scope)) throw new ProjectsError(400, `scope must be one of: ${SCOPES.join(', ')}`);
        if (scope === 'all' && !isAdmin(user)) {
            throw new ProjectsError(403, 'Only administrators and developers can list all projects');
        }
        const rows = await provider.list(user, { scope, search: String(search || '').slice(0, 200), includeArchived: includeArchived === true });
        if (!Array.isArray(rows)) throw new Error(`projects provider '${owner && owner.moduleId}': list() did not return an array`);
        return rows.map(toProject).filter(Boolean).filter((p) => includeArchived === true || !p.archived);
    }

    async function get(user, id) {
        const provider = requireProvider();
        let project;
        try {
            project = await provider.get(user, id);
        } catch (err) {
            if (err && (err.status === 404 || err.status === 403)) return null;
            throw err;
        }
        const out = toProject(project);
        // A provider answering with a different project than asked for must not grant access to the asked one.
        return out && String(out.id) === String(id) ? out : null;
    }

    // What the provider says about this user, or {} (no status(), or it failed).
    async function providerStatus(user) {
        if (!owner || !owner.provider.status || isAsking('status', user)) return {};
        try {
            return (await whileAsking('status', user, () => owner.provider.status(user))) || {};
        } catch (err) {
            logger.error(`projects: status failed: ${err.message}`);
            return {};
        }
    }

    // true / false, or null when it cannot be told (the provider failed). The provider's has_project when it gives one,
    // else worked out from its lists.
    async function hasWritableProject(user, said) {
        if (!owner) return null;
        const fromProvider = said || await providerStatus(user);
        if (typeof fromProvider.has_project === 'boolean') return fromProvider.has_project;
        if (isAsking('lists', user)) return null;
        try {
            return await whileAsking('lists', user, async () => {
                const scopes = isAdmin(user) ? ['mine', 'shared', 'all'] : ['mine', 'shared'];
                for (const scope of scopes) {
                    if ((await list(user, { scope })).some(isOwnWork)) return true;
                }
                return false;
            });
        } catch (err) {
            logger.error(`projects: could not tell whether user ${user.id} has a project: ${err.message}`);
            return null;
        }
    }

    // The whole creation rule (see the top of this file). Never throws; anything unknown is "no".
    async function mayCreate(user, has) {
        const provider = owner && owner.provider;
        if (!provider || !provider.create || !user) return false;
        if (isAdmin(user)) return true;
        try {
            // The provider's own list of people who need no project, no request and not the facility setting. Asked from
            // inside createsDirectly itself, core falls through to its ordinary rule instead of calling it again.
            if (provider.createsDirectly && !isAsking('createsDirectly', user)) {
                try {
                    if (yes(await whileAsking('createsDirectly', user, () => provider.createsDirectly(user)))) return true;
                } catch (err) {
                    logger.error(`projects: createsDirectly failed: ${err.message}`);
                }
            }
            if (settings && !(await settings.getMembersMayCreate())) return false;
            if ((has === undefined ? await hasWritableProject(user) : has) !== true) return false;
            // asked from inside canCreate itself: core's own rule is the answer
            if (!provider.canCreate || isAsking('canCreate', user)) return true;
            return yes(await whileAsking('canCreate', user, () => provider.canCreate(user)));
        } catch (err) {
            logger.error(`projects: canCreate failed: ${err.message}`);
            return false;
        }
    }

    // What the shared ProjectPicker asks (GET /api/projects/provider).
    async function providerInfo(user) {
        if (!owner) return { available: false, module_id: null, can_create: false };
        return { available: true, module_id: owner.moduleId, can_create: await mayCreate(user) };
    }

    // What ProjectTabs and the locked banner ask (GET /api/projects/status, coreApi.projects.status).
    async function status(user) {
        if (!owner) {
            return {
                available: false, module_id: null, can_create: false, has_writable_project: null, can_request: false,
                is_approver: false, pending_request: null, request_link: null, can_open_owner: false
            };
        }
        const { moduleId, provider } = owner;
        const said = await providerStatus(user);
        const has = await hasWritableProject(user, said);
        let canOpen = false;
        try {
            canOpen = canAccessModule ? yes(await canAccessModule(user, moduleId)) : false;
        } catch (err) {
            logger.error(`projects: module access check failed: ${err.message}`);
        }
        const pending = said.pending_request ? toRequest(said.pending_request) : null;
        return {
            available: true,
            module_id: moduleId,
            can_create: await mayCreate(user, has),
            has_writable_project: has,
            can_request: !!provider.requests && said.can_request !== false,
            is_approver: said.is_approver === true,
            pending_request: pending,
            request_link: appLink(said.request_link) || `/dashboard?tab=${moduleId}`,
            can_open_owner: canOpen
        };
    }

    async function create(user, { title, description } = {}) {
        const provider = requireProvider();
        if (!(await mayCreate(user))) throw new ProjectsError(403, 'You cannot create projects. Request one instead.');
        const cleanTitle = String(title || '').trim();
        if (!cleanTitle) throw new ProjectsError(400, 'Enter a title');
        const made = toProject(await provider.create(user, { title: cleanTitle, description: String(description || '').trim() }));
        if (!made) throw new Error(`projects provider '${owner && owner.moduleId}': create() did not return the new project`);
        return made;
    }

    // ── project requests (the provider owns them and the approval list) ────────────────────────────
    const NO_REQUESTS = 'Project requests are not available';
    const optionalId = (v, what) => {
        if (!present(v)) return null;
        const n = Number(v);
        if (!Number.isSafeInteger(n) || n <= 0) throw new ProjectsError(400, `${what} must be a positive number`);
        return n;
    };

    async function createRequest(user, { title, description, group_id: groupId, pi_user_id: piUserId } = {}) {
        const provider = requirePart('requests', NO_REQUESTS);
        const cleanTitle = String(title || '').trim();
        if (!cleanTitle) throw new ProjectsError(400, 'Enter a title');
        const made = toRequest(await provider.requests.create(user, {
            title: cleanTitle,
            description: String(description || '').trim(),
            group_id: optionalId(groupId, 'group_id'),
            pi_user_id: optionalId(piUserId, 'pi_user_id')
        }));
        if (!made) throw new Error(`projects provider '${owner && owner.moduleId}': requests.create() did not return the request`);
        return made;
    }

    async function myRequests(user) {
        const provider = requirePart('requests', NO_REQUESTS);
        const rows = await provider.requests.mine(user);
        return (Array.isArray(rows) ? rows : []).map(toRequest).filter(Boolean);
    }

    async function cancelRequest(user, id) {
        const provider = requirePart('requests', NO_REQUESTS);
        await provider.requests.cancel(user, id);
        return { cancelled: true };
    }

    async function items(user, projectId, { moduleId } = {}) {
        const provider = requirePart('items', 'Project items are not available');
        // Core asks "may this user read it" first, so a lax items() cannot show a project get() refuses.
        if (!(await get(user, projectId))) return null;
        const rows = await provider.items(user, projectId, { moduleId: moduleId || undefined });
        return Array.isArray(rows) ? rows.map(toItem).filter(Boolean) : null;
    }

    // ── registration approval: give the new person a project in the same step ───────────────────────
    async function assignmentOptions(approver, targetUserId) {
        if (!isAdmin(approver)) throw new ProjectsError(403, 'Only administrators and developers can give projects at approval');
        if (!owner || !owner.provider.assignment) return { available: false, projects: [] };
        const result = await owner.provider.assignment.options(approver, targetUserId);
        const projects = ((result && result.projects) || []).filter((p) => p && present(p.id)).map((p) => ({
            ...pick(p, OPTION_FIELDS),
            target_access: TARGET_ACCESS.includes(p.target_access) ? p.target_access : 'none'
        }));
        return { available: true, projects };
    }

    // The request body, checked before the provider sees it: { create: { title, description } | null, grants: [...] }
    function cleanAssignment({ create: wanted, grants } = {}) {
        let createPart = null;
        if (wanted) {
            const title = String(wanted.title || '').trim();
            if (!title) throw new ProjectsError(400, 'Enter a title for the new project');
            createPart = { title, description: String(wanted.description || '').trim() };
        }
        const list_ = grants === undefined || grants === null ? [] : grants;
        if (!Array.isArray(list_) || list_.length > 200) throw new ProjectsError(400, 'grants must be a list');
        const seen = new Set();
        const clean = list_.map((g) => {
            if (!g || !present(g.project_id) || !GRANT_LEVELS.includes(g.access)) {
                throw new ProjectsError(400, 'Each grant needs a project_id and access "read" or "write"');
            }
            if (seen.has(String(g.project_id))) throw new ProjectsError(400, 'A project is listed twice');
            seen.add(String(g.project_id));
            return { project_id: g.project_id, access: g.access };
        });
        if (!createPart && !clean.length) throw new ProjectsError(400, 'Choose a new project or at least one existing project');
        return { create: createPart, grants: clean };
    }

    async function applyAssignment(approver, targetUserId, body) {
        if (!isAdmin(approver)) throw new ProjectsError(403, 'Only administrators and developers can give projects at approval');
        if (!owner || !owner.provider.assignment) throw new ProjectsError(404, 'Giving a project at approval is not available');
        const result = await owner.provider.assignment.apply(approver, targetUserId, cleanAssignment(body));
        return {
            created: result && result.created ? toProject(result.created) : null,
            granted: Number((result && result.granted) || 0)
        };
    }

    // coreApi.projects.createFor: an administrator or developer creates a project that somebody else owns. Unlike the
    // questions below it throws: the module shows the message to the user, and err.status says which kind it is. The
    // provider decides about the owner and the title; its 4xx keeps its message, anything else is only logged.
    async function createFor(actingUserOrId, ownerUserId, { title, description } = {}, { via } = {}) {
        try {
            const actor = await resolveUser(actingUserOrId);
            if (!actor) throw new ProjectsError(404, 'The person creating the project is not a known person');
            // Asked here too: a developer viewing as a role keeps their own id, and only req.user.roles says so.
            if (!isAdmin(actor)) {
                throw new ProjectsError(403, 'Only administrators and developers can create a project for somebody else');
            }
            if (!owner || !owner.provider.createFor) {
                throw new ProjectsError(501, 'No installed module can create a project for somebody else');
            }
            const made = toProject(await owner.provider.createFor(actor, ownerUserId,
                { title: String(title || '').trim(), description: String(description || '').trim() },
                { via: String(via || '').slice(0, 100) }));
            if (!made) throw new ProjectsError(500, 'The project module did not return the new project');
            return made;
        } catch (err) {
            if (err instanceof ProjectsError || (err && err.status >= 400 && err.status < 500)) throw err;
            logger.error(`projects: createFor failed: ${err && err.message}`);
            throw new ProjectsError(500, 'The project could not be created');
        }
    }

    // The membership/role question modules ask. Never throws; anything unexpected means "no access" with ok:false.
    async function access(userOrId, projectId) {
        const none = (ok, error = null) => ({
            ok, project_id: projectId, access: 'none', can_read: false, can_write: false, can_manage: false, project: null, error
        });
        if (!owner) return none(false, 'Projects are not available: no installed module provides them');
        if (!present(projectId)) return none(false, 'No project id');
        try {
            const user = await resolveUser(userOrId);
            if (!user) return none(false, 'Unknown user');
            const project = await get(user, projectId);
            if (!project) return none(true);
            return {
                ok: true, project_id: project.id, access: project.access || (project.can_write ? 'write' : 'read'),
                can_read: true, can_write: project.can_write, can_manage: project.can_manage, project, error: null
            };
        } catch (err) {
            logger.error(`projects: access check failed: ${err.message}`);
            return none(false, 'Could not check project access');
        }
    }

    // coreApi.getProjectWorkspace: work inside a project is kept in the storage of the project's OWNER, so it is the
    // owner who needs storage, never the person working. The folder is given only to somebody who may write in the
    // project (forReading: who may read it). Never throws.
    async function workspace(userOrId, projectId, { forReading = false } = {}) {
        const out = { active: false, path: null, reason: null, owner_id: null, owner_label: null, can_write: false };
        const refuse = (reason) => ({ ...out, reason });
        try {
            // an id stands for work with no live request: only somebody who can still sign in
            const user = userOrId && typeof userOrId === 'object' ? userOrId
                : (loadActiveUserById ? await loadActiveUserById(userOrId) : null);
            if (!user) return refuse('no_access');
            const answer = await access(user, projectId);
            if (!answer.ok) return refuse('unavailable');
            if (!answer.can_read) return refuse('no_access');
            out.owner_id = answer.project.owner_id || null;
            out.owner_label = answer.project.owner_label || null;
            out.can_write = answer.can_write;
            if (!answer.can_write && forReading !== true) return refuse('no_access');
            if (!out.owner_id) return refuse('no_owner');
            const storage = await getWorkspacePath({ id: out.owner_id });
            return { ...out, active: storage.active, path: storage.path, reason: storage.reason };
        } catch (err) {
            logger.error(`projects: workspace failed: ${err.message}`);
            return refuse('unavailable');
        }
    }

    // Run a question about a user (object or id) that must never throw.
    const forUser = async (userOrId, fallback, what, fn) => {
        try {
            const user = await resolveUser(userOrId);
            return user ? await fn(user) : fallback;
        } catch (err) {
            logger.error(`projects: ${what} failed: ${err.message}`);
            return fallback;
        }
    };

    // What every module gets as coreApi.projects.
    const publicApi = {
        available: () => !!owner,
        access,
        // Never throw either: null / [] / false when there is no such user, no provider, or the provider fails.
        get: async (userOrId, id) => (await access(userOrId, id)).project,
        list: (userOrId, options) => forUser(userOrId, [], 'list', (user) => list(user, options)),
        status: (userOrId) => forUser(userOrId, null, 'status', status),
        // For a server-side gate on a project task: true only when it is known that they have one.
        hasWritableProject: (userOrId) => forUser(userOrId, false, 'hasWritableProject', async (user) => (await hasWritableProject(user)) === true),
        mayCreate: (userOrId) => forUser(userOrId, false, 'mayCreate', (user) => mayCreate(user)),
        // Does throw (see createFor above).
        createFor
    };

    // The same for one module: a project it creates for somebody is recorded as made through it, unless it says otherwise.
    const publicApiFor = (moduleId) => ({
        ...publicApi,
        createFor: (acting, ownerUserId, details, { via } = {}) => createFor(acting, ownerUserId, details, { via: via || moduleId })
    });

    return {
        register, unregisterModule, providerInfo, status, list, get, create, access, mayCreate, hasWritableProject,
        createRequest, myRequests, cancelRequest, items, assignmentOptions, applyAssignment, publicApi, publicApiFor, workspace
    };
}

module.exports = { createProjectsService, toProject, isOwnWork, ProjectsError };
