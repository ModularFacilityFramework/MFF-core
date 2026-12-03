/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// The project layer of a module page: the project is a picker (Project template first in its list, read-only marked),
// the choice kept per user across leaving, reloading and a project that disappears, "+ New project" only when allowed,
// and the lock for someone who has no project to work in (banner, request, greyed tasks).
import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import '@testing-library/jest-dom';
import api from './api/client';
import ProjectTabs, { defaultProject, sortProjectTabs } from './components/ProjectTabs';
import ProjectTask from './components/ProjectTask';
import { __resetProjectStatusForTests, notifyProjectsChanged, projectTaskReason } from './projectsClient';
import { __resetProjectsProviderForTests } from './projectsProvider';
import { __resetPageStateForTests, getPageState, setPageState } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
let mockUserData;
jest.mock('./context/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: true, accessToken: 't', userData: mockUserData }) }));

const P = (id, over = {}) => ({ id, number: `P-000${id}`, title: `Project ${id}`, owner_label: 'Ann', access: 'write', can_write: true, can_manage: false, archived: false, is_template: false, ...over });
const TEMPLATE = P(1, { title: 'Project template', is_template: true, can_write: false, access: 'read' });

let projects;       // what 'mine' answers
let sharedProjects; // what 'shared' answers
let others;         // only an administrator's 'all', and get()
let status;
let requests;
let serverAvailable;
let getFailure;
let created;
const httpError = (code, message) => Object.assign(new Error(String(code)), { response: { status: code, data: { message } } });

const defaults = () => ({
    available: true, module_id: 'science', can_create: true, has_writable_project: true, can_request: true,
    is_approver: false, pending_request: null, request_link: '/dashboard?tab=science', can_open_owner: false
});

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    __resetProjectStatusForTests();
    __resetProjectsProviderForTests();
    mockUserData = { user: { id: 7 }, roles: [{ role: 'facility_user' }] };
    projects = [P(4, { item_counts: { abcfold: 3, cryoem: 9 } }), P(2), P(6, { archived: true, title: 'Old work' })];
    sharedProjects = [TEMPLATE, P(3, { can_write: false, access: 'read', owner_label: 'Bo' })];
    others = [P(8, { title: 'Somebody else', owner_label: 'Cy' })];
    status = defaults();
    requests = [];
    serverAvailable = true;
    getFailure = null;
    created = P(9, { title: 'Brand new' });
    api.get.mockImplementation(async (url, config) => {
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/projects/provider') {
            if (!serverAvailable) return { data: { available: false } };
            return { data: { available: true, module_id: 'science', can_create: status.can_create } };
        }
        if (url === '/projects/status') return { data: status };
        if (url === '/projects/requests') return { data: requests };
        if (url === '/projects') {
            const { scope } = config.params;
            if (scope === 'all') return { data: [...projects, ...sharedProjects, ...others] };
            return { data: scope === 'mine' ? projects : sharedProjects };
        }
        const one = url.match(/^\/projects\/([^/]+)$/);
        if (one) {
            if (getFailure) throw httpError(getFailure, 'broken');
            const found = [...projects, ...sharedProjects, ...others].find((p) => String(p.id) === one[1]);
            if (!found) throw httpError(404, 'Not found');
            return { data: found };
        }
        return { data: [] };
    });
    api.post.mockImplementation(async (url, body) => {
        if (url === '/projects') { projects = [...projects, created]; return { data: created }; }
        if (url === '/projects/requests') {
            requests = [{ id: 1, title: body.title, status: 'pending' }];
            status = { ...status, pending_request: { id: 1, title: body.title } };
            return { data: requests[0] };
        }
        if (/cancel$/.test(url)) { requests = []; status = { ...status, pending_request: null }; return { data: { cancelled: true } }; }
        return { data: {} };
    });
    api.put.mockResolvedValue({ data: {} });
});

let last; // the selection the content was last given
function Content({ selection }) {
    last = selection;
    return (
        <>
            <div data-testid="shown">{selection.ready ? `project:${selection.projectId}` : 'not ready'}</div>
            <ProjectTask selection={selection}><button type="button">Add a job</button></ProjectTask>
            <ProjectTask selection={selection} need="any"><button type="button">Own settings</button></ProjectTask>
        </>
    );
}
function Where() {
    const location = useLocation();
    return <div data-testid="where">{location.pathname + location.search}</div>;
}
const page = (props = {}) => (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes>
            <Route path="*" element={<><Where /><ProjectTabs rememberAs="abcfold.jobs" moduleId="abcfold" {...props}>{(s) => <Content selection={s} />}</ProjectTabs></>} />
        </Routes>
    </MemoryRouter>
);
// The picker: a button named "Project" whose title is the project shown; its list opens under it.
const picker = () => screen.getByRole('button', { name: 'Project' });
const selected = () => picker().getAttribute('title');
const menu = () => screen.getByTestId('project-menu');
const openMenu = () => { if (!screen.queryByTestId('project-menu')) fireEvent.click(picker()); return menu(); };
const menuLabels = () => within(within(openMenu()).getByRole('list', { name: 'Projects' })).getAllByRole('listitem').map((li) => li.querySelector('span').textContent);
const shown = async (id) => waitFor(() => expect(screen.getByTestId('shown')).toHaveTextContent(`project:${id}`));
// choose a project from the picker's list (opens it first)
const tab = (title) => ({ title });
const pick = ({ title }) => fireEvent.click(within(openMenu()).getByText(new RegExp(title)));
const open = async (props) => {
    const view = render(page(props));
    await waitFor(() => expect(screen.getByTestId('shown').textContent).toMatch(/^project:/));
    return view;
};
// leaving the page, or a browser reload (all memory gone, only the browser copy of the page state left)
const reload = (view, props) => { view.unmount(); __resetPageStateForTests(); __resetProjectStatusForTests(); return render(page(props)); };

describe('ordering and the default', () => {
    test('the template first, then by number, naturally', () => {
        expect(sortProjectTabs([P(1, { number: 'P-10' }), P(2, { number: 'P-9' }), TEMPLATE]).map((p) => p.number)).toEqual(['P-0001', 'P-9', 'P-10']);
    });
    test('used last and writable, else the first writable one, else the template, else the first', () => {
        const readOnly = P(3, { can_write: false });
        expect(defaultProject([TEMPLATE, P(2), P(4)], [4]).id).toBe(4);
        expect(defaultProject([TEMPLATE, readOnly, P(4)], [3, 1, 99]).id).toBe(4);
        expect(defaultProject([readOnly, TEMPLATE], []).id).toBe(1);
        expect(defaultProject([readOnly], undefined).id).toBe(3);
        expect(defaultProject([], [])).toBeNull();
    });
});

describe('ProjectTabs', () => {
    test('a personal ALL place shows its title only, without its number', async () => {
        projects = [TEMPLATE, P(2, { title: 'ALL', is_personal: true }), P(4)];
        await open();
        expect(menuLabels()).toEqual(['Project template', 'ALL', 'P-0003 Project 3', 'P-0004 Project 4']);
        expect(selected()).toBe('ALL');
    });

    test('the list has the template first, read-only marked, this module\'s count; archived projects are under Archived', async () => {
        await open();
        expect(menuLabels()).toEqual(['Project template', 'P-0002 Project 2', 'P-0003 Project 3', 'P-0004 Project 4']);
        expect(within(menu()).getAllByText('read-only')).toHaveLength(2);
        expect(within(menu()).getByTitle('3 in this module')).toHaveTextContent('3');
        expect(within(within(menu()).getByRole('list', { name: 'Archived' })).getByText('P-0006 Old work')).toBeInTheDocument();
        expect(selected()).toBe('P-0002 Project 2');
        expect(last).toMatchObject({ ready: true, available: true, projectId: 2, canWrite: true, canCreate: true, reason: null, isTemplate: false, isArchived: false, locked: false, hasWritableProject: true });
        expect(last.project).toMatchObject({ number: 'P-0002', title: 'Project 2' });
        expect(screen.getByText('Add a job')).toBeEnabled();
    });

    test('onChange: never while loading, once for the shown project, again on a click', async () => {
        const onChange = jest.fn();
        render(page({ onChange }));
        expect(screen.getByTestId('shown')).toHaveTextContent('not ready');
        expect(onChange).not.toHaveBeenCalled();
        await shown(2);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(2, expect.objectContaining({ ready: true, canCreate: true }));
        pick(tab('Project 4'));
        await shown(4);
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    test('read-only and template projects show their content with creating off', async () => {
        await open();
        pick(tab('Project 3'));
        await shown(3);
        expect(last).toMatchObject({ canWrite: false, canCreate: false });
        expect(screen.getByText('Add a job')).toBeDisabled();
        expect(screen.getByText('Own settings')).toBeEnabled();
        expect(screen.getByText('Read-only for you: you need write access')).toBeInTheDocument();
        pick(tab('Project template'));
        await shown(1);
        expect(last).toMatchObject({ isTemplate: true, canCreate: false });
        expect(screen.getByText(/Project template only holds older work/)).toBeInTheDocument();
    });

    test('even a template the person can write to takes no new items', async () => {
        sharedProjects = [{ ...TEMPLATE, can_write: true, access: 'owner' }];
        setPageState('abcfold.jobs.selected', 1);
        await open();
        expect(last).toMatchObject({ projectId: 1, canWrite: true, canCreate: false });
    });

    test('the chosen tab survives leaving the page and a reload, per page', async () => {
        const view = await open();
        pick(tab('Project 4'));
        await shown(4);
        expect(getPageState('abcfold.jobs.selected')).toBe(4);
        reload(view);
        await shown(4);
        expect(selected()).toMatch(/Project 4/);
    });

    test('the picker shows the project chosen, and nothing else of the list until it is opened', async () => {
        await open();
        expect(screen.queryByTestId('project-menu')).toBeNull();
        expect(selected()).toBe('P-0002 Project 2');
    });

    test('showing a default saves nothing, and it does not move when another page uses another project', async () => {
        await open();
        expect(getPageState('abcfold.jobs.selected')).toBeUndefined();
        act(() => setPageState('core.projectPicker.recent', [4]));
        expect(selected()).toBe('P-0002 Project 2');
    });

    test('a remembered project that is gone falls back quietly and is not forgotten', async () => {
        setPageState('abcfold.jobs.selected', 77);
        await open();
        await shown(2);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(getPageState('abcfold.jobs.selected')).toBe(77);
    });

    test('when asking for the remembered project merely fails, the choice is kept and nothing else is shown', async () => {
        setPageState('abcfold.jobs.selected', 8);
        getFailure = 500;
        render(page());
        expect(await screen.findByRole('alert')).toHaveTextContent('server answered 500');
        expect(screen.getByTestId('shown')).toHaveTextContent('not ready');
        expect(selected()).toBe('Projects');   // nothing chosen while the remembered project cannot be asked for
        expect(getPageState('abcfold.jobs.selected')).toBe(8);
        getFailure = null;
        fireEvent.click(screen.getByText('Try again'));
        await shown(8);
        expect(selected()).toMatch(/Somebody else/);
    });

    test('when the list cannot be loaded: an error, nothing chosen, nothing overwritten, and Try again works', async () => {
        setPageState('abcfold.jobs.selected', 4);
        const real = api.get.getMockImplementation();
        api.get.mockImplementation(async (url, config) => { if (url === '/projects') throw httpError(503); return real(url, config); });
        render(page());
        expect(await screen.findByRole('alert')).toHaveTextContent('server answered 503');
        expect(last).toMatchObject({ ready: false, projectId: null, canCreate: false });
        expect(last.error).toMatch(/503/);
        api.get.mockImplementation(real);
        fireEvent.click(screen.getByText('Try again'));
        await shown(4);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    test('value controls the project; a choice asks the parent; null is the same as no value', async () => {
        const onChange = jest.fn();
        const view = await open({ value: 4, onChange });
        expect(selected()).toMatch(/Project 4/);
        pick(tab('Project 3'));
        expect(onChange).toHaveBeenLastCalledWith(3, expect.objectContaining({ projectId: 3, canCreate: false }));
        expect(selected()).toMatch(/Project 4/);
        view.unmount();
        __resetPageStateForTests();
        setPageState('abcfold.jobs.selected', 4);
        const onChange2 = jest.fn();
        await open({ value: null, onChange: onChange2 });
        expect(selected()).toMatch(/Project 4/);
        expect(onChange2).toHaveBeenCalledWith(4, expect.anything());
    });

    test('the list: search, and an archived project can be opened and takes no new items', async () => {
        const view = await open();
        fireEvent.click(picker());
        fireEvent.change(within(menu()).getByLabelText('Search projects'), { target: { value: 'old' } });
        expect(within(menu()).queryByText('P-0002 Project 2')).toBeNull();
        fireEvent.click(within(menu()).getByText('P-0006 Old work'));
        await shown(6);
        expect(selected()).toMatch(/Old work/);
        expect(within(picker()).getByText('archived')).toBeInTheDocument();
        expect(last).toMatchObject({ isArchived: true, canCreate: false, reason: 'This project is archived' });
        reload(view);
        await shown(6);
        fireEvent.click(picker());
        expect(screen.getByLabelText('Search projects')).toHaveValue('old');
        expect(api.get.mock.calls.some(([url, c]) => url === '/projects' && c.params.scope === 'all')).toBe(false);
    });

    test('an administrator can open any project from the menu, and it is kept', async () => {
        mockUserData = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
        const view = await open();
        fireEvent.click(picker());
        fireEvent.click(await screen.findByText('P-0008 Somebody else'));
        await shown(8);
        reload(view);
        await shown(8);
        expect(selected()).toMatch(/Somebody else/);
    });

    test('losing the chosen project while the page is open moves to another one', async () => {
        setPageState('abcfold.jobs.selected', 4);
        await open();
        projects = [P(2)];
        act(() => notifyProjectsChanged());
        await shown(2);
        expect(menuLabels()).not.toContain('P-0004 Project 4');
    });

    test('+ New project creates, selects it and keeps it; the draft survives a reload', async () => {
        const view = await open();
        fireEvent.click(picker());
        fireEvent.click(screen.getByText('+ New project'));
        fireEvent.change(screen.getByLabelText('New project title'), { target: { value: 'Brand new' } });
        reload(view);
        await waitFor(() => expect(screen.getByLabelText('New project title')).toHaveValue('Brand new'));
        fireEvent.click(screen.getByText('Create'));
        await shown(9);
        expect(api.post).toHaveBeenCalledWith('/projects', { title: 'Brand new', description: '' });
        expect(selected()).toMatch(/Brand new/);
        expect(getPageState('abcfold.jobs.selected')).toBe(9);
        expect(screen.queryByLabelText('New project title')).toBeNull();
    });

    test('no "+ New project" for someone who may not create', async () => {
        status = { ...defaults(), can_create: false };
        await open();
        openMenu();
        expect(screen.queryByText('+ New project')).toBeNull();
    });

    test('with no module providing projects it says so, and the content is told', async () => {
        serverAvailable = false;
        status = { ...defaults(), available: false, has_writable_project: null };
        render(page());
        expect(await screen.findByText(/module that provides them is not installed/)).toBeInTheDocument();
        await waitFor(() => expect(last.ready).toBe(true));
        expect(last).toMatchObject({ available: false, projectId: null, canCreate: false, locked: false });
    });

    test.each([[true], [false]])('it is one box, so a standalone page does not set its parts side by side (provider: %s)', async (there) => {
        serverAvailable = there;
        if (!there) status = { ...defaults(), available: false, has_writable_project: null };
        const { container } = render(
            <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
                <ProjectTabs rememberAs="abcfold.jobs"><p>first part</p><p>second part</p></ProjectTabs>
            </MemoryRouter>
        );
        if (there) await screen.findByRole('button', { name: 'Project' });
        else await screen.findByText(/module that provides them is not installed/);
        expect(container.childElementCount).toBe(1);
        expect(container.firstChild).toHaveStyle({ flex: '1 1 auto', minWidth: '0' });
        expect(container.firstChild).toHaveTextContent('second part');
    });
});

describe('without a project to work in', () => {
    beforeEach(() => {
        projects = [];
        sharedProjects = [TEMPLATE, P(3, { can_write: false, access: 'read' })];
        status = { ...defaults(), can_create: false, has_writable_project: false };
    });

    test('everything is locked, reading still works, and the banner says what to do', async () => {
        await open();
        const banner = screen.getByTestId('project-locked');
        expect(banner).toHaveTextContent('You need a project first');
        expect(screen.getByText('Add a job')).toBeDisabled();
        expect(screen.getByText('Own settings')).toBeDisabled();
        expect(screen.getAllByText('You need a project first').length).toBeGreaterThan(1);
        expect(last).toMatchObject({ locked: true, hasWritableProject: false, canCreate: false, projectId: 1 });
        pick(tab('Project 3'));
        await shown(3);
        expect(screen.queryByText('+ New project')).toBeNull();
    });

    test('with access to the owner module the button goes to its request page', async () => {
        status = { ...status, can_open_owner: true };
        await open();
        fireEvent.click(screen.getByText('Request a project'));
        expect(screen.getByTestId('where')).toHaveTextContent('/dashboard?tab=science');
    });

    test('without it, core\'s own form sends the request; the draft and the open form survive a reload', async () => {
        const view = await open();
        fireEvent.click(screen.getByText('Request a project'));
        fireEvent.change(await screen.findByLabelText('Requested project title'), { target: { value: 'My kinase' } });
        reload(view);
        await waitFor(() => expect(screen.getByLabelText('Requested project title')).toHaveValue('My kinase'));
        fireEvent.click(screen.getByText('Send request'));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/projects/requests', { title: 'My kinase', description: '' }));
        expect(await screen.findByText('Your request "My kinase" is waiting for approval.')).toBeInTheDocument();
        expect(screen.queryByLabelText('Requested project title')).toBeNull();
        fireEvent.click(await screen.findByText('Cancel request'));
        await waitFor(() => expect(screen.getByLabelText('Requested project title')).toHaveValue(''));
    });

    test('where requests are not possible it says whom to ask', async () => {
        status = { ...status, can_request: false };
        await open();
        expect(screen.getByTestId('project-locked')).toHaveTextContent(/Ask an administrator/);
        expect(screen.queryByText('Request a project')).toBeNull();
    });

    test('getting a project unlocks without a reload', async () => {
        await open();
        projects = [P(2)];
        status = defaults();
        act(() => notifyProjectsChanged());
        await waitFor(() => expect(screen.queryByTestId('project-locked')).toBeNull());
        await waitFor(() => expect(last.hasWritableProject).toBe(true));
    });

    test('when it cannot be told, nothing is locked', async () => {
        status = { ...defaults(), has_writable_project: null };
        await open();
        expect(screen.queryByTestId('project-locked')).toBeNull();
        expect(last.locked).toBe(false);
    });
});

test('projectTaskReason: loading blocks, and "any" only needs a project', () => {
    expect(projectTaskReason(undefined)).toBe('Loading projects...');
    expect(projectTaskReason({ ready: false })).toBe('Loading projects...');
    const base = { ready: true, available: true, locked: false, project: null };
    expect(projectTaskReason(base)).toBe('Choose a project');
    expect(projectTaskReason(base, 'any')).toBeNull();
    expect(projectTaskReason({ ...base, available: false })).toBe('Projects are not available here');
});
