// Core's own projects provider for the browser: GET/POST /api/projects (backend services/projectsService.js), available
// when the module that owns projects registered a SERVER provider. Same list/get/create contract as projectsProvider.js.
import api from './api/client';

function build(canCreate) {
    const provider = {
        list: async ({ scope, search, includeArchived } = {}) => {
            const res = await api.get('/projects', { params: { scope, search, archived: includeArchived ? 1 : 0 } });
            return res.data;
        },
        // null = gone, or not readable by this user. Any other failure is thrown.
        get: async (id) => {
            try {
                const res = await api.get(`/projects/${encodeURIComponent(id)}`);
                return res.data;
            } catch (err) {
                if (err && err.response && err.response.status === 404) return null;
                throw err;
            }
        }
    };
    if (canCreate) provider.create = async ({ title, description }) => (await api.post('/projects', { title, description })).data;
    return provider;
}

/**
 * The provider to use, or null when the server has none. Asked per picker: the answer depends on the user. A backend
 * without the endpoint (404: not restarted after an update) is "none". Any other failure is NOT "none" - it must not send
 * the picker to the owner module's routes - so it gives a provider whose calls fail with that same error.
 */
export async function fetchServerProvider() {
    try {
        const res = await api.get('/projects/provider');
        return res && res.data && res.data.available === true ? build(res.data.can_create === true) : null;
    } catch (err) {
        if (err && err.response && err.response.status === 404) return null;
        const fail = async () => { throw err; };
        return { list: fail, get: fail };
    }
}
