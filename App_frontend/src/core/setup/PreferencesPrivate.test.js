// A private module's line on the Access tab is fixed: it says who may use it, and there is nothing to edit.
import React from 'react';
import { render, screen } from '@testing-library/react';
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
const pages = [{ key: 'notes', label: 'Notes' }];

beforeEach(() => {
    jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/page-access') return { data: { success: true, pages: [], lockedRoles: ['developer', 'administrator'] } };
        if (url === '/modules-management/installed') return { data: { success: true, modules: [{ id: 'desk', label: 'Desk', private: true, restrictedByModule: true, declaredPages: pages }] } };
        if (url === '/modules-management/access-summary') return { data: { success: true, summary: {}, lockedRoles: ['developer', 'administrator'] } };
        if (url === '/modules-management/desk/pages') return { data: { success: true, pages, summary: {}, lockedRoles: ['developer', 'administrator'] } };
        if (url === '/users') return { data: { users: [] } };
        if (url === '/files') return { data: [] };
        return { data: {} };
    });
    setPageState('core.preferences.tab', 'pageAccess');
    setPageState('core.preferences.accessModuleTab', 'desk');
});

test('says it is private, for the module and each page, with no edit button and no role shown as having it', async () => {
    render(<PreferencesTab userData={admin} accessiblePages={{}} />);
    await screen.findByText('Notes');
    expect(screen.getAllByText(/Private: only the accounts the module names/)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Edit access' })).not.toBeInTheDocument();
    expect(screen.queryByText(/🔒 administrator/)).not.toBeInTheDocument();
    expect(screen.queryByText(/never a developer or administrator/)).not.toBeInTheDocument();
});
