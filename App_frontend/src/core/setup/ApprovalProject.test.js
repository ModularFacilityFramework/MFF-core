/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// Approving a registration offers a project in the same step: a new one, or read/write on existing ones. Also on
// "Approve & merge", a failed project step can be tried again (also after a reload), and the facility setting about
// who may create projects.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement from './UsersManagement';
import { assignmentBody } from './ApprovalProject';
import { __resetPageStateForTests, getPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const base = { first_name: 'New', last_name: 'Person', roles: [], account_type: 'standard', status: 'inactive', registration_pending: 1, last_login: null };
const newbie = { ...base, id: 30, username: 'newbie', email: 'new@x' };
const record = { ...base, id: 12, username: 'rec', first_name: 'Rec', email: 'rec@x', account_type: 'no_login', status: 'active', registration_pending: 0 };
const OPTIONS = [
    { id: 5, number: 'P-0005', title: 'Kinases', owner_label: 'Ann', target_access: 'none' },
    { id: 7, number: 'P-0007', title: 'Ligands', owner_label: 'Bo', target_access: 'read' },
    { id: 9, number: 'P-0009', title: 'Theirs', owner_label: 'Rec', target_access: 'owner' }
];

let users;
let projects; // false: no module provides projects
let assignmentFails;
let approveFails;
let membersMayCreate;
const httpError = (status, message) => Object.assign(new Error(String(status)), { response: { status, data: { message } } });

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    users = [newbie, record];
    projects = true;
    assignmentFails = null;
    approveFails = null;
    membersMayCreate = true;
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/users/job-positions') return { data: { jobPositions: [] } };
        if (url === '/users/12/project-options' && users.some((u) => u.id === 12 && u.account_type === 'no_login')) throw httpError(400, 'A no-login record cannot have projects');
        if (/\/project-options$/.test(url)) return { data: { success: true, available: projects, projects: projects ? OPTIONS : [] } };
        if (url === '/projects/provider') return { data: { available: projects } };
        if (url === '/projects/settings') return { data: { members_may_create: membersMayCreate } };
        if (/\/merge-candidates$/.test(url)) {
            const r = { id: 12, username: 'rec', first_name: 'Rec', last_name: 'Person', email: 'rec@x', status: 'active', reasons: ['same name'] };
            return { data: { source: { id: 30, first_name: 'New', last_name: 'Person', username: 'newbie', email: 'new@x' }, problem: null, linked_target_id: 12, suggestions: [r], records: [r] } };
        }
        return { data: [] };
    });
    api.post.mockImplementation(async (url, body) => {
        if (/\/approve$/.test(url)) {
            if (approveFails) throw httpError(409, approveFails);
            users = [{ ...newbie, status: 'active', registration_pending: 0 }, record];
            return { data: {} };
        }
        if (/\/merge-preview$/.test(url)) return { data: { plan: { source: { id: 30 }, target: { id: 12 }, changes: [], blockers: [], warnings: [], fields: [], kept: [], moved: [], dropped: [], fingerprint: 'fp' } } };
        if (/\/merge$/.test(url)) { users = [{ ...record, account_type: 'standard' }]; return { data: { success: true, emailed: true, message: 'rec can now log in.' } }; }
        if (/\/project-assignment$/.test(url)) {
            if (assignmentFails) throw httpError(400, assignmentFails);
            return { data: { success: true, created: body.create ? { id: 20, title: body.create.title } : null, granted: body.grants.length } };
        }
        return { data: {} };
    });
    api.put.mockImplementation(async (url, body) => {
        if (url === '/projects/settings') { membersMayCreate = body.members_may_create; return { data: body }; }
        return { data: {} };
    });
});

const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const ui = <UsersManagement userData={admin} />;
const open = async () => { const view = render(ui); await screen.findByText('User Management'); return view; };
const reload = (view) => { view.unmount(); __resetPageStateForTests(); return render(ui); };
const callsTo = (suffix) => api.post.mock.calls.filter(([url]) => url.endsWith(suffix));
const startApproval = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await screen.findByText('Approve New Person');
    await screen.findByTestId('project-assignment');
};
const chooseCreate = (title) => {
    fireEvent.click(screen.getByLabelText('Create a new project for them (they are its owner)'));
    fireEvent.change(screen.getByLabelText('Project title for them'), { target: { value: title } });
};

test('assignmentBody: nothing, a missing title, and only offered projects', () => {
    expect(assignmentBody(null, OPTIONS)).toEqual({ body: null });
    expect(assignmentBody({ createProject: true, title: ' ' }, OPTIONS).problem).toMatch(/title/);
    expect(assignmentBody({ grants: { 5: 'write', 99: 'read', 7: '' } }, OPTIONS)).toEqual({ body: { create: null, grants: [{ project_id: 5, access: 'write' }] } });
    expect(assignmentBody({ createProject: false, title: 'ignored' }, OPTIONS)).toEqual({ body: null });
});

test('create a project and give access in the same step', async () => {
    await open();
    await startApproval();
    expect(callsTo('/approve')).toHaveLength(0);
    chooseCreate('Their project');
    fireEvent.change(screen.getByLabelText('Access to Kinases'), { target: { value: 'write' } });
    fireEvent.change(screen.getByLabelText('Access to Ligands'), { target: { value: 'read' } });
    expect(screen.getByLabelText('Access to Theirs')).toBeDisabled();
    fireEvent.click(screen.getByText('Approve and set up the project'));
    expect(await screen.findByText('New Person is approved. Project "Their project" created for them. Access given to 2 projects.')).toBeInTheDocument();
    expect(callsTo('/users/30/approve')).toHaveLength(1);
    expect(api.post).toHaveBeenCalledWith('/users/30/project-assignment', { create: { title: 'Their project', description: '' }, grants: [{ project_id: 5, access: 'write' }, { project_id: 7, access: 'read' }] });
    const order = api.post.mock.calls.map(([url]) => url);
    expect(order.indexOf('/users/30/approve')).toBeLessThan(order.indexOf('/users/30/project-assignment'));
    expect(getPageState('core.users.approval')).toBeFalsy();
});

test('the project step is optional: approve without one', async () => {
    await open();
    await startApproval();
    expect(screen.queryByText('Approve and set up the project')).toBeNull();
    fireEvent.click(screen.getByText('Approve without a project'));
    expect(await screen.findByText('New Person is approved.')).toBeInTheDocument();
    expect(callsTo('/project-assignment')).toHaveLength(0);
});

test('without projects, or for a facility manager, Approve approves at once as before', async () => {
    projects = false;
    const view = await open();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(callsTo('/users/30/approve')).toHaveLength(1));
    expect(screen.queryByTestId('project-assignment')).toBeNull();
    view.unmount();
    jest.clearAllMocks();
    __resetPageStateForTests();
    projects = true;
    users = [newbie, record];
    render(<UsersManagement userData={{ user: { id: 7, can_list_users: true }, roles: [{ role: 'facility_manager' }] }} />);
    await screen.findByText('User Management');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(callsTo('/users/30/approve')).toHaveLength(1));
    expect(api.get.mock.calls.some(([url]) => url.endsWith('/project-options'))).toBe(false);
});

test('the choice being made survives a reload; Cancel forgets it and approves nothing', async () => {
    const view = await open();
    await startApproval();
    chooseCreate('Half typed');
    fireEvent.change(screen.getByLabelText('Access to Kinases'), { target: { value: 'read' } });
    reload(view);
    expect(await screen.findByLabelText('Project title for them')).toHaveValue('Half typed');
    expect(screen.getByLabelText('Access to Kinases')).toHaveValue('read');
    fireEvent.click(screen.getByText('Cancel'));
    await screen.findByText('User Management');
    expect(callsTo('/approve')).toHaveLength(0);
    expect(getPageState('core.users.approval')).toBeFalsy();
});

test('a refused approval keeps the panel and shows the reason; no project step', async () => {
    approveFails = 'The username is taken: merge instead.';
    await open();
    await startApproval();
    chooseCreate('X');
    fireEvent.click(screen.getByText('Approve and set up the project'));
    expect(await screen.findByRole('alert')).toHaveTextContent('merge instead');
    expect(callsTo('/project-assignment')).toHaveLength(0);
});

test('a failed project step: approved once, the choice kept over a reload, tried again', async () => {
    assignmentFails = 'That project is archived';
    const view = await open();
    await startApproval();
    chooseCreate('Retry me');
    fireEvent.click(screen.getByText('Approve and set up the project'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Approved. The project step failed: That project is archived');
    reload(view);
    expect(await screen.findByText('Give New Person a project')).toBeInTheDocument();
    expect(await screen.findByLabelText('Project title for them')).toHaveValue('Retry me');
    expect(screen.queryByText('Approve without a project')).toBeNull();
    assignmentFails = null;
    fireEvent.click(screen.getByText('Set up the project'));
    expect(await screen.findByText('Project "Retry me" created for them.')).toBeInTheDocument();
    expect(callsTo('/users/30/approve')).toHaveLength(1);
});

test('after a failed project step "Skip" leaves them approved', async () => {
    assignmentFails = 'no';
    await open();
    await startApproval();
    chooseCreate('X');
    fireEvent.click(screen.getByText('Approve and set up the project'));
    fireEvent.click(await screen.findByText('Skip'));
    await screen.findByText('User Management');
    expect(getPageState('core.users.approval')).toBeFalsy();
});

test('a remembered approval of someone settled since is dropped quietly', async () => {
    const view = await open();
    await startApproval();
    users = [{ ...newbie, status: 'active', registration_pending: 0 }, record];
    reload(view);
    await screen.findByText('User Management');
    await waitFor(() => expect(getPageState('core.users.approval')).toBeFalsy());
});

const startMerge = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Approve & merge…/ }));
    await screen.findByTestId('project-assignment');
};
const confirmMerge = () => {
    fireEvent.click(screen.getByLabelText(/I have checked/));
    fireEvent.click(screen.getByRole('button', { name: 'Approve & merge' }));
};

test('Approve & merge offers the same step; the list is asked for the registration, the access goes to the record', async () => {
    await open();
    await startMerge();
    // the real owner of projects refuses a no-login record, which the record still is before the merge
    expect(api.get.mock.calls.some(([url]) => url === '/users/30/project-options')).toBe(true);
    expect(api.get.mock.calls.some(([url]) => url === '/users/12/project-options')).toBe(false);
    fireEvent.change(screen.getByLabelText('Access to Kinases'), { target: { value: 'write' } });
    confirmMerge();
    expect(await screen.findByText('rec can now log in. Access given to 1 project.')).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith('/users/12/project-assignment', { create: null, grants: [{ project_id: 5, access: 'write' }] });
});

test('Approve & merge: a missing title stops before anything; a failed project step is offered again', async () => {
    await open();
    await startMerge();
    fireEvent.click(screen.getByLabelText('Create a new project for them (they are its owner)'));
    confirmMerge();
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a title');
    expect(callsTo('/users/30/merge')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Project title for them'), { target: { value: 'Merged one' } });
    assignmentFails = 'the provider is down';
    expect(screen.getByLabelText(/I have checked/)).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Approve & merge' }));
    expect(await screen.findByText('Give Rec Person a project')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Approved. The project step failed: the provider is down');
    expect(await screen.findByLabelText('Project title for them')).toHaveValue('Merged one');
    assignmentFails = null;
    fireEvent.click(screen.getByText('Set up the project'));
    expect(await screen.findByText('Project "Merged one" created for them.')).toBeInTheDocument();
    expect(callsTo('/users/30/merge')).toHaveLength(1);
});

test('the setting: shown when there are projects, saved, hidden otherwise', async () => {
    const view = await open();
    const box = await screen.findByLabelText('People who already have a project may create more projects');
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(api.put).toHaveBeenCalledWith('/projects/settings', { members_may_create: false });
    view.unmount();
    projects = false;
    await open();
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/projects/provider').length).toBeGreaterThan(1));
    expect(within(document.body).queryByLabelText('People who already have a project may create more projects')).toBeNull();
});
