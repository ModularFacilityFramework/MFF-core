// A module listed under another one in the left menu (registerMenuPage underModule) has no Dashboard tab: it is
// reached through that entry only, and old links to its tab open its own page.
import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import Dashboard from './Dashboard';
import { registerDashboardTab, registerMenuPage, nestedModulePaths } from './moduleSlots';
import { __resetPageStateForTests, getPageState, setPageState } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('./context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };
    return { useAuth: () => auth };
});
jest.mock('./setup/PreferencesTab.js', () => () => <div>PREFS</div>);
jest.mock('./setup/UsersGroupsStats', () => () => <div>STATS</div>);

registerDashboardTab('mx', { key: 'mx', label: 'MX', component: () => <div>MX TAB</div> });
registerMenuPage('mx', { key: 'mx', label: 'MX', path: '/mx', component: () => null });
registerDashboardTab('eye', { key: 'eyetab', label: 'CrystalEye', component: () => <div>EYE TAB</div> });
registerMenuPage('eye', { key: 'eye', label: 'CrystalEye', path: '/eye', component: () => null, underModule: 'mx', pageKey: 'view' });

const BOTH = [{ id: 'mx' }, { id: 'eye' }];
const outletFor = (activeModules, modulesLoaded = true) => ({ userData: { user: { id: 7 }, roles: [] }, activeModules, modulesLoaded, accessiblePages: {} });

let where;
function Where() { const l = useLocation(); where = `${l.pathname}${l.search}${l.hash}`; return null; }
const tree = (url, outlet) => (
    <MemoryRouter initialEntries={[url]}>
        <Where />
        <Routes>
            <Route element={<Outlet context={outlet} />}>
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/eye" element={<div>EYE PAGE</div>} />
            </Route>
        </Routes>
    </MemoryRouter>
);

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: {} } } : { data: [] }));
    api.put.mockResolvedValue({ data: {} });
});

const open = async (url, outlet) => { let view; await act(async () => { view = render(tree(url, outlet)); }); return view; };

describe('tab bar', () => {
    test('has no tab for a module listed under one the user sees; the other module keeps its tab', async () => {
        await open('/dashboard', outletFor(BOTH));
        expect(screen.getByText('MX')).toBeInTheDocument();
        expect(screen.queryByText('CrystalEye')).not.toBeInTheDocument();
    });
    test('keeps the tab when the user does not see the other module', async () => {
        await open('/dashboard', outletFor([{ id: 'eye' }]));
        expect(screen.getByText('CrystalEye')).toBeInTheDocument();
    });
    test('keeps the tab when the user may not use the menu page that would sit under it', async () => {
        const mods = [{ id: 'mx' }, { id: 'eye', pages: [] }];
        expect(nestedModulePaths(mods).size).toBe(0);
        await open('/dashboard', outletFor(mods));
        expect(screen.getByText('CrystalEye')).toBeInTheDocument();
    });
    test('a remembered tab that moved shows another tab, stays on the Dashboard and is not overwritten', async () => {
        setPageState('core.dashboard.tab', 'eyetab');
        await open('/dashboard', outletFor(BOTH));
        expect(screen.queryByText('EYE TAB')).not.toBeInTheDocument();
        expect(screen.getByText('MX TAB')).toBeInTheDocument();
        expect(where).toBe('/dashboard');
        expect(getPageState('core.dashboard.tab')).toBe('eyetab');
    });
});

describe('a ?tab= link', () => {
    test('to a tab that moved opens the module\'s page, keeping other parameters', async () => {
        await open('/dashboard?tab=eyetab&plate=3#well', outletFor(BOTH));
        expect(screen.getByText('EYE PAGE')).toBeInTheDocument();
        expect(where).toBe('/eye?plate=3#well');
        expect(getPageState('core.dashboard.tab')).not.toBe('eyetab');
    });
    test('waits for the module list before deciding', async () => {
        const view = await open('/dashboard?tab=eyetab', outletFor([], false));
        expect(where).toBe('/dashboard?tab=eyetab');
        await act(async () => { view.rerender(tree('/dashboard?tab=eyetab', outletFor(BOTH))); });
        expect(where).toBe('/eye');
    });
    test('to a tab that is still there selects it', async () => {
        await open('/dashboard?tab=eyetab', outletFor([{ id: 'eye' }]));
        expect(screen.getByText('EYE TAB')).toBeInTheDocument();
        expect(where).toBe('/dashboard');
        expect(getPageState('core.dashboard.tab')).toBe('eyetab');
    });
    test('to one of core\'s own tabs does not wait', async () => {
        await open('/dashboard?tab=support', outletFor([], false));
        expect(where).toBe('/dashboard');
        expect(getPageState('core.dashboard.tab')).toBe('support');
    });
});
