/* eslint-disable testing-library/no-node-access */
// The app itself shows the facility branding saved in the slots: header logo + browser favicon (Layout) and the
// login page logo (LoginPage), each read from GET /app-branding / GET /login-logo.
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import { ACCESS_TOKEN_KEY } from './config/storageKeys';
import Layout from './components/Layout';
import LoginPage from './LoginPage';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn() },
    buildFileUrl: (p) => jest.requireActual('./api/client').buildFileUrl(p),
    buildPublicAssetUrl: (p) => (p ? `/api/public-files/${String(p).split('/').pop()}` : '')
}));
jest.mock('./config/appConfig', () => ({ getConfig: async () => ({ appName: 'App', bannerTitle: 'App' }), getConfigSync: () => ({}) }));
jest.mock('./config/modules', () => ({ getModules: async () => [], onModulesChanged: () => () => {}, onModulesReset: () => () => {} }));
jest.mock('./context/AuthContext', () => ({
    useAuth: () => ({ realUserData: null, viewAs: null, viewAsReady: true, startViewAs: () => {}, stopViewAs: () => {}, login: jest.fn() })
}));
jest.mock('./components/Sidebar.js', () => () => null);
jest.mock('./components/AnnouncementBanner', () => () => null);

const BRANDING = {
    facultyLogoPath: 'uploads/logo-1.png', faviconPath: 'uploads/fav-2.png', loginLogoPath: 'uploads/login-3.png',
    faculty_logo_file_id: 1, favicon_file_id: 2, login_logo_file_id: 3
};
const serve = (branding) => api.get.mockImplementation(async (url) => {
    if (url === '/app-branding') return { data: branding };
    if (url === '/login-logo') {
        return { data: branding.loginLogoPath ? { loginLogoUrl: branding.loginLogoPath.split('/').pop(), loginLogoPath: branding.loginLogoPath } : { loginLogoUrl: null } };
    }
    if (url === '/page-access') return { data: { success: true, pages: [] } };
    return { data: [] };
});
const user = { user: { id: 1, first_name: 'A', last_name: 'B' }, roles: [{ role: 'administrator' }] };
const iconHrefs = () => Array.from(document.querySelectorAll('link[rel*="icon"]')).map((l) => l.getAttribute('href'));

beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); document.head.querySelectorAll('link[rel*="icon"]').forEach((l) => l.remove()); });

test('header shows the app-logo slot and the browser tab shows the favicon slot', async () => {
    serve(BRANDING);
    render(<MemoryRouter><Layout userData={user} onLogout={() => {}} /></MemoryRouter>);
    const logo = await screen.findByAltText('Faculty Logo');
    expect(logo).toHaveAttribute('src', '/api/public-files/logo-1.png');
    await waitFor(() => expect(iconHrefs()).toContain('/api/public-files/fav-2.png'));
});

test('header with only the app-logo slot set (no favicon) still shows the logo and leaves the default favicon', async () => {
    serve({ ...BRANDING, faviconPath: null, favicon_file_id: null });
    render(<MemoryRouter><Layout userData={user} onLogout={() => {}} /></MemoryRouter>);
    expect(await screen.findByAltText('Faculty Logo')).toHaveAttribute('src', '/api/public-files/logo-1.png');
    expect(iconHrefs().some((h) => h.includes('fav-2'))).toBe(false);
});

test('login page shows the login-logo slot (and not the app logo)', async () => {
    serve(BRANDING);
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    await waitFor(() => expect(document.querySelector('img[src="/api/public-files/login-3.png"]')).toBeInTheDocument());
    expect(document.querySelector('img[src*="logo-1"]')).toBeNull();
});

test('a slot that was changed since the last visit shows the new image, not the cached old one', async () => {
    localStorage.setItem('facultyLogo', '/api/public-files/old.png');
    serve(BRANDING);
    render(<MemoryRouter><Layout userData={user} onLogout={() => {}} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByAltText('Faculty Logo')).toHaveAttribute('src', '/api/public-files/logo-1.png'));
});

test('a header logo whose cached URL failed to load shows the fetched URL (the failed <img> is not left hidden)', async () => {
    localStorage.setItem('facultyLogo', '/api/public-files/stale.png');
    let release;
    const gate = new Promise((r) => { release = r; });
    serve(BRANDING);
    const base = api.get.getMockImplementation();
    api.get.mockImplementation(async (url) => { if (url === '/app-branding') await gate; return base(url); });
    render(<MemoryRouter><Layout userData={user} onLogout={() => {}} /></MemoryRouter>);
    const stale = await screen.findByAltText('Faculty Logo');
    expect(stale).toHaveAttribute('src', '/api/public-files/stale.png');
    fireEvent.error(stale);                       // the cached one is a 404 -> placeholder
    await waitFor(() => expect(screen.queryByAltText('Faculty Logo')).toBeNull());
    release();                                    // the real logo arrives
    const fresh = await screen.findByAltText('Faculty Logo');
    expect(fresh).toHaveAttribute('src', '/api/public-files/logo-1.png');
    expect(fresh).toBeVisible();
});

test('sidebar profile picture: a cached URL that fails (old cached URL with a token) is replaced by the fetched one and shown', async () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'CURRENT');
    localStorage.setItem('userImage', '/api/files/pic.jpg?token=OLD');
    let release;
    const gate = new Promise((r) => { release = r; });
    api.get.mockImplementation(async (url) => {
        if (url === '/user-preferences') { await gate; return { data: { user_image_path: '/abs/uploads/pic.jpg' } }; }
        return { data: [] };
    });
    const SidebarReal = jest.requireActual('./components/Sidebar.js').default;
    render(<MemoryRouter><SidebarReal userData={user} isDeveloper={false} activeModules={[]} availableRoles={[]} allUsers={[]} /></MemoryRouter>);
    const first = await screen.findByAltText('User Profile');
    expect(first.getAttribute('src').match(/token=/g)).toHaveLength(1);   // never two tokens
    fireEvent.error(first);
    await waitFor(() => expect(screen.queryByAltText('User Profile')).toBeNull());
    localStorage.setItem(ACCESS_TOKEN_KEY, 'RENEWED');   // the session token was renewed meanwhile
    release();
    const fresh = await screen.findByAltText('User Profile');
    expect(fresh).toBeVisible();
    expect(fresh.getAttribute('src')).toMatch(/\/files\/pic\.jpg\?token=/);
});
