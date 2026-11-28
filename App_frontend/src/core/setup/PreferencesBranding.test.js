/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// Appearance tab: app logo, favicon, login logo and profile image are independent slots. Choosing or removing one
// sends ONLY that slot and never changes another; after a reload each slot shows what is saved.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PreferencesTab from './PreferencesTab';
import { setPageState, __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    buildFileUrl: (p) => `/files/${p}`,
    buildPublicAssetUrl: (p) => `/public/${p}`,
    errorMessage: (e) => String(e)
}));
jest.mock('../config/appConfig', () => ({ getConfigSync: () => ({ apiBasePath: '/api' }), getConfig: async () => ({}) }));
jest.mock('../config/modules', () => ({ getModules: async () => [], onModulesChanged: () => () => {}, onModulesReset: () => () => {}, getModulesSync: () => [], getModulesStatus: () => ({ unreachable: false }), onModulesStatusChanged: () => () => {} }));

const FILES = [1, 2, 3, 4, 5].map((id) => ({ id, original_name: `img${id}.png`, file_name: `f${id}.png`, file_path: `p/f${id}.png`, file_type: 'image/png', file_category: 'image' }));
const admin = { user: { id: 1 }, roles: [{ role: 'administrator' }] };

function setup(branding) {
    api.get.mockImplementation(async (url) => {
        if (url === '/user-preferences') return { data: { user_image_file_id: 4, user_image_path: 'p/f4.png', theme: 'light', language: 'en' } };
        if (url === '/app-branding') return { data: branding };
        if (url === '/files') return { data: FILES };
        if (url === '/users') return { data: { users: [] } };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: { success: true, copyErrors: [] } });
    setPageState('core.preferences.tab', 'appearance');
    return render(<PreferencesTab userData={admin} accessiblePages={{}} />);
}
const BRANDING = { facultyLogoPath: 'p/f1.png', faviconPath: 'p/f2.png', loginLogoPath: 'p/f3.png', faculty_logo_file_id: 1, favicon_file_id: 2, login_logo_file_id: 3 };
// the select whose current value is this file id (each slot's select is the only one holding its id)
const selectWith = (container, value) => Array.from(container.querySelectorAll('select')).filter((s) => s.value === String(value));

beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests(); });

test('after loading, each slot shows the file that is saved for it', async () => {
    const { container } = setup(BRANDING);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/app-branding'));
    await waitFor(() => expect(selectWith(container, 1)).toHaveLength(1));
    expect(selectWith(container, 2)).toHaveLength(1);
    expect(selectWith(container, 3)).toHaveLength(1);
    expect(selectWith(container, 4)).toHaveLength(1);   // profile image
    // four different selects, one per slot
    const all = new Set([1, 2, 3, 4].map((v) => selectWith(container, v)[0]));
    expect(all.size).toBe(4);
});

test('choosing the favicon sends only the favicon; the other slots are not part of the request', async () => {
    const { container } = setup(BRANDING);
    await waitFor(() => expect(selectWith(container, 2)).toHaveLength(1));
    fireEvent.change(selectWith(container, 2)[0], { target: { value: '5' } });
    await waitFor(() => expect(api.put).toHaveBeenCalled());
    expect(api.put).toHaveBeenCalledWith('/app-branding', { favicon_file_id: 5 });
    // the other two slots still show what they had
    expect(selectWith(container, 1)).toHaveLength(1);
    expect(selectWith(container, 3)).toHaveLength(1);
});

test('choosing the login logo sends only the login logo', async () => {
    const { container } = setup(BRANDING);
    await waitFor(() => expect(selectWith(container, 3)).toHaveLength(1));
    fireEvent.change(selectWith(container, 3)[0], { target: { value: '5' } });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/app-branding', { login_logo_file_id: 5 }));
    expect(api.put.mock.calls.every(([url, body]) => url !== '/app-branding' || Object.keys(body).length === 1)).toBe(true);
});

test('removing one slot clears only that slot', async () => {
    const { container } = setup(BRANDING);
    await waitFor(() => expect(selectWith(container, 2)).toHaveLength(1));
    const removeButtons = screen.getAllByText(/Remove/);
    // the remove button of the favicon section sits in the same block as its select
    const block = selectWith(container, 2)[0].closest('div').parentElement;
    fireEvent.click(within(block).getByText(/Remove/));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/app-branding', { favicon_file_id: null }));
    expect(removeButtons.length).toBeGreaterThan(0);
});
