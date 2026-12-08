// The Access tab: the two fixed roles are on every line, a page closed to everyone else says so, and a remembered
// tab for a module that is not installed any more falls back to Core.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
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

const admin = { user: { id: 1 }, roles: [{ role: 'administrator' }] };
const page = (id, name, extra) => ({ id, page_key: name.toLowerCase(), page_name: name, parent_key: null, page_order: id, allowed_roles: null, is_enabled: 1, ...extra });
const PAGES = [page(1, 'Open'), page(2, 'Switched', { allowed_roles: 'facility_staff', is_enabled: 0 }), page(3, 'Theirs', { allowed_roles: 'developer,administrator' })];

beforeEach(() => {
    jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/page-access') return { data: { success: true, pages: PAGES, lockedRoles: ['developer', 'administrator'] } };
        if (url === '/modules-management/installed') return { data: { success: true, modules: [{ id: 'desk', label: 'Desk', declaredPages: [] }] } };
        if (url === '/modules-management/access-summary') return { data: { success: true, summary: {}, lockedRoles: ['developer', 'administrator'] } };
        if (url === '/modules-management/gone/pages') throw Object.assign(new Error('404'), { response: { status: 404 } });
        if (url === '/users') return { data: { users: [] } };
        if (url === '/files') return { data: [] };
        return { data: {} };
    });
    setPageState('core.preferences.tab', 'pageAccess');
    setPageState('core.preferences.accessModuleTab', 'gone');
});

test('core pages show the fixed roles, and who else may open them; a gone module tab falls back to Core', async () => {
    render(<PreferencesTab userData={admin} accessiblePages={{}} />);
    await screen.findByText('Desk');
    const row = async (name) => (await screen.findByText(name, { selector: 'strong' })).closest('tr'); // eslint-disable-line testing-library/no-node-access
    for (const name of ['Open', 'Switched', 'Theirs']) {
        const line = within(await row(name));
        expect(line.getByText(/🔒 developer/)).toBeInTheDocument();
        expect(line.getByText(/🔒 administrator/)).toBeInTheDocument();
    }
    expect(within(await row('Open')).getByText(/Open to everyone/)).toBeInTheDocument();
    for (const name of ['Switched', 'Theirs']) {
        expect(within(await row(name)).getByText('nobody else')).toBeInTheDocument();
        expect(within(await row(name)).queryByText(/facility_staff/)).not.toBeInTheDocument();
    }
    expect(screen.queryByText('This module is no longer installed.')).not.toBeInTheDocument();
});
