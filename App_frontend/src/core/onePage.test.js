// A module is ONE page, whether opened from its dashboard tab or from the left menu: the same content, its child
// modules' sub-tabs included, and the left menu never takes the tab row away. The shapes are those of MX (a tab and a
// menu page of the same name, two component functions, hostsParts on the page) and cryoEM (one tab, sidebarEntry).
/* eslint-disable testing-library/no-node-access, testing-library/no-container */
import React from 'react';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import Layout from './components/Layout';
import Dashboard from './Dashboard';
import PartRedirect from './components/PartRedirect';
import { registerDashboardTab, registerMenuPage, getMenuPages } from './moduleSlots';
import { findPart, partLocation } from './moduleParts';
import { __resetPageStateForTests, getPageState } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('./config/appConfig', () => ({ getConfig: async () => ({ appName: 'App', bannerTitle: 'MFF Example' }), getConfigSync: () => ({}) }));
const mockModules = [
    { id: 'mx', label: 'MX' }, { id: 'crystaleye', label: 'CrystalEye', parent: 'mx' }, { id: 'guidamx', label: 'guida-MX', parent: 'mx' },
    { id: 'cryoem', label: 'cryoEM' }, { id: 'cremp', label: 'CREMP', parent: 'cryoem' }, { id: 'desk', label: 'Desk' }
];
jest.mock('./config/modules', () => ({ getModules: async () => mockModules, onModulesChanged: () => () => {}, onModulesReset: () => () => {} }));
const mockUser = { user: { id: 7, first_name: 'Ann', last_name: 'Lee', email: 'a@x' }, roles: [{ role: 'facility_user' }] };
jest.mock('./context/AuthContext', () => ({
    useAuth: () => ({ isAuthenticated: true, accessToken: 't', userData: mockUser, realUserData: null, viewAs: null, viewAsReady: true, startViewAs: () => {}, stopViewAs: () => {} })
}));
jest.mock('./setup/PreferencesTab.js', () => () => <div>PREFS</div>);
jest.mock('./setup/UsersGroupsStats', () => () => <div>STATS</div>);

registerDashboardTab('mx', { key: 'mx', label: 'MX', component: () => <div>MX CONTENT</div>, focus: true, icon: 'MX' });
registerMenuPage('mx', { key: 'mx', label: 'MX', path: '/mx', component: () => <div>MX CONTENT</div>, focus: true, icon: 'MX', hostsParts: true });
registerMenuPage('crystaleye', { key: 'eye', label: 'CrystalEye', path: '/crystaleye', component: () => <div>EYE CONTENT</div> });
registerMenuPage('guidamx', { key: 'guida', label: 'guida-MX', path: '/guidamx', component: () => <div>GUIDA CONTENT</div> });
registerDashboardTab('cryoem', { key: 'cryoem', label: 'cryoEM', component: () => <div>CRYOEM CONTENT</div>, sidebarEntry: true, hostsParts: true });
registerDashboardTab('cremp', { key: 'cremp', label: 'CREMP', component: () => <div>CREMP CONTENT</div>, sidebarEntry: true });
// a module with a menu page and no dashboard tab
registerMenuPage('desk', { key: 'desk', label: 'Desk', path: '/desk', component: () => { const l = useLocation(); return <div>DESK CONTENT {l.search}</div>; } });

let where; let go;
function Where() { const l = useLocation(); go = useNavigate(); where = `${l.pathname}${l.search}`; return null; }

// the routes as App.js builds them
const tree = (url) => (
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Where />
        <Routes>
            <Route element={<Layout userData={mockUser} onLogout={() => {}} />}>
                <Route path="/dashboard" element={<Dashboard />} />
                {getMenuPages().map((page) => {
                    const part = findPart(mockModules, { path: page.path });
                    return <Route key={page.path} path={page.path} element={part ? <PartRedirect to={partLocation(part.host, part.part.key)} /> : <Dashboard page={page} />} />;
                })}
            </Route>
        </Routes>
    </MemoryRouter>
);

const settle = () => act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
const open = async (url = '/dashboard') => { let view; await act(async () => { view = render(tree(url)); }); await settle(); return view; };
const click = async (el) => { await act(async () => { fireEvent.click(el); }); await settle(); };
const row = () => screen.getByRole('tablist', { name: 'Dashboard' });
const rowTab = (name) => within(row()).getByRole('tab', { name });
const selected = () => within(row()).getAllByRole('tab').filter((t) => t.getAttribute('aria-selected') === 'true').map((t) => t.textContent);
const menu = () => screen.getByTestId('main-menu');
const entry = (name) => within(menu()).getByRole('button', { name });
const blue = () => within(menu()).getAllByRole('button').filter((b) => b.getAttribute('aria-current') === 'page').map((b) => b.getAttribute('aria-label'));
const subTabs = (name) => within(screen.getByRole('tablist', { name: `Parts of ${name}` })).getAllByRole('tab').map((t) => t.textContent);
const subTab = (parent, name) => within(screen.getByRole('tablist', { name: `Parts of ${parent}` })).getByRole('tab', { name });

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify(mockUser));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => {
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/page-access') return { data: { success: true, pages: [] } };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: {} });
});

describe.each([
    ['MX', 'mx', ['MX', 'CrystalEye', 'guida-MX'], 'guida-MX', 'MX CONTENT', 'GUIDA CONTENT'],
    ['cryoEM', 'cryoem', ['cryoEM', 'CREMP'], 'CREMP', 'CRYOEM CONTENT', 'CREMP CONTENT']
])('%s', (name, key, parts, child, own, childContent) => {
    const same = () => {
        expect(selected()).toEqual([name]);
        expect(subTabs(name)).toEqual(parts);
        expect(blue()).toEqual([name]);
    };

    test('has one menu entry and one tab, and both open the same page under the tab row', async () => {
        await open();
        expect(within(menu()).getAllByRole('button', { name })).toHaveLength(1);
        await click(entry(name));
        same();
        expect(screen.getByText(own)).toBeInTheDocument();
        await click(rowTab('Setup'));
        expect(where).toBe('/dashboard');
        expect(blue()).toEqual(['Dashboard']);
        await click(rowTab(name));
        same();
        expect(screen.getByText(own)).toBeInTheDocument();
    });

    test('keeps the chosen child sub-tab between the two ways in, and after a reload', async () => {
        let view = await open();
        await click(entry(name));
        await click(subTab(name, child));
        expect(screen.getByText(childContent)).toBeInTheDocument();
        const address = where;
        await click(rowTab('Setup'));
        await click(rowTab(name));
        expect(screen.getByText(childContent)).toBeInTheDocument();
        expect(blue()).toEqual([child]);
        // reload: where the menu left the browser, and at the plain dashboard
        view.unmount();
        view = await open(address);
        expect(screen.getByText(childContent)).toBeInTheDocument();
        expect(selected()).toEqual([name]);
        view.unmount();
        await open('/dashboard');
        expect(screen.getByText(childContent)).toBeInTheDocument();
        expect(selected()).toEqual([name]);
        expect(getPageState(`core.parts.${key}`)).toBeTruthy();
    });

    test('the child\'s menu entry opens it inside the module, tab row kept', async () => {
        await open();
        await click(entry(child));
        expect(selected()).toEqual([name]);
        expect(screen.getByText(childContent)).toBeInTheDocument();
        expect(blue()).toEqual([child]);
    });
});

test('an old link to the module\'s page (/mx) opens that one page, and "Dashboard" comes back to it', async () => {
    await open('/mx');
    expect(selected()).toEqual(['MX']);
    expect(subTabs('MX')).toEqual(['MX', 'CrystalEye', 'guida-MX']);
    await click(entry('Dashboard'));
    expect(where).toBe('/dashboard');
    expect(selected()).toEqual(['MX']);
});

test('a link to a child\'s own old address opens it inside MX', async () => {
    await open('/guidamx');
    expect(selected()).toEqual(['MX']);
    expect(screen.getByText('GUIDA CONTENT')).toBeInTheDocument();
});

test('a menu page with no dashboard tab keeps the row, with its own tab while it is open; its ?tab= is its own', async () => {
    await open();
    expect(within(row()).queryByRole('tab', { name: 'Desk' })).toBeNull();
    await click(entry('Desk'));
    expect(selected()).toEqual(['Desk']);
    expect(blue()).toEqual(['Desk']);
    await act(async () => { go('/desk?tab=inbox'); });
    await settle();
    expect(screen.getByText('DESK CONTENT ?tab=inbox')).toBeInTheDocument();
    expect(where).toBe('/desk?tab=inbox');
    await click(rowTab('cryoEM'));
    expect(where).toBe('/dashboard');
    expect(selected()).toEqual(['cryoEM']);
    expect(within(row()).queryByRole('tab', { name: 'Desk' })).toBeNull();
});

test('Focus mode is offered on the module page whichever way it was opened', async () => {
    await open('/mx');
    expect(screen.getByRole('button', { name: 'Focus mode' })).toBeInTheDocument();
    await click(rowTab('Setup'));
    expect(screen.queryByRole('button', { name: 'Focus mode' })).toBeNull();
    await click(rowTab('MX'));
    expect(screen.getByRole('button', { name: 'Focus mode' })).toBeInTheDocument();
});
