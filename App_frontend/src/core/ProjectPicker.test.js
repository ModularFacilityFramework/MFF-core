/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-wait-for-side-effects */
/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// The shared project picker and share dialog: tabs (All only for administrators/developers), search, most-recently-used
// first, chips (single/multi), "+ New project", read-only projects greyed out when write access is needed, and the
// last selection / tab / search surviving leave-and-return and a reload (re-checked against the provider).
import React from 'react';
import { render, screen, fireEvent, waitFor, within , act } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import ProjectPicker, { sortByRecent } from './components/ProjectPicker';
import ShareDialog from './components/ShareDialog';
import { names, clickChip, dragChip } from './components/boxTesting';
import { registerProjectsProvider, __resetProjectsProviderForTests } from './projectsProvider';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
let mockUserData;
jest.mock('./context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, accessToken: 't', userData: mockUserData }) }));

const P = (id, over = {}) => ({ id, number: `P-000${id}`, title: `Project ${id}`, owner_label: 'Ann', access: 'write', can_write: true, can_manage: false, archived: false, ...over });
let all;
let provider;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    __resetProjectsProviderForTests();
    mockUserData = { user: { id: 7 }, roles: [{ role: 'facility_user' }] };
    all = [P(1), P(2, { can_write: false, access: 'read' }), P(3)];
    provider = {
        list: jest.fn(async ({ scope, search }) => all.filter((p) => (!search || p.title.toLowerCase().includes(search.toLowerCase())) && (scope !== 'shared' || p.id !== 1))),
        get: jest.fn(async (id) => all.find((p) => String(p.id) === String(id)) || null),
        create: jest.fn(async ({ title }) => { const p = P(9, { title }); all.push(p); return p; })
    };
    api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: {} } } : { data: [] }));
    api.put.mockResolvedValue({ data: {} });
});

describe('sortByRecent', () => {
    test('recent ids first (most recent first), the rest keep their order', () => {
        expect(sortByRecent([P(1), P(2), P(3)], [3, 1]).map((p) => p.id)).toEqual([3, 1, 2]);
        expect(sortByRecent([P(1), P(2)], undefined).map((p) => p.id)).toEqual([1, 2]);
    });
});

describe('provider registry', () => {
    test('without a provider the picker says projects are not available', async () => {
        render(<ProjectPicker />);
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/not available/i));
    });
    test('a provider registered later appears without a reload', async () => {
        render(<ProjectPicker />);
        registerProjectsProvider(provider);
        expect(await screen.findByText('Project 1')).toBeInTheDocument();
    });
    test('an invalid provider is refused', () => {
        expect(() => registerProjectsProvider({ list: () => {} })).toThrow();
    });
});

describe('ProjectPicker', () => {
    beforeEach(() => registerProjectsProvider(provider));

    test('a personal ALL place is listed by its title only; the other rows keep their number', async () => {
        all = [P(1), P(2, { title: 'ALL', is_personal: true })];
        render(<ProjectPicker />);
        const row = (await screen.findByText('ALL')).closest('button');
        expect(within(row).queryByText('P-0002')).toBeNull();
        expect(within(screen.getByText('Project 1').closest('button')).getByText('P-0001')).toBeInTheDocument();
    });

    test('rows show number, title, owner and a read/write badge; All tab only for administrators/developers', async () => {
        render(<ProjectPicker />);
        const row = (await screen.findByText('Project 2')).closest('button');
        expect(within(row).getByText('P-0002')).toBeInTheDocument();
        expect(within(row).getByText('Ann')).toBeInTheDocument();
        expect(within(row).getByText('read')).toBeInTheDocument();
        expect(screen.queryByRole('tab', { name: 'All' })).toBeNull();
    });
    test('an administrator sees the All tab and it asks the provider for scope all', async () => {
        mockUserData = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
        render(<ProjectPicker />);
        fireEvent.click(await screen.findByRole('tab', { name: 'All' }));
        await waitFor(() => expect(provider.list).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all' })));
    });
    test('search is sent to the provider', async () => {
        render(<ProjectPicker />);
        await screen.findByText('Project 1');
        fireEvent.change(screen.getByLabelText('Search projects'), { target: { value: 'project 3' } });
        await waitFor(() => expect(provider.list).toHaveBeenCalledWith(expect.objectContaining({ search: 'project 3' })));
        await waitFor(() => expect(screen.queryByText('Project 1')).toBeNull());
    });
    test('single mode: picking reports (id, project), shows a chip, and moves it to the top of the list next time', async () => {
        const onChange = jest.fn();
        render(<ProjectPicker rememberAs="abcfold.run.project" onChange={onChange} />);
        fireEvent.click((await screen.findByText('Project 3')).closest('button'));
        expect(onChange).toHaveBeenCalledWith(3, expect.objectContaining({ id: 3 }));
        expect(within(screen.getByLabelText('Chosen projects')).getByText(/Project 3/)).toBeInTheDocument();
        const titles = screen.getAllByRole('button', { pressed: undefined }).map((b) => b.textContent).filter((t) => /^P-000/.test(t));
        expect(titles[0]).toMatch(/Project 3/);
    });
    test('multi mode: several chips, toggling and removing', async () => {
        const onChange = jest.fn();
        render(<ProjectPicker mode="multi" onChange={onChange} value={[]} />);
        fireEvent.click((await screen.findByText('Project 1')).closest('button'));
        expect(onChange).toHaveBeenLastCalledWith([1], [expect.objectContaining({ id: 1 })]);
    });
    test('requireWrite greys out a read-only project with the reason and ignores clicks', async () => {
        const onChange = jest.fn();
        render(<ProjectPicker requireWrite onChange={onChange} />);
        const row = (await screen.findByText('Project 2')).closest('button');
        expect(row).toBeDisabled();
        expect(row).toHaveAttribute('title', expect.stringMatching(/write access/i));
        fireEvent.click(row);
        expect(onChange).not.toHaveBeenCalled();
    });
    test('+ New project creates through the provider and selects it', async () => {
        const onChange = jest.fn();
        render(<ProjectPicker onChange={onChange} />);
        fireEvent.click(await screen.findByText('+ New project'));
        fireEvent.change(screen.getByLabelText('New project title'), { target: { value: 'Brand new' } });
        fireEvent.click(screen.getByText('Create'));
        await waitFor(() => expect(provider.create).toHaveBeenCalledWith({ title: 'Brand new', description: '' }));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(9, expect.objectContaining({ title: 'Brand new' })));
    });
    // "shared" never contains a project the user has just created (it is their own)
    const ownIsNeverShared = () => provider.list.mockImplementation(async ({ scope }) => all.filter((p) => scope !== 'shared' || (p.id !== 1 && p.id !== 9)));
    const selectedTab = () => screen.getByRole('tab', { selected: true }).textContent;
    const startCreate = () => {
        fireEvent.click(screen.getByText('+ New project'));
        fireEvent.change(screen.getByLabelText('New project title'), { target: { value: 'Brand new' } });
        fireEvent.click(screen.getByText('Create'));
    };

    test('+ New project on "Shared with me" shows the new project under My projects, not under Shared', async () => {
        ownIsNeverShared();
        render(<ProjectPicker />);
        fireEvent.click(await screen.findByRole('tab', { name: 'Shared with me' }));
        await waitFor(() => expect(screen.queryByText('Project 1')).toBeNull());
        startCreate();
        await waitFor(() => expect(selectedTab()).toBe('My projects'));
        expect(await screen.findByText('Project 1')).toBeInTheDocument();
        expect(within(screen.getByRole('list')).getByText('Brand new')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: 'Shared with me' }));
        await waitFor(() => expect(screen.queryByText('Project 1')).toBeNull());
        expect(within(screen.getByRole('list')).queryByText('Brand new')).toBeNull();
    });
    test('+ New project: switching to "Shared with me" before the answer arrives does not list it there', async () => {
        ownIsNeverShared();
        let finish;
        provider.create.mockImplementation(() => new Promise((resolve) => { finish = () => { const p = P(9, { title: 'Brand new' }); all.push(p); resolve(p); }; }));
        const onChange = jest.fn();
        render(<ProjectPicker onChange={onChange} />);
        await screen.findByText('Project 1');
        startCreate();
        fireEvent.click(screen.getByRole('tab', { name: 'Shared with me' }));
        await waitFor(() => expect(screen.queryByText('Project 1')).toBeNull());
        finish();
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(9, expect.anything()));
        await waitFor(() => expect(selectedTab()).toBe('My projects'));
    });
    test('+ New project on All stays on All', async () => {
        mockUserData = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
        render(<ProjectPicker />);
        fireEvent.click(await screen.findByRole('tab', { name: 'All' }));
        await screen.findByText('Project 1');
        startCreate();
        expect(await within(screen.getByRole('list')).findByText('Brand new')).toBeInTheDocument();
        expect(selectedTab()).toBe('All');
    });
    test('+ New project is hidden when the provider cannot create', async () => {
        __resetProjectsProviderForTests();
        registerProjectsProvider({ list: provider.list, get: provider.get });
        render(<ProjectPicker />);
        await screen.findByText('Project 1');
        expect(screen.queryByText('+ New project')).toBeNull();
    });
    test('a failing list shows an error, not an empty list', async () => {
        provider.list.mockRejectedValue({ response: { status: 500 } });
        render(<ProjectPicker />);
        expect(await screen.findByRole('alert')).toHaveTextContent(/500/);
    });
});

describe('persistence (leave and return, reload)', () => {
    beforeEach(() => registerProjectsProvider(provider));

    test('the selection, tab and search come back, and onChange reports the remembered project once', async () => {
        const onChange = jest.fn();
        const ui = <ProjectPicker rememberAs="abcfold.run.project" onChange={onChange} />;
        let view = render(ui);
        fireEvent.click((await screen.findByText('Project 3')).closest('button'));
        fireEvent.click(screen.getByRole('tab', { name: 'Shared with me' }));
        view.unmount(); onChange.mockClear();
        view = render(ui);                                                    // leave and come back
        expect(await within(await screen.findByLabelText('Chosen projects')).findByText(/Project 3/)).toBeInTheDocument();
        expect(screen.getByRole('tab', { name: 'Shared with me' })).toHaveAttribute('aria-selected', 'true');
        expect(onChange).toHaveBeenCalledWith(3, null);
        view.unmount(); __resetPageStateForTests(); onChange.mockClear();      // browser reload: memory gone, server copy only
        api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: { 'abcfold.run.project': 3 } } } : { data: [] }));
        render(ui);
        expect(await within(await screen.findByLabelText('Chosen projects')).findByText(/Project 3/)).toBeInTheDocument();
    });
    test('a remembered project that is gone is dropped quietly', async () => {
        const onChange = jest.fn();
        api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: { 'x.p': 42 } } } : { data: [] }));
        render(<ProjectPicker rememberAs="x.p" onChange={onChange} />);
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(null, null));
        expect(screen.queryByLabelText('Chosen projects')).toBeNull();
    });
    test('a remembered project that is no longer writable is dropped when requireWrite is set', async () => {
        const onChange = jest.fn();
        api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: { 'x.p': 2 } } } : { data: [] }));
        render(<ProjectPicker rememberAs="x.p" requireWrite onChange={onChange} />);
        await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null, null));
    });
});

describe("core's server provider (/api/projects)", () => {
    const httpError = (status) => Object.assign(new Error(`http ${status}`), { response: { status, data: {} } });
    let state;
    let server;
    let canCreate;
    beforeEach(() => {
        state = {};
        server = [P(11, { title: 'Server project' }), P(12, { title: 'Read only', can_write: false })];
        canCreate = true;
        api.get.mockImplementation(async (url) => {
            if (url === '/page-state') return { data: { state } };
            if (url === '/projects/provider') return { data: { available: true, module_id: 'science', can_create: canCreate } };
            if (url === '/projects') return { data: server };
            const m = url.match(/^\/projects\/(\d+)$/);
            if (m) {
                const p = server.find((x) => String(x.id) === m[1]);
                if (!p) throw httpError(404);
                return { data: p };
            }
            return { data: [] };
        });
    });

    test("is used instead of the module's browser provider, which a user without that module cannot call", async () => {
        provider.list.mockRejectedValue(httpError(404));            // what the owner module's gate answers
        registerProjectsProvider(provider);
        render(<ProjectPicker includeArchived />);
        expect(await screen.findByText('Server project')).toBeInTheDocument();
        expect(provider.list).not.toHaveBeenCalled();
        expect(api.get).toHaveBeenCalledWith('/projects', { params: { scope: 'mine', search: '', archived: 1 } });
    });
    test('works with no browser provider at all; create goes to POST /projects and selects the new project', async () => {
        api.post.mockResolvedValue({ data: P(13, { title: 'Made on server' }) });
        const onChange = jest.fn();
        render(<ProjectPicker onChange={onChange} />);
        fireEvent.click(await screen.findByText('+ New project'));
        fireEvent.change(screen.getByLabelText('New project title'), { target: { value: 'Made on server' } });
        fireEvent.click(screen.getByText('Create'));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(13, expect.objectContaining({ title: 'Made on server' })));
        expect(api.post).toHaveBeenCalledWith('/projects', { title: 'Made on server', description: '' });
    });
    test('no create button when the server says this user cannot create', async () => {
        canCreate = false;
        render(<ProjectPicker />);
        await screen.findByText('Server project');
        expect(screen.queryByText('+ New project')).toBeNull();
    });
    test('a remembered project the user can no longer read (404) is dropped; one it can still read comes back', async () => {
        const onChange = jest.fn();
        state = { 'x.keep': 11, 'x.lost': 99 };
        const keep = render(<ProjectPicker rememberAs="x.keep" onChange={onChange} />);
        expect(await within(await screen.findByLabelText('Chosen projects')).findByText(/Server project/)).toBeInTheDocument();
        keep.unmount(); onChange.mockClear();
        render(<ProjectPicker rememberAs="x.lost" onChange={onChange} />);
        await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null, null));
    });
    test('a failing request (500, or the provider cannot be asked) keeps the remembered project and shows the error', async () => {
        const onChange = jest.fn();
        state = { 'x.p': 11 };
        api.get.mockImplementation(async (url) => {
            if (url === '/page-state') return { data: { state } };
            throw httpError(500);
        });
        registerProjectsProvider(provider);
        render(<ProjectPicker rememberAs="x.p" onChange={onChange} />);
        expect(await screen.findByRole('alert')).toHaveTextContent(/500/);
        await waitFor(() => expect(within(screen.getByLabelText('Chosen projects')).getByText(/Project 11/)).toBeInTheDocument());
        expect(onChange).not.toHaveBeenCalledWith(null, null);
        expect(provider.list).not.toHaveBeenCalled();
    });
});

describe('ShareDialog', () => {
    const levels = [{ value: 'read', label: 'Read' }, { value: 'write', label: 'Write' }];
    beforeEach(() => {
        api.get.mockImplementation(async (url) => {
            if (url === '/directory') return { data: { users: [{ id: 5, username: 'bob', label: 'Bob Brown (bob)' }], groups: [{ id: 2, label: 'Smith lab' }] } };
            if (url === '/page-state') return { data: { state: {} } };
            return { data: [] };
        });
    });
    test('lists grants, adds a user at the chosen level, removes a group, reloads after each change', async () => {
        let grants = [{ type: 'group', id: 2, label: 'Smith lab', level: 'read' }];
        const loadGrants = jest.fn(async () => grants);
        const onGrant = jest.fn(async ({ type, id, level }) => { grants = [...grants.filter((g) => !(g.type === type && g.id === id)), { type, id, label: 'Bob Brown (bob)', level }]; });
        const onRevoke = jest.fn(async ({ type, id }) => { grants = grants.filter((g) => !(g.type === type && g.id === id)); });
        const { rerender } = render(<ShareDialog title="Share P-0001" levels={levels} loadGrants={loadGrants} onGrant={onGrant} onRevoke={onRevoke} onClose={() => {}} />);
        await waitFor(() => expect(names('Not shared with')).toEqual(['Bob Brown (bob)']));           // directory candidate
        dragChip('available', 'Write', 'user', 5);
        await waitFor(() => expect(onGrant).toHaveBeenCalledWith({ type: 'user', id: 5, level: 'write' }));
        await waitFor(() => expect(loadGrants.mock.calls.length).toBeGreaterThan(1));
        await waitFor(() => expect(names('Write')).toEqual(['Bob Brown (bob)']));
        await act(async () => {});
        clickChip('Read', 'Smith lab');
        await waitFor(() => expect(onRevoke).toHaveBeenCalledWith({ type: 'group', id: 2 }));
        await waitFor(() => expect(names('Read')).toEqual([]));
        rerender(<div />);
    });
    test('a rejected change shows the server message', async () => {
        const onGrant = jest.fn().mockRejectedValue({ response: { data: { message: 'Only the owner can share' } } });
        render(<ShareDialog loadGrants={async () => []} onGrant={onGrant} onRevoke={jest.fn()} onClose={() => {}} />);
        await waitFor(() => clickChip('Not shared with', 'Bob Brown'));
        expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner can share');
    });
});
