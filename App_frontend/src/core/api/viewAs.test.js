// While a developer previews a user/role, requests must go out with the minted view-as token (so the server
// answers as that user), the mint itself and the developer's own controls must use the real token, and
// stopping must return to the real one.
import api, { startViewAs, stopViewAs, getViewAsSpec, getEffectiveToken, buildFileUrl, errorMessage } from './client';
import { ACCESS_TOKEN_KEY } from '../config/storageKeys';

describe('view-as token handling', () => {
    let seen;
    beforeEach(() => {
        seen = [];
        localStorage.setItem(ACCESS_TOKEN_KEY, 'REAL');
        api.defaults.adapter = async (config) => {
            seen.push({ url: config.url, method: config.method, auth: config.headers.Authorization });
            const data = config.url === '/auth/view-as' ? { success: true, accessToken: 'VIEW' } : {};
            return { data, status: 200, statusText: 'OK', headers: {}, config };
        };
    });
    afterEach(() => { stopViewAs(); localStorage.clear(); });

    test('before viewing, everything uses the real token', async () => {
        await api.get('/modules');
        expect(seen[0].auth).toBe('Bearer REAL');
        expect(getViewAsSpec()).toBeNull();
    });

    test('mint with the real token, then every request carries the view-as token', async () => {
        await startViewAs({ userId: 7 });
        expect(seen[0]).toEqual({ url: '/auth/view-as', method: 'post', auth: 'Bearer REAL' });
        expect(getViewAsSpec()).toEqual({ userId: 7 });
        await api.get('/modules');
        await api.get('/auth/me');
        expect(seen[1].auth).toBe('Bearer VIEW');
        expect(seen[2].auth).toBe('Bearer VIEW');
        expect(getEffectiveToken()).toBe('VIEW');
        expect(buildFileUrl('a.png')).toContain('token=VIEW');
    });

    test('a call marked __realToken (the developer\'s own controls) still uses the real token', async () => {
        await startViewAs({ role: 'facility_user' });
        await api.get('/users', { __realToken: true });
        expect(seen[1].auth).toBe('Bearer REAL');
    });

    test('stopping returns to the real token', async () => {
        await startViewAs({ role: 'facility_user' });
        stopViewAs();
        await api.get('/modules');
        expect(seen[1].auth).toBe('Bearer REAL');
        expect(getViewAsSpec()).toBeNull();
        expect(buildFileUrl('a.png')).toContain('token=REAL');
    });
});

describe('a preview is read-only, and says so clearly', () => {
    let seen;
    beforeEach(() => {
        seen = [];
        localStorage.setItem(ACCESS_TOKEN_KEY, 'REAL');
        api.defaults.adapter = async (config) => {
            seen.push({ url: config.url, method: config.method, auth: config.headers.Authorization });
            const data = config.url === '/auth/view-as' ? { success: true, accessToken: 'VIEW' } : {};
            return { data, status: 200, statusText: 'OK', headers: {}, config };
        };
    });
    afterEach(() => { stopViewAs(); localStorage.clear(); });

    test('a write while viewing is refused locally with a readable message - no request, no "undefined"', async () => {
        await startViewAs({ userId: 7 }, 'Jane Doe (jane@x)');
        seen.length = 0;
        let caught;
        try { await api.post('/tickets', { a: 1 }); } catch (e) { caught = e; }
        expect(seen).toHaveLength(0);
        expect(caught.isViewAsReadOnly).toBe(true);
        const text = errorMessage(caught);
        expect(text).toContain('Read-only while viewing as Jane Doe (jane@x)');
        expect(text).toContain('Reset view');
        expect(text).not.toMatch(/undefined/);
        // reads still go out, as the viewed user
        await api.get('/tickets');
        expect(seen[0].auth).toBe('Bearer VIEW');
    });

    test('developer/admin tooling keeps running as the developer during a preview (Modules install/update/sync, database tools)', async () => {
        await startViewAs({ role: 'administrator' }, 'role administrator');
        seen.length = 0;
        await api.post('/modules-management/alphapulldown/update');
        await api.get('/modules-management/available');
        await api.post('/database-management/apply-schema');
        await api.get('/modules-management/job', { cache: false });
        expect(seen.map((r) => r.auth)).toEqual(['Bearer REAL', 'Bearer REAL', 'Bearer REAL', 'Bearer REAL']);
    });

    test('a server answer with only { error } still gives every reader a message', async () => {
        api.defaults.adapter = async (config) => {
            const err = new Error('Request failed with status code 403');
            err.config = config;
            err.response = { status: 403, data: { error: 'Read-only while viewing as another user or role' }, config };
            throw err;
        };
        let caught;
        try { await api.post('/x'); } catch (e) { caught = e; }
        expect(caught.response.data.message).toBe('Read-only while viewing as another user or role');
        expect(errorMessage(caught)).toBe('Read-only while viewing as another user or role');
    });
});

describe('errorMessage', () => {
    const withData = (data, message = 'Request failed with status code 500') => ({ message, response: { data } });
    test('never prints "undefined"', () => {
        expect(errorMessage(withData({ error: 'only error' }))).toBe('only error');
        expect(errorMessage(withData({ message: 'only message' }))).toBe('only message');
        expect(errorMessage(withData({}))).toBe('Request failed with status code 500');
        expect(errorMessage({ message: 'Network Error' })).toBe('Network Error');
        expect(errorMessage(null)).toBe('Request failed');
        expect(errorMessage(withData('<html>bad gateway</html>'))).toBe('<html>bad gateway</html>');
    });
    test('shows both when they differ (e.g. git failure) and once when they do not', () => {
        expect(errorMessage(withData({ message: 'git pull failed', error: 'fatal: not a repo' }))).toBe('git pull failed: fatal: not a repo');
        expect(errorMessage(withData({ message: 'same', error: 'same' }))).toBe('same');
    });
});
