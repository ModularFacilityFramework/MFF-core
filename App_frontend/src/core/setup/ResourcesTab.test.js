// Users & Groups -> Resources: what a row shows, what one tick sends, and that the choices are remembered.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import ResourcesTab from './ResourcesTab';
import UserTab from './UserTab';
import api from '../api/client';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn() } }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));
jest.mock('./UsersManagement', () => () => <div>users page</div>);

const modules = [
    { id: 'bench', label: 'Bench', private: false, accessLevels: true, pages: [{ key: 'setup', label: 'Bench setup', admin: true }] },
    { id: 'diary', label: 'Diary', private: true, accessLevels: false, pages: [] }
];
const user = (id, name, extra = {}) => ({
    kind: 'user', id, name, username: name.toLowerCase().split(' ')[0], group: 'Blue lab', roles: ['member'], active: true, fixedBy: [],
    modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] }, login: { enabled: true, pending: false }, ...extra
});
const users = [
    user(1, 'Ada Boss', { roles: ['administrator'], fixedBy: ['administrator'] }),
    user(2, 'Ben Own', { modules: { bench: { own: true, from: [] } } }),
    user(3, 'Cleo Group', { modules: { bench: { own: false, from: ['group Blue lab'] } }, storage: { own: false, from: ['role member'] } }),
    user(4, 'Dan Record', { login: { enabled: false, pending: false } })
];
const lists = {
    users,
    groups: [{ kind: 'group', id: 9, name: 'Blue lab', members: 3, fixedBy: [], modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] } }],
    roles: [{ kind: 'role', id: 5, name: 'member', members: 3, fixedBy: [], modules: { bench: { own: false, from: [] } }, storage: { own: false, from: [] },
        appPages: [{ name: 'Tags', open: true }, { name: 'Users Management', open: false }] }]
};
const pagesAnswer = { moduleId: 'bench', accessLevels: true, hasModule: true, fixed: false,
    pages: [{ key: 'setup', label: 'Bench setup', admin: true, own: null, level: 'none', from: 'everyone with the module' }] };

let linux, candidate, jobs;
const withAccounts = () => ({
    available: true, checking: false, wishedBy: { 3: ['group Blue lab'] }, grants: { groups: [9], roles: [] },
    settings: { homeBase: '/home', orgGroup: null, managedGroups: [], protected: [] },
    canApply: true, testPassed: false, signInTested: false, pending: { changes: [], blocked: [], hash: '' },
    signInTicks: [], signInFrom: {}, signInReport: [],
    machines: [{ id: '1', name: 'main', role: 'mff', state: 'ready', reason: null, error: null, accounts: 2, checkedAt: '2026-12-08T09:30:00', mode: 'off', testMachine: false, helperApplies: true, wantedVersion: 1, signIn: 'report' }],
    accounts: [
        { id: 70, userId: 2, name: 'ben', uid: 40001, group: 'staff', gid: 5000, kind: 'university', wanted: true, takenOver: true,
            status: { state: 'change', details: [{ machine: 'main', result: 'change', actions: ['make-home'] }] } },
        { id: 71, userId: null, name: 'robot', uid: 1100000, group: 'robot', gid: 1100000, kind: 'service', wanted: true, takenOver: false,
            status: { state: 'ready', details: [{ machine: 'main', result: 'ready' }] } }
    ]
});

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    window.confirm = jest.fn(() => true);
    linux = { available: false };
    jobs = { available: false };
    api.get.mockImplementation((url, config) => {
        if (url === '/resources/jobs') return Promise.resolve({ data: jobs });
        if (url === '/resources/linux') return Promise.resolve({ data: linux });
        if (url === '/resources/linux/candidate') return Promise.resolve({ data: candidate });
        return Promise.resolve({
            data: url === '/resources/pages' ? pagesAnswer : { list: config.params.list, modules, rows: lists[config.params.list], self: 1 }
        });
    });
    api.post.mockResolvedValue({ data: { success: true } });
    api.put.mockResolvedValue({ data: { success: true, message: 'Done.' } });
    api.patch.mockResolvedValue({ data: { success: true } });
});

const box = (name) => screen.getByRole('checkbox', { name });

test('shows what each person has and where it comes from', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ada Boss');
    expect(box('Bench for Ada Boss').checked).toBe(true);
    expect(box('Bench for Ada Boss').disabled).toBe(true);
    expect(box('Bench for Ben Own').checked).toBe(true);
    expect(box('Bench for Ben Own').disabled).toBe(false);
    expect(box('Bench for Cleo Group').disabled).toBe(true);
    expect(screen.getByText('from group Blue lab')).toBeTruthy();
    expect(box('Server storage for Cleo Group').checked).toBe(true);
    expect(screen.getByText('from role member')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Diary for Ben Own' })).toBeNull();   // private: not set here
    expect(box('Sign-in for Ada Boss').disabled).toBe(true);                            // one's own
    expect(box('Sign-in for Dan Record').checked).toBe(false);
});

test('a change that got no answer is not called unsaved: the web server gives up before a slow machine does', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ada Boss');
    api.patch.mockRejectedValueOnce({ response: { status: 504, data: '<html>gateway</html>' } });
    fireEvent.click(box('Bench for Dan Record'));
    expect((await screen.findByRole('alert')).textContent).toContain('it is not known whether the change was made');
    api.patch.mockRejectedValueOnce({ response: { status: 409, data: {} } });
    fireEvent.click(box('Bench for Dan Record'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The change was not saved.'));
});

test('one tick changes one grant and reads the list again', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(box('Bench for Ben Own'));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/modules-management/grants',
        { keepOthers: true, changes: [{ moduleId: 'bench', subjectType: 'user', subjectId: 2, level: null }] }, { __realToken: true }));
    await waitFor(() => expect(api.get.mock.calls.filter(([url]) => url === '/resources')).toHaveLength(2));
});

test('acts at once, asking only before sign-in is stopped (the password is deleted)', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Dan Record');
    fireEvent.click(box('Sign-in for Dan Record'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/users/4/login', { enabled: true }, { __realToken: true }));
    await screen.findByText('Done.');
    await waitFor(() => expect(box('Sign-in for Ben Own').disabled).toBe(false));
    expect(window.confirm).not.toHaveBeenCalled();
    window.confirm.mockReturnValueOnce(false);
    fireEvent.click(box('Sign-in for Ben Own'));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('deleted'));
    expect(api.put).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Groups' }));
    await screen.findByRole('checkbox', { name: 'Server storage for Blue lab' });
    fireEvent.click(box('Server storage for Blue lab'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/storage', { kind: 'group', id: 9, enabled: true }, { __realToken: true }));
});

test('the pages of a module can be set none, look only or change', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    const select = await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Not set here', 'None', 'Look only', 'Change']);
    fireEvent.change(select, { target: { value: 'read' } });
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/modules-management/grants',
        { keepOthers: true, changes: [{ moduleId: 'bench', pageKey: 'setup', subjectType: 'user', subjectId: 2, level: 'read' }] }, { __realToken: true }));
});

test('the app\'s own pages show on the role rows', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.click(screen.getByRole('button', { name: 'Roles' }));
    fireEvent.click(await screen.findByRole('button', { name: 'App pages of member' }));
    const dialog = screen.getByRole('dialog', { name: 'App pages of member' });
    expect(within(dialog).getByText('Tags: open')).toBeTruthy();
    expect(within(dialog).getByText('Users Management: not open')).toBeTruthy();
});

test('list, search, sorting and the open pages are still there after leaving and coming back', async () => {
    const view = render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search users' }), { target: { value: 'own' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Name, descending' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    view.unmount();

    render(<ResourcesTab />);
    await screen.findByRole('combobox', { name: 'Bench setup for Ben Own' });
    expect(screen.getByRole('dialog', { name: 'Pages of Bench: Ben Own' })).toBeTruthy();     // still open, over the page
    expect(screen.getByRole('searchbox', { name: 'Search users' }).value).toBe('own');
    expect(screen.queryByText('Cleo Group')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sort by Name, descending' }).getAttribute('aria-pressed')).toBe('true');
});

test('the search box above the list filters as you type, says when nothing matches, and each list keeps its own text', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    const box = screen.getByRole('searchbox', { name: 'Search users' });
    fireEvent.change(box, { target: { value: 'blue' } });                  // the group column
    expect(screen.getByText('Ada Boss')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'dan rec' } });               // words in any order, in the name
    expect(screen.queryByText('Ada Boss')).toBeNull();
    expect(screen.getByText('Dan Record')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No users match.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Groups' }));
    await screen.findByRole('checkbox', { name: 'Server storage for Blue lab' });
    expect(screen.getByRole('searchbox', { name: 'Search groups' }).value).toBe('');
});

test('what a row opens is a dialog over the page: Escape and the x close it, the list is not pushed down', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    const rowsBefore = screen.getAllByRole('row').length;
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pages of Bench: Ben Own' });
    expect(within(dialog).getByRole('combobox', { name: 'Bench setup for Ben Own' })).toBeTruthy();
    expect(screen.getAllByRole('row').length - within(dialog).getAllByRole('row').length).toBe(rowsBefore);   // no row was added to the list
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pages of Bench for Ben Own' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
});

test('only developer and administrator get the Resources tab', async () => {
    const { unmount } = render(<UserTab userData={{ roles: [{ role: 'facility_manager' }] }} />);
    expect(screen.queryByText('Resources')).toBeNull();
    unmount();
    render(<UserTab userData={{ roles: [{ role: 'administrator' }] }} />);
    fireEvent.click(screen.getByText('Resources'));
    expect(await screen.findByText('Ben Own')).toBeTruthy();
});

test('without a module that manages machines there is no Linux column or service list', async () => {
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    expect(screen.queryByRole('checkbox', { name: 'Linux account for Ben Own' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Service accounts' })).toBeNull();
});

test('shows each Linux account, what the servers would change, and who is still to be added', async () => {
    linux = withAccounts();
    render(<ResourcesTab />);
    await screen.findByText('Ben Own');
    await screen.findByRole('checkbox', { name: 'Linux account for Ben Own' });
    expect(box('Linux account for Ben Own').checked).toBe(true);
    expect(screen.getByText('to be added: group Blue lab')).toBeTruthy();
    expect(screen.getByText('compared')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Linux account details of Ben Own' }));
    expect(screen.getByText('main: to be done: would make the home folder')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Machines and settings' }));
    expect(screen.getByText('08/12/2026 09:30')).toBeTruthy();
});

test('ticking someone with no account looks first; an existing account is taken over only by its button', async () => {
    linux = withAccounts();
    candidate = { name: 'cleo', found: [{ machine: 'main', uid: 40002, gid: 5000, group: 'staff', fullName: 'C. Group' }], problems: [], machinesRead: 1 };
    render(<ResourcesTab />);
    await screen.findByRole('checkbox', { name: 'Linux account for Cleo Group' });
    fireEvent.click(box('Linux account for Cleo Group'));
    expect(await screen.findByText('main: number 40002, group staff, full name "C. Group"')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/resources/linux/accounts',
        { userId: 3, kind: 'university', takeOver: true }, { __realToken: true }));
});

test('the service accounts list is its own list and is remembered', async () => {
    linux = withAccounts();
    const view = render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Service accounts' }));
    expect(await screen.findByText('robot')).toBeTruthy();
    view.unmount();
    render(<ResourcesTab />);
    expect(await screen.findByText('robot')).toBeTruthy();
});

test('changes wait for their button, and no popup asks again', async () => {
    linux = withAccounts();
    linux.pending = { hash: 'abc', changes: [{ accountId: 70, name: 'ben', machineId: '1', machine: 'main', actions: ['create'], enabled: true }],
        blocked: [{ accountId: 9, name: 'dora', reason: 'main: a conflict' }] };
    render(<ResourcesTab />);
    expect(await screen.findByText('Held back: dora - main: a conflict')).toBeTruthy();
    expect(screen.getByText('create the account')).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Make these changes' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/resources/linux/apply', { expect: 'abc' }, { __realToken: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Machines and settings' }));
    expect(screen.queryByText('May MFF change it')).toBeNull();
    const tick = screen.getByRole('checkbox', { name: 'Test machine main' });
    await waitFor(() => expect(tick.disabled).toBe(false));
    fireEvent.click(tick);
    expect(window.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/machines/1', { testMachine: true }, { __realToken: true }));
});

test('once both tests have passed there is nothing to set per machine but the sign-in rule', async () => {
    linux = { ...withAccounts(), testPassed: true, signInTested: true };
    linux.machines = [{ ...linux.machines[0], mode: 'on' }];
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Machines and settings' }));
    expect(screen.getByRole('combobox', { name: 'Sign-in rule of main' })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Test machine main' })).toBeNull();
    expect(screen.queryByText('Test machine')).toBeNull();
});

test('ticks the workstations one person may sign in to, and shows what comes from a group', async () => {
    linux = withAccounts();
    const desk = (id, name) => ({ ...linux.machines[0], id, name, role: 'workstation', wantedVersion: 2 });
    linux.machines.push(desk('3', 'desk3'), desk('4', 'desk4'));
    linux.signInFrom = { 3: { 4: ['group Blue lab'] } };
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Workstations of Cleo Group' }));
    expect(screen.getByRole('button', { name: 'Workstations of Cleo Group' }).textContent).toBe('1 of 2');
    expect(box('Sign-in to desk4 for Cleo Group').checked).toBe(true);
    expect(box('Sign-in to desk4 for Cleo Group').disabled).toBe(true);
    fireEvent.click(box('Sign-in to desk3 for Cleo Group'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/signin',
        { kind: 'user', id: 3, machineId: '3', enabled: true }, { __realToken: true }));
});

test('a Windows computer is not in the workstation sign-in list: it has its own tab', async () => {
    linux = withAccounts();
    const pc = { ...linux.machines[0], id: '5', name: 'pc1', role: 'workstation', os: 'windows', wantedVersion: 3, mode: 'off' };
    linux.machines.push({ ...linux.machines[0], id: '3', name: 'desk3', role: 'workstation', wantedVersion: 2 }, pc);
    linux.windows = { computers: [{ id: '5', name: 'pc1', state: 'ready', reason: null, boxes: { admins: [], users: [] }, people: [], former: [], notAllowed: [] }] };
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Workstations of Cleo Group' }));
    expect(box('Sign-in to desk3 for Cleo Group')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Sign-in to pc1 for Cleo Group' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Workstations of Cleo Group' }).textContent).toBe('0 of 1');
    expect(screen.queryByText('Windows PCs: changes waiting for your yes')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make these changes on the Windows PCs' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Machines and settings' }));
    expect(screen.getByText('Windows PC')).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: 'Test machine pc1' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Sign-in rule of pc1' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Sign-in rule of main' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Windows computers' })).toBeTruthy();
});

test('enforces a sign-in rule only after a test, and lists what a reporting rule would change', async () => {
    linux = withAccounts();
    linux.machines = [{ ...linux.machines[0], mode: 'on', wantedVersion: 2 },
        { ...linux.machines[0], id: '3', name: 'spare', role: 'workstation', mode: 'test', testMachine: true, wantedVersion: 2 }];
    linux.signInReport = [{ machine: 'main', name: 'ben', allowed: false, reason: null }];
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Machines and settings' }));
    expect(screen.getByText('be refused')).toBeTruthy();
    const rule = (name) => screen.getByRole('combobox', { name: `Sign-in rule of ${name}` });
    expect(within(rule('main')).getByRole('option', { name: /enforce/ }).disabled).toBe(true);
    fireEvent.change(rule('spare'), { target: { value: 'enforce' } });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/machines/3', { signIn: 'enforce' }, { __realToken: true }));
});

test('a person is added to the job system from their panel, after seeing what would be run', async () => {
    jobs = {
        available: true, label: 'Queue', readError: null, choices: { accounts: ['blue', 'green'], groupAccount: {} },
        canDrain: true, drainBehind: false, drained: [], behind: [{ node: 'node1', people: ['ben'], managed: true }],
        wishedBy: { 3: ['group Blue lab'] }, grants: { groups: [], roles: [] },
        people: {
            2: { state: 'ready', jobState: 'ready', recorded: true, wanted: true, account: 'blue', accounts: ['blue'], offered: null },
            3: { state: 'none', jobState: 'not_added', recorded: false, wanted: null, account: null, accounts: [], offered: 'green' }
        }
    };
    api.post.mockResolvedValue({ data: { commands: ['add cleo to green'] } });
    render(<ResourcesTab />);
    await screen.findByRole('checkbox', { name: 'Queue for Cleo Group' });
    expect(screen.getByText('to be added: group Blue lab')).toBeTruthy();
    fireEvent.click(box('Queue for Cleo Group'));
    expect(await screen.findByText('add cleo to green')).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox', { name: 'Queue account for Cleo Group' }).value).toBe('green');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/jobs/users/3', { wanted: true, account: 'green' }, { __realToken: true }));

    await waitFor(() => expect(box('Queue for Ben Own').disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Queue details of Ben Own' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also cancel their running jobs' }));
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/jobs/users/2', { wanted: false, cancelRunning: true }, { __realToken: true }));

    fireEvent.click(screen.getByRole('button', { name: 'Queue servers' }));
    expect(screen.getByText('node1 lacks: ben')).toBeTruthy();
    expect(window.confirm).not.toHaveBeenCalled();
});

test('the add-account form is a dialog: its fields are kept, Cancel drops them, Add closes it', async () => {
    linux = withAccounts();
    candidate = { name: 'cleo', found: [], problems: [], machinesRead: 1 };
    const view = render(<ResourcesTab />);
    await screen.findByRole('checkbox', { name: 'Linux account for Cleo Group' });
    fireEvent.click(box('Linux account for Cleo Group'));
    let form = await screen.findByRole('dialog', { name: 'Linux account of Cleo Group' });
    fireEvent.change(await within(form).findByLabelText('University number'), { target: { value: '40007' } });
    view.unmount();

    render(<ResourcesTab />);                                         // the half-typed form is still there
    form = await screen.findByRole('dialog', { name: 'Linux account of Cleo Group' });
    expect((await within(form).findByLabelText('University number')).value).toBe('40007');
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();

    fireEvent.click(box('Linux account for Cleo Group'));
    form = await screen.findByRole('dialog', { name: 'Linux account of Cleo Group' });
    expect((await within(form).findByLabelText('University number')).value).toBe('');      // the draft was dropped
    fireEvent.keyDown(form, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(box('Linux account for Cleo Group'));
    form = await screen.findByRole('dialog', { name: 'Linux account of Cleo Group' });
    fireEvent.change(await within(form).findByLabelText('University number'), { target: { value: '40008' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/resources/linux/accounts', { userId: 3, kind: 'university', uid: 40008 }, { __realToken: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('service accounts: "Add a service account" is a dialog, an account opens in one, and the list has a search box', async () => {
    linux = withAccounts();
    linux.accounts.push({ id: 72, userId: null, name: 'backup', uid: 1100001, group: 'backup', gid: 1100001, kind: 'service', wanted: true, takenOver: false,
        status: { state: 'ready', details: [{ machine: 'main', result: 'ready' }] } });
    candidate = { name: 'newbot', found: [], problems: [], machinesRead: 1 };
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Service accounts' }));
    await screen.findByText('robot');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search service accounts' }), { target: { value: 'back' } });
    expect(screen.queryByText('robot')).toBeNull();
    expect(screen.getByText('backup')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search service accounts' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No service account matches.')).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search service accounts' }), { target: { value: '' } });

    fireEvent.click(screen.getByRole('button', { name: 'Add a service account' }));
    let form = screen.getByRole('dialog', { name: 'Add a service account' });
    expect(within(form).getByRole('button', { name: 'Look up' }).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('Name of a service account'), { target: { value: 'newbot' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a service account' }));
    form = screen.getByRole('dialog', { name: 'Add a service account' });
    expect(within(form).getByLabelText('Name of a service account').value).toBe('');
    fireEvent.change(within(form).getByLabelText('Name of a service account'), { target: { value: 'newbot' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Look up' }));
    expect(screen.queryByRole('dialog', { name: 'Add a service account' })).toBeNull();
    const account = await screen.findByRole('dialog', { name: 'Linux account of newbot' });
    expect(await within(account).findByRole('button', { name: 'Add' })).toBeTruthy();
    fireEvent.click(within(account).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getAllByRole('button', { name: 'ready' })[0]);
    expect(await screen.findByRole('dialog', { name: /^Linux account of (robot|backup)$/ })).toBeTruthy();
});

test('the Linux settings are read as lines and edited in a dialog: Cancel drops the typing, Save closes it', async () => {
    linux = withAccounts();
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Machines and settings' }));
    expect(screen.getByText('/home')).toBeTruthy();
    expect(screen.queryByLabelText('Home folders are in')).toBeNull();           // no form on the page
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    let form = screen.getByRole('dialog', { name: 'Linux settings' });
    fireEvent.change(within(form).getByLabelText('Home folders are in'), { target: { value: '/data/home' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
    form = screen.getByRole('dialog', { name: 'Linux settings' });
    expect(within(form).getByLabelText('Home folders are in').value).toBe('/home');
    fireEvent.change(within(form).getByLabelText('Home folders are in'), { target: { value: '/data/home' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/linux/settings',
        { homeBase: '/data/home', orgGroup: null, managedGroups: [], protected: [] }, { __realToken: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('the machines and the changes waiting for a yes have a search box (the changes once there are many)', async () => {
    linux = withAccounts();
    linux.machines.push({ ...linux.machines[0], id: '3', name: 'desk3', role: 'workstation', wantedVersion: 2 });
    linux.pending = { hash: 'abc', blocked: [], changes: Array.from({ length: 9 }, (_, i) => ({ accountId: 80 + i, name: `acct${i}`, machineId: '1', machine: 'main', actions: ['create'], enabled: true })) };
    render(<ResourcesTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Machines and settings' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search machines' }), { target: { value: 'desk' } });
    expect(screen.getByText('desk3')).toBeTruthy();
    expect(screen.queryByText("this app's server")).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the changes' }), { target: { value: 'acct4' } });
    expect(screen.getByText('acct4')).toBeTruthy();
    expect(screen.queryByText('acct3')).toBeNull();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the changes' }), { target: { value: 'zzz' } });
    expect(screen.getByText('No change matches.')).toBeTruthy();
});

test('the job system panel is a dialog: Escape drops the account chosen, Add closes it', async () => {
    jobs = {
        available: true, label: 'Queue', readError: null, choices: { accounts: ['blue', 'green'], groupAccount: {} },
        canDrain: true, drainBehind: false, drained: [], behind: [], wishedBy: {}, grants: { groups: [], roles: [] },
        people: { 3: { state: 'none', jobState: 'not_added', recorded: false, wanted: null, account: null, accounts: [], offered: 'green' } }
    };
    api.post.mockResolvedValue({ data: { commands: [] } });
    render(<ResourcesTab />);
    await screen.findByRole('checkbox', { name: 'Queue for Cleo Group' });
    fireEvent.click(box('Queue for Cleo Group'));
    let dialog = await screen.findByRole('dialog', { name: 'Queue: Cleo Group' });
    fireEvent.change(within(dialog).getByRole('combobox', { name: 'Queue account for Cleo Group' }), { target: { value: 'blue' } });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(box('Queue for Cleo Group'));
    dialog = await screen.findByRole('dialog', { name: 'Queue: Cleo Group' });
    expect(within(dialog).getByRole('combobox', { name: 'Queue account for Cleo Group' }).value).toBe('green');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/resources/jobs/users/3', { wanted: true, account: 'green' }, { __realToken: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
