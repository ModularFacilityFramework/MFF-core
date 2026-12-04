// A module with a parent (manifest "parent") is shown inside the parent's page: moduleParts.js, HostWithParts.js.
import React from 'react';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Outlet, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import Dashboard from './Dashboard';
import PartRedirect from './components/PartRedirect';
import HostWithParts from './components/HostWithParts';
import { registerDashboardTab, registerMenuPage, getMenuPages } from './moduleSlots';
import { partsLayout, sidebarEntries, findPart, partLocation } from './moduleParts';
import { useActivePart } from './activePart';
import { __resetPageStateForTests } from './pageState';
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

registerDashboardTab('mx', { key: 'mxtab', label: 'MX', component: () => <div>MX CONTENT</div>, sidebarEntry: true });
registerDashboardTab('crystaleye', { key: 'eyetab', label: 'CrystalEye', component: ({ userData }) => <div>EYE CONTENT for {userData.user.id}</div>, viewer: true, focus: true, sidebarEntry: true });
registerDashboardTab('crystaleye', { key: 'eyeadmin', label: 'CrystalEye setup', component: () => <div>EYE SETUP</div>, pageKey: 'setup' });
registerMenuPage('guidamx', { key: 'guida', label: 'guida-MX', path: '/guidamx', component: () => <div>GUIDA CONTENT</div> });

const MX = { id: 'mx', label: 'MX' };
const EYE = { id: 'crystaleye', label: 'CrystalEye', parent: 'mx', pages: [] };
const GUIDA = { id: 'guidamx', label: 'guida-MX', parent: 'mx' };
const ALL = [MX, EYE, GUIDA];

describe('who is shown where', () => {
    test('the parts a user has are hosted by the parent they have, sorted by label; a page they lack is left out', () => {
        const { hosts, hosted } = partsLayout(ALL);
        expect([...hosted]).toEqual([['crystaleye', 'mx'], ['guidamx', 'mx']]);
        expect(hosts.get('mx').host).toMatchObject({ kind: 'tab', key: 'mxtab' });
        expect(hosts.get('mx').parts.map((p) => p.label)).toEqual(['CrystalEye', 'guida-MX']);
        expect(partsLayout([MX, { ...EYE, pages: ['setup'] }]).hosts.get('mx').parts.map((p) => p.label)).toEqual(['CrystalEye', 'CrystalEye setup']);
    });
    test('without the parent (not installed, or no access) a part is an ordinary module; the parent without parts too', () => {
        expect(partsLayout([EYE, GUIDA]).hosted.size).toBe(0);
        expect(partsLayout([MX]).hosts.size).toBe(0);
        expect(sidebarEntries([EYE, GUIDA]).map((e) => [e.label, !!e.child])).toEqual([['CrystalEye', false], ['guida-MX', false]]);
        expect(partsLayout([{ ...MX, parent: 'science' }, EYE]).hosted.size).toBe(0);   // one level only
    });
    test('the left menu lists the parts under their parent, opening inside it', () => {
        const entries = sidebarEntries(ALL);
        expect(entries.map((e) => [e.label, !!e.child])).toEqual([['MX', false], ['CrystalEye', true], ['guida-MX', true]]);
        expect(entries[1].to).toBe('/dashboard?tab=mxtab&part=crystaleye%3Aeyetab');
    });
    test('hostsParts on a menu page that is a page of its own wins over the parent\'s dashboard tab', () => {
        registerDashboardTab('lab', { key: 'labtab', label: 'Lab', component: () => null });
        registerMenuPage('lab', { key: 'lab', label: 'Lab bench', path: '/lab', component: () => null, hostsParts: true });
        // a second page: neither of the two names or keys is the tab's, so they stay separate pages
        registerMenuPage('lab', { key: 'labstore', label: 'Lab store', path: '/labstore', component: () => null, pageKey: 'store' });
        const modules = [{ id: 'lab' }, { ...GUIDA, parent: 'lab' }];
        expect(partsLayout(modules).hosts.get('lab').host).toMatchObject({ kind: 'page', path: '/lab' });
        expect(sidebarEntries([{ ...modules[0], pages: [] }, modules[1]]).map((e) => [e.label, !!e.child, e.to])).toEqual([['Lab bench', false, '/lab'], ['guida-MX', true, '/lab?part=guidamx%3Aguida']]);
    });

    test('hostsParts on a menu page that is one with the tab (same name): the tab hosts', () => {
        registerDashboardTab('lab2', { key: 'lab2tab', label: 'Lab two', component: () => null });
        registerMenuPage('lab2', { key: 'lab2', label: 'Lab two', path: '/lab2', component: () => null, hostsParts: true });
        const modules = [{ id: 'lab2' }, { ...GUIDA, parent: 'lab2' }];
        expect(partsLayout(modules).hosts.get('lab2').host).toMatchObject({ kind: 'tab', key: 'lab2tab' });
        expect(sidebarEntries(modules).map((e) => [e.label, !!e.child, e.to])).toEqual([['Lab two', false, '/lab2'], ['guida-MX', true, '/dashboard?tab=lab2tab&part=guidamx%3Aguida']]);
    });

    test('an old address of a part leads to its place', () => {
        expect(findPart(ALL, { path: '/guidamx' }).part.key).toBe('guidamx:guida');
        expect(findPart(ALL, { tabKey: 'eyetab' }).part.key).toBe('crystaleye:eyetab');
        expect(findPart([GUIDA], { path: '/guidamx' })).toBeNull();
    });
});

let where; let open_;
function Where() { const l = useLocation(); where = `${l.pathname}${l.search}`; return null; }
function Shell() { open_ = useActivePart(); return <Outlet context={outlet} />; }
let outlet;
const outletFor = (activeModules) => ({ userData: { user: { id: 7 }, roles: [] }, activeModules, modulesLoaded: true, accessiblePages: {} });
const tree = (url) => (
    <MemoryRouter initialEntries={[url]}>
        <Where />
        <Routes>
            <Route element={<Shell />}>
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/guidamx" element={<PartRedirect to={partLocation({ to: '/dashboard?tab=mxtab' }, 'guidamx:guida')} />} />
            </Route>
        </Routes>
    </MemoryRouter>
);
const show = async (url, modules = ALL) => { outlet = outletFor(modules); let view; await act(async () => { view = render(tree(url)); }); return view; };
const strip = () => screen.getByRole('tablist', { name: 'Parts of MX' });

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: {} } } : { data: [] }));
    api.put.mockResolvedValue({ data: {} });
});

describe('inside the parent page', () => {
    test('the tab bar has the parent only; its page has the parent and the parts as sub-tabs', async () => {
        await show('/dashboard?tab=mxtab');
        const top = screen.getByRole('tablist', { name: 'Dashboard' });
        expect(within(top).getByRole('tab', { name: 'MX' })).toBeInTheDocument();
        expect(within(top).queryByRole('tab', { name: 'CrystalEye' })).toBeNull();
        expect(within(strip()).getAllByRole('tab').map((t) => t.textContent)).toEqual(['MX', 'CrystalEye', 'guida-MX']);
        expect(screen.getByText('MX CONTENT')).toBeInTheDocument();
    });

    test('a part opens in place, says it is open (Focus, viewer), and is still open after coming back', async () => {
        const first = await show('/dashboard?tab=mxtab');
        await act(async () => { fireEvent.click(within(strip()).getByRole('tab', { name: 'CrystalEye' })); });
        expect(screen.getByText('EYE CONTENT for 7')).toBeInTheDocument();
        expect(screen.queryByText('MX CONTENT')).toBeNull();
        expect(open_.part).toMatchObject({ moduleId: 'crystaleye', viewer: true, focus: true });
        first.unmount();
        await show('/dashboard');
        expect(screen.getByText('EYE CONTENT for 7')).toBeInTheDocument();
    });

    test('a link to a part (its tab, or its own page) opens it inside the parent', async () => {
        const first = await show('/dashboard?tab=eyetab');
        expect(screen.getByText('EYE CONTENT for 7')).toBeInTheDocument();
        expect(where).toBe('/dashboard');
        first.unmount();
        await show('/guidamx');
        expect(screen.getByText('GUIDA CONTENT')).toBeInTheDocument();
        expect(where).toBe('/dashboard');
    });

    test('a saved part that is gone shows the parent, without an error', async () => {
        const first = await show('/dashboard?tab=mxtab');
        await act(async () => { fireEvent.click(within(strip()).getByRole('tab', { name: 'guida-MX' })); });
        first.unmount();
        await show('/dashboard', [MX, EYE]);
        expect(screen.getByText('MX CONTENT')).toBeInTheDocument();
    });

    test('a user with a part but not the parent has the part as an ordinary tab', async () => {
        await show('/dashboard?tab=eyetab', [EYE]);
        expect(within(screen.getByRole('tablist', { name: 'Dashboard' })).getByRole('tab', { name: 'CrystalEye' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.getByText('EYE CONTENT for 7')).toBeInTheDocument();
        expect(screen.queryByTestId('host-with-parts')).toBeNull();
    });

    test('a parent whose page is a menu page takes its user from the shell', async () => {
        const group = { parentId: 'cryoem', label: 'cryoEM', host: { key: 'c', kind: 'page' }, parts: [{ key: 'cremp:x', label: 'CREMP', component: ({ userData }) => <div>CREMP for {userData.user.id}</div> }] };
        outlet = outletFor([]);
        await act(async () => {
            render(<MemoryRouter initialEntries={['/c?part=cremp%3Ax']}><Routes><Route element={<Shell />}><Route path="/c" element={<HostWithParts group={group} component={() => <div>OWN</div>} />} /></Route></Routes></MemoryRouter>);
        });
        expect(screen.getByText('CREMP for 7')).toBeInTheDocument();
        expect(getMenuPages().length).toBeGreaterThan(0);
    });
});
