/* eslint-disable testing-library/no-node-access */
// The app shell: ONE 30 px row (the module's tabs + the project picker), no padding around a viewer, the menu that
// folds, and Focus mode (button, F, Esc; header, tab row and menu hidden; a brand line and a pill) - state kept per user.
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import Layout from './components/Layout';
import Dashboard from './Dashboard';
import ProjectTabs from './components/ProjectTabs';
import { registerDashboardTab, registerMenuPage } from './moduleSlots';
import { __resetPageStateForTests, getPageState, setPageState } from './pageState';
import { __resetProjectStatusForTests } from './projectsClient';
import { __resetProjectsProviderForTests } from './projectsProvider';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('./config/appConfig', () => ({ getConfig: async () => ({ appName: 'App', bannerTitle: 'MFF Example' }), getConfigSync: () => ({}) }));
jest.mock('./config/modules', () => ({
    getModules: async () => [{ id: 'moorhen', label: 'Moorhen' }, { id: 'plain', label: 'Plain module' }, { id: 'ccp4i2', label: 'CCP4i2' }],
    onModulesChanged: () => () => {}, onModulesReset: () => () => {}
}));
const mockUser = { user: { id: 7, first_name: 'Ann', last_name: 'Lee', email: 'a@x' }, roles: [{ role: 'facility_user' }] };
jest.mock('./context/AuthContext', () => ({
    useAuth: () => ({ isAuthenticated: true, accessToken: 't', userData: mockUser, realUserData: null, viewAs: null, viewAsReady: true, startViewAs: () => {}, stopViewAs: () => {} })
}));
jest.mock('./setup/PreferencesTab.js', () => () => <div>PREFS</div>);
jest.mock('./setup/UsersGroupsStats', () => () => <div>STATS</div>);

function ViewerTab() {
    return (
        <ProjectTabs rememberAs="moorhen.page" moduleId="moorhen">
            {() => <div>VIEWER CONTENT <input aria-label="a field" /></div>}
        </ProjectTabs>
    );
}
registerDashboardTab('moorhen', { key: 'moorhen', label: 'Moorhen', component: ViewerTab, viewer: true, sidebarEntry: true, icon: 'M' });
registerDashboardTab('plain', { key: 'plain', label: 'Plain', component: () => <div>PLAIN CONTENT</div> });
registerMenuPage('ccp4i2', { key: 'ccp4i2', label: 'CCP4i2', path: '/ccp4i2', viewer: true, component: () => <div>CCP4I2 PAGE</div> });

const P = (id, over = {}) => ({ id, number: `P-010${id}`, title: `Project ${id}`, owner_label: 'Ann', access: 'write', can_write: true, can_manage: false, archived: false, is_template: false, ...over });

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify(mockUser));
    __resetPageStateForTests();
    __resetProjectStatusForTests();
    __resetProjectsProviderForTests();
    api.get.mockImplementation(async (url, config) => {
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/projects/provider') return { data: { available: true, module_id: 'science', can_create: false } };
        if (url === '/projects/status') return { data: { available: true, module_id: 'science', can_create: false, has_writable_project: true, can_request: false } };
        if (url === '/projects/requests') return { data: [] };
        if (url === '/projects') return { data: config.params.scope === 'mine' ? [P(7, { title: 'Apoferritin' })] : [] };
        if (url === '/page-access') return { data: { success: true, pages: [] } };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: {} });
});

const shell = (url = '/dashboard') => (
    <MemoryRouter initialEntries={[url]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
            <Route element={<Layout userData={mockUser} onLogout={() => {}} />}>
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/ccp4i2" element={<div>CCP4I2 PAGE</div>} />
            </Route>
        </Routes>
    </MemoryRouter>
);
const open = async (tab, url) => {
    if (tab) setPageState('core.dashboard.tab', tab);
    let view;
    await act(async () => { view = render(shell(url)); });
    return view;
};
const hidden = (el) => el.className.includes('hidden');

describe('one row for the module tabs and the project', () => {
    test('the project picker sits in the Dashboard tab row, at its right end', async () => {
        await open('moorhen');
        const slot = screen.getByTestId('tab-row-slot');
        expect(await within(slot).findByRole('button', { name: 'Project' })).toHaveAttribute('title', 'P-0107 Apoferritin');
        expect(screen.getByTestId('dashboard-tab-row')).toContainElement(slot);
        expect(screen.getByRole('tab', { name: 'Moorhen' })).toHaveAttribute('aria-selected', 'true');
        // not drawn a second time as a row of its own
        expect(screen.queryByTestId('project-row')).toBeNull();
        expect(screen.getAllByRole('button', { name: 'Project' })).toHaveLength(1);
    });

    test('a page without the tab row (a module\'s own menu page) gets a 30 px row of its own for the picker', async () => {
        function MenuPage() { return <ProjectTabs rememberAs="ccp4i2.page"><div>CCP4I2 PAGE</div></ProjectTabs>; }
        const { unmount } = render(<MemoryRouter><MenuPage /></MemoryRouter>);
        expect(await screen.findByTestId('project-row')).toHaveStyle({ minHeight: 'var(--tabrow-height)' });
        unmount();
    });
});

describe('padding', () => {
    test('a viewer has none; another module page has the 8 px page padding', async () => {
        const view = await open('moorhen');
        await screen.findByText(/VIEWER CONTENT/);
        expect(screen.getByText(/VIEWER CONTENT/).closest('[class*="pageBody"]').className).toMatch(/pageBodyViewer/);
        view.unmount();
        __resetPageStateForTests();
        await open('plain');
        const body = (await screen.findByText('PLAIN CONTENT')).closest('[class*="pageBody"]');
        expect(body.className).not.toMatch(/pageBodyViewer/);
    });
});

describe('the left menu', () => {
    test('is open at first, folds to icons and is kept per user', async () => {
        const view = await open('plain');
        const menu = screen.getByTestId('main-menu');
        expect(menu).toHaveAttribute('data-folded', 'false');
        fireEvent.click(screen.getByRole('button', { name: 'Fold the menu' }));
        expect(screen.getByTestId('main-menu')).toHaveAttribute('data-folded', 'true');
        expect(getPageState('core.menu.folded')).toBe(true);
        // names are still there for hover and screen readers
        expect(screen.getByRole('button', { name: 'Moorhen' })).toHaveAttribute('title', 'Moorhen');
        view.unmount();
        await open('plain');
        expect(screen.getByTestId('main-menu')).toHaveAttribute('data-folded', 'true');
        fireEvent.click(screen.getByRole('button', { name: 'Unfold the menu' }));
        expect(screen.getByTestId('main-menu')).toHaveAttribute('data-folded', 'false');
    });

    test('an entry is one line (a name button with an icon), the module\'s own icon is used', async () => {
        await open('plain');
        const entry = screen.getByRole('button', { name: 'Moorhen' });
        expect(entry.querySelector('[class*="navIcon"]')).toHaveTextContent('M');
        expect(entry.querySelector('[class*="navLabel"]')).toHaveTextContent('Moorhen');
    });
});

describe('Focus mode', () => {
    test('only a page that offers it has the button', async () => {
        const view = await open('plain');
        expect(screen.queryByRole('button', { name: 'Focus mode' })).toBeNull();
        fireEvent.keyDown(document.body, { key: 'f' });
        expect(screen.queryByTestId('focus-pill')).toBeNull();
        view.unmount();
        __resetPageStateForTests();
        await open('moorhen');
        expect(screen.getByRole('button', { name: 'Focus mode' })).toBeInTheDocument();
    });

    test('the button hides the header, the tab row and the menu, and shows a brand line and a pill with module and project', async () => {
        await open('moorhen');
        await within(screen.getByTestId('tab-row-slot')).findByRole('button', { name: 'Project' });
        fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
        expect(hidden(screen.getByTestId('app-header'))).toBe(true);
        expect(hidden(screen.getByTestId('dashboard-tab-row'))).toBe(true);
        expect(hidden(screen.getByTestId('main-menu').parentElement)).toBe(true);
        expect(screen.getByTestId('focus-line')).toBeInTheDocument();
        const pill = screen.getByTestId('focus-pill');
        expect(pill).toHaveTextContent('Moorhen');
        expect(pill).toHaveTextContent('P-0107 Apoferritin');
        expect(screen.getByText(/VIEWER CONTENT/)).toBeInTheDocument();
        // the picker is not drawn anywhere while the bars are hidden (the pill names the project)
        expect(screen.queryByRole('button', { name: 'Project' })).toBeNull();
    });

    test('Esc and the pill bring everything back', async () => {
        await open('moorhen');
        fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(screen.queryByTestId('focus-pill')).toBeNull();
        expect(hidden(screen.getByTestId('app-header'))).toBe(false);
        expect(hidden(screen.getByTestId('dashboard-tab-row'))).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
        fireEvent.click(within(screen.getByTestId('focus-pill')).getByRole('button', { name: /exit/ }));
        expect(screen.queryByTestId('focus-line')).toBeNull();
    });

    test('F toggles it, unless a field has the focus', async () => {
        await open('moorhen');
        await screen.findByText(/VIEWER CONTENT/);
        fireEvent.keyDown(screen.getByLabelText('a field'), { key: 'f' });
        expect(screen.queryByTestId('focus-pill')).toBeNull();
        fireEvent.keyDown(document.body, { key: 'f' });
        expect(screen.getByTestId('focus-pill')).toBeInTheDocument();
        fireEvent.keyDown(document.body, { key: 'F' });
        expect(screen.queryByTestId('focus-pill')).toBeNull();
    });

    test('is kept per user and per module: on after a reload, and only for that module', async () => {
        const view = await open('moorhen');
        fireEvent.click(screen.getByRole('button', { name: 'Focus mode' }));
        expect(getPageState('core.focus')).toEqual({ moorhen: true });
        view.unmount();
        __resetPageStateForTests();
        const again = await open('moorhen');
        expect(screen.getByTestId('focus-pill')).toBeInTheDocument();
        again.unmount();
        // another module's page is not in Focus mode
        __resetPageStateForTests();
        setPageState('core.focus', { moorhen: true });
        await open('plain');
        expect(screen.queryByTestId('focus-pill')).toBeNull();
        await waitFor(() => expect(hidden(screen.getByTestId('app-header'))).toBe(false));
    });
});

describe('the header', () => {
    test('is one line: logo or name, the title, search, the person and Log Out', async () => {
        await open('plain');
        const header = screen.getByTestId('app-header');
        expect(within(header).getByText('MFF Example')).toBeInTheDocument();
        expect(within(header).getByText('Ann Lee')).toBeInTheDocument();
        expect(within(header).getByRole('button', { name: 'Log Out' })).toBeInTheDocument();
        expect(within(header).getByRole('link', { name: 'Search' })).toHaveAttribute('href', '/search');
    });
});
