// The one place "projects" come from on the server. The module that owns projects registers a provider
// (coreApi.registerProjectsProvider, bound to that module's id by moduleLoader.js). Core then:
//   - serves it to every signed-in user's browser (routes/projectsRoutes.js -> GET/POST /api/projects), so core's
//     shared ProjectPicker works for a project member who has no grant on the owner module itself;
//   - answers other modules' membership checks (coreApi.projects.access/get/list), with no HTTP call and no
//     manifest "requires".
// WHO MAY SEE OR CHANGE A PROJECT IS THE PROVIDER'S DECISION (its own membership rules), always for the user core
// passes in. Core never adds access: it only drops what is not marked readable and fails closed on any error.
//
//   provider = {
//     list(user, { scope, search, includeArchived }) -> Project[]   scope 'mine'|'shared'|'all'; only readable ones
//     get(user, id)                                  -> Project | null   (null: absent OR not readable by this user)
//     create(user, { title, description })           -> Project     (optional)
//     canCreate(user)                                -> boolean     (optional, default true when create exists)
//   }
//   user = { id, username, email, group_id, roles: [names] }  (core's req.user)

const SCOPES = ['mine', 'shared', 'all'];
const ALL_SCOPE_ROLES = ['administrator', 'developer'];
const FIELDS = ['id', 'number', 'title', 'owner_label', 'access', 'item_count', 'updated_at'];

const yes = (v) => v === true || v === 1;

// The Project shape core passes on, and nothing else (a provider's internal fields - paths, member lists - never
// reach a browser or another module through here). null for anything that is not a readable project.
function toProject(p) {
    if (!p || typeof p !== 'object' || p.id === undefined || p.id === null || p.id === '') return null;
    if (p.access === 'none' || p.can_read === false) return null;
    const out = {};
    for (const f of FIELDS) {
        if (p[f] !== undefined) out[f] = p[f];
    }
    out.can_write = yes(p.can_write);
    out.can_manage = yes(p.can_manage);
    out.archived = yes(p.archived);
    return out;
}

class ProjectsError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'ProjectsError';
        this.status = status;
    }
}

function createProjectsService({ loadUserById, logger = console } = {}) {
    let owner = null; // { moduleId, provider }

    function register(moduleId, provider) {
        const ok = provider && typeof provider.list === 'function' && typeof provider.get === 'function'
            && (provider.create === undefined || typeof provider.create === 'function')
            && (provider.canCreate === undefined || typeof provider.canCreate === 'function');
        if (!ok) throw new Error('registerProjectsProvider: provider needs list(user, options), get(user, id) and optionally create(user, data), canCreate(user)');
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

    // A req.user, or a user id (for work with no live request).
    async function resolveUser(userOrId) {
        if (userOrId && typeof userOrId === 'object') {
            return userOrId.id !== undefined && userOrId.id !== null ? userOrId : null;
        }
        return loadUserById ? loadUserById(userOrId) : null;
    }

    async function canCreate(user) {
        const provider = owner && owner.provider;
        if (!provider || !provider.create) return false;
        if (!provider.canCreate) return true;
        return yes(await provider.canCreate(user));
    }

    async function status(user) {
        if (!owner) return { available: false, module_id: null, can_create: false };
        let create = false;
        try {
            create = await canCreate(user);
        } catch (err) {
            logger.error(`projects: canCreate failed: ${err.message}`);
        }
        return { available: true, module_id: owner.moduleId, can_create: create };
    }

    async function list(user, { scope = 'mine', search = '', includeArchived = false } = {}) {
        const provider = requireProvider();
        if (!SCOPES.includes(scope)) throw new ProjectsError(400, `scope must be one of: ${SCOPES.join(', ')}`);
        if (scope === 'all' && !(user.roles || []).some((r) => ALL_SCOPE_ROLES.includes(r))) {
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

    async function create(user, { title, description } = {}) {
        const provider = requireProvider();
        if (!(await canCreate(user))) throw new ProjectsError(403, 'You cannot create projects');
        const cleanTitle = String(title || '').trim();
        if (!cleanTitle) throw new ProjectsError(400, 'Enter a title');
        const made = toProject(await provider.create(user, { title: cleanTitle, description: String(description || '').trim() }));
        if (!made) throw new Error(`projects provider '${owner && owner.moduleId}': create() did not return the new project`);
        return made;
    }

    // The membership/role question modules ask. Never throws; anything unexpected means "no access" with ok:false.
    async function access(userOrId, projectId) {
        const none = (ok, error = null) => ({
            ok, project_id: projectId, access: 'none', can_read: false, can_write: false, can_manage: false, project: null, error
        });
        if (!owner) return none(false, 'Projects are not available: no installed module provides them');
        if (projectId === undefined || projectId === null || projectId === '') return none(false, 'No project id');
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

    // What every module gets as coreApi.projects.
    const publicApi = {
        available: () => !!owner,
        access,
        // Never throw either: null / [] when there is no such user, no provider, or the provider fails.
        get: async (userOrId, id) => (await access(userOrId, id)).project,
        list: async (userOrId, options) => {
            try {
                const user = await resolveUser(userOrId);
                return user ? await list(user, options) : [];
            } catch (err) {
                logger.error(`projects: list failed: ${err.message}`);
                return [];
            }
        }
    };

    return { register, unregisterModule, status, list, get, create, access, publicApi };
}

module.exports = { createProjectsService, toProject, ProjectsError };
