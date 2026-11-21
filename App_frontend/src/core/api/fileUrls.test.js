import { buildFileUrl, buildPublicAssetUrl } from './client';

beforeEach(() => { localStorage.clear(); });

test('buildFileUrl builds one token from a stored path or file name', () => {
    localStorage.setItem('accessToken', 'TOK');
    const url = buildFileUrl('/srv/app/App_backend/uploads/pic.jpg');
    expect(url).toMatch(/\/files\/pic\.jpg\?token=/);
    expect(url.match(/token=/g)).toHaveLength(1);
});

test('buildFileUrl given an already built URL (cached with its token) never adds a second token', () => {
    localStorage.setItem('accessToken', 'NEW');
    const once = buildFileUrl('pic.jpg');
    const twice = buildFileUrl(once);
    expect(twice).toBe(once);
    expect(twice.match(/token=/g)).toHaveLength(1);
    // an old cached URL with a stale token is rebuilt with the current one
    const stale = buildFileUrl('/mff-api/files/pic.jpg?token=OLD');
    expect(stale.match(/token=/g)).toHaveLength(1);
    expect(stale).toBe(once);
});

test('buildPublicAssetUrl uses only the file name and has no token', () => {
    expect(buildPublicAssetUrl('/abs/uploads/logo.png')).toMatch(/\/public-files\/logo\.png$/);
    expect(buildPublicAssetUrl('logo.png?x=1')).toMatch(/\/public-files\/logo\.png$/);
});
