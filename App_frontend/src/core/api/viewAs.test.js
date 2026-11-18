// While a developer previews a user/role, requests must go out with the minted view-as token (so the server
// answers as that user), the mint itself and the developer's own controls must use the real token, and
// stopping must return to the real one.
import api, { startViewAs, stopViewAs, getViewAsSpec, getEffectiveToken, buildFileUrl } from './client';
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
