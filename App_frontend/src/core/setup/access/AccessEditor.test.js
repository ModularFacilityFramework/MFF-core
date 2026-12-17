/* eslint-disable testing-library/no-node-access */
// Saving module/page access from Setup -> Preferences -> Access. Uses the REAL api client with a recording adapter,
// so what is asserted is exactly what would go over the wire - with and without a "view as" preview active.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api, { startViewAs, stopViewAs } from '../../api/client';
import { ACCESS_TOKEN_KEY } from '../../config/storageKeys';
import AccessEditor from './AccessEditor';
import AccessSummary from './AccessSummary';

const ROLES = [{ id: 1, name: 'developer' }, { id: 2, name: 'administrator' }, { id: 3, name: 'facility_staff' }, { id: 4, name: 'facility_user' }];
let seen;
function installAdapter({ patchStatus = 200, users = [], groups = [], roles = [], everyone, accessLevels } = {}) {
    seen = [];
    api.defaults.adapter = async (config) => {
        seen.push({ url: config.url, method: config.method, auth: config.headers.Authorization, data: config.data ? JSON.parse(config.data) : undefined });
        const reply = (data, status = 200) => {
            if (status >= 400) { const err = new Error(`status ${status}`); err.response = { status, data, config }; err.config = config; throw err; }
            return { data, status, statusText: 'OK', headers: {}, config };
        };
        if (config.url === '/auth/view-as') return reply({ success: true, accessToken: 'VIEW' });
        if (config.method === 'patch') return reply(patchStatus === 200 ? { success: true, message: 'saved ok' } : { success: false, message: 'Some selected users, groups or roles no longer exist' }, patchStatus);
        if (/\/access$/.test(config.url)) return reply({ success: true, users, groups, roles, allRoles: ROLES, lockedRoles: ['developer', 'administrator'], everyone, accessLevels });
        if (config.url === '/groups') return reply([{ id: 10, group_name: 'Lab A' }]);
        if (config.url === '/users') return reply({ success: true, users: [{ id: 5, status: 'active', first_name: 'Jane', last_name: 'Doe', username: 'jd' }] });
        return reply({});
    };
}
beforeEach(() => { localStorage.setItem(ACCESS_TOKEN_KEY, 'REAL'); installAdapter(); });
afterEach(() => { stopViewAs(); localStorage.clear(); });

// people and groups are added as in sharing
const add = async (name) => {
    const found = await screen.findByText(name);
    fireEvent.click(within(found.closest('li')).getByRole('button', { name: 'Add' }));
};

function mount(props = {}) {
    const onSaved = jest.fn();
    render(<AccessEditor mode="module" moduleId="finance" moduleLabel="Finance" onClose={() => {}} onSaved={onSaved} {...props} />);
    return onSaved;
}

test('module: loads the grants, grant a role + group + user, Save sends the ids and reports success', async () => {
    const onSaved = mount();
    fireEvent.click(await screen.findByText(/facility_staff/));
    await add('Lab A');
    await add(/Jane Doe/);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const patch = seen.find((r) => r.method === 'patch');
    expect(patch.url).toBe('/modules-management/grants');
    expect(patch.data).toEqual({ changes: [
        { moduleId: 'finance', subjectType: 'role', subjectId: 3, level: 'write' },
        { moduleId: 'finance', subjectType: 'group', subjectId: 10, level: 'write' },
        { moduleId: 'finance', subjectType: 'user', subjectId: 5, level: 'write' }
    ] });
    expect(onSaved.mock.calls[0][0]).toBe('saved ok');
});

test('only what was added or taken away is sent: an untouched grant is not re-written, a refusal stays', async () => {
    installAdapter({ users: [{ id: 5, name: 'Jane Doe', level: 'none' }], groups: [{ id: 10, name: 'Lab A', level: 'read' }], roles: [{ id: 3, name: 'facility_staff' }] });
    const onSaved = mount({ mode: 'modulePage', pageKey: 'run', pageLabel: 'Run' });
    fireEvent.click((await screen.findAllByText(/facility_staff/))[0]);   // the chip
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(seen.find((r) => r.method === 'patch').data.changes).toEqual([{ moduleId: 'finance', pageKey: 'run', subjectType: 'role', subjectId: 3, level: null }]);
    expect(onSaved.mock.calls[0][1].groups).toEqual([{ id: 10, name: 'Lab A', level: 'read' }]);
});

test('page: the same, for the page', async () => {
    const onSaved = mount({ mode: 'modulePage', pageKey: 'run', pageLabel: 'Run' });
    fireEvent.click(await screen.findByText(/facility_user/));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(seen.find((r) => r.method === 'patch').data.changes).toEqual([{ moduleId: 'finance', pageKey: 'run', subjectType: 'role', subjectId: 4, level: 'write' }]);
});

test('while previewing as another role, every request - catalog included - and the save still go out as the real developer', async () => {
    await startViewAs({ role: 'facility_user' });
    seen.length = 0;
    const onSaved = mount();
    fireEvent.click(await screen.findByText(/facility_staff/));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(seen.map((r) => r.url)).toEqual(expect.arrayContaining(['/modules-management/finance/access', '/groups', '/users']));
    for (const r of seen) expect(r.auth).toBe('Bearer REAL');
    expect(seen.some((r) => r.method === 'patch')).toBe(true);
});

test('a server refusal is shown on the editor instead of failing silently, and Save can be retried', async () => {
    installAdapter({ patchStatus: 400 });
    const onSaved = mount();
    fireEvent.click(await screen.findByText(/facility_staff/));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    expect(await screen.findByText(/no longer exist/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Save Changes' })).not.toBeDisabled();
});

test('a module with nothing granted says plainly that only developer/administrator can see it', async () => {
    mount();
    expect(await screen.findByText(/Developer\/administrator only: nothing is granted/)).toBeInTheDocument();
    expect(screen.queryByText(/Open to everyone/)).not.toBeInTheDocument();
});

test('developer and administrator are shown fixed: locked in "Has access", never offered, never sent', async () => {
    const onSaved = mount();
    await screen.findByText(/facility_staff/);
    for (const name of ['developer', 'administrator']) {
        const chip = screen.getByText(new RegExp(`🔒 ${name}`));
        expect(chip).toHaveAttribute('title', 'Always has access - this cannot be changed');
        expect(chip).not.toHaveAttribute('draggable');
        fireEvent.click(chip);
        expect(screen.queryByText(new RegExp(`\\+ .*${name}$`))).not.toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(seen.some((r) => r.method === 'patch')).toBe(false);
});

test('the access summary shows the two fixed roles even when nothing is granted', () => {
    render(<AccessSummary granted={undefined} lockedRoles={['developer', 'administrator']} />);
    expect(screen.getByText(/🔒 developer/)).toBeInTheDocument();
    expect(screen.getByText(/🔒 administrator/)).toBeInTheDocument();
    expect(screen.getByText(/Open to everyone/)).toBeInTheDocument();
});

test('page: a level for each one named, and for everyone else, is saved', async () => {
    installAdapter({ users: [{ id: 5, name: 'Jane Doe', level: 'write' }], everyone: { stored: null, now: 'none' }, accessLevels: true });
    const onSaved = mount({ mode: 'modulePage', pageKey: 'run', pageLabel: 'Run' });
    fireEvent.change(await screen.findByRole('combobox', { name: /Level for Jane Doe/ }), { target: { value: 'read' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Everyone else with the module' }), { target: { value: 'write' } });
    expect(screen.getByText(/Everyone else with the module: Change\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(seen.find((r) => r.method === 'patch').data).toEqual({ changes: [
        { moduleId: 'finance', pageKey: 'run', subjectType: 'user', subjectId: 5, level: 'read' },
        { moduleId: 'finance', pageKey: 'run', subjectType: 'everyone', level: 'write' }
    ] });
});

test('page: a module with levels lets everyone look at an ordinary page, and nobody at a setup page', async () => {
    installAdapter({ accessLevels: true });
    mount({ mode: 'modulePage', pageKey: 'run', pageLabel: 'Run' });
    expect(await screen.findByText(/Everyone with the module can look at this page/)).toBeInTheDocument();
});

test('page: a setup page is locked until someone is named', async () => {
    installAdapter({ accessLevels: true });
    mount({ mode: 'modulePage', pageKey: 'setup', pageLabel: 'Setup', adminPage: true });
    await screen.findByRole('combobox', { name: 'Everyone else with the module' });
    expect(screen.getByText(/Locked: nothing is granted for this page/)).toBeInTheDocument();
});
