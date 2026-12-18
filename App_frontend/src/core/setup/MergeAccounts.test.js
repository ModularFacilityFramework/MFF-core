/* eslint-disable testing-library/no-node-access */
// Setup -> Users: "Approve & merge" of a registration into an existing no-login record, the merge log, and that the
// whole screen is still there after leaving the page and after a browser reload.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement from './UsersManagement';
import { filterRecords } from './MergeAccounts';
import { __resetPageStateForTests, getPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const base = { first_name: 'Nina', last_name: 'Smith', roles: [], account_type: 'standard', status: 'inactive', registration_pending: 0, last_login: null };
const record = { ...base, id: 12, username: 'qrs123', email: 'n.s@uni.example', account_type: 'no_login', status: 'active' };
const matched = { ...base, id: 30, username: '~reg-0011223344556677', email: '~reg-0011223344556677@pending.invalid', requested_username: 'qrs123', requested_email: 'n.s@uni.example', merge_target_id: 12, merge_target_username: 'qrs123', registration_pending: 1 };
const duplicate = { ...base, id: 31, username: 'qrs123_1', email: 'nina@home.example', registration_pending: 1 };
const usedBefore = { ...base, id: 32, username: 'old', first_name: 'Old', email: 'old@x', last_login: '2026-01-01T00:00:00Z' };
const neverUsed = { ...base, id: 33, username: 'never', first_name: 'Never', email: 'never@x' };

const suggestion = { id: 12, username: 'qrs123', first_name: 'Nina', last_name: 'Smith', email: 'n.s@uni.example', status: 'active', group_name: 'Smith lab', job_position: 'PhD', score: 9, reasons: ['same username', 'same name'] };
const otherRecord = { id: 40, username: 'abc1', first_name: 'Ann', last_name: 'Other', email: 'ann@x', status: 'active', group_name: 'Jones lab', job_position: null };

let users;
let linked;
let blockers;
let logEntries;

const planFor = (sourceId, targetId, choices) => ({
    source: { id: sourceId }, target: { id: targetId },
    changes: [`Record #${targetId} becomes the login account`],
    blockers, warnings: ['Check the e-mail address.'],
    fields: [
        { field: 'email', label: 'E-mail', record: 'n.s@uni.example', registration: 'nina@home.example', choice: true, from: choices.email || 'record', result: choices.email === 'registration' ? 'nina@home.example' : 'n.s@uni.example' },
        { field: 'username', label: 'Username', record: 'qrs123', registration: 'qrs123_1', choice: false, from: 'record', result: 'qrs123' }
    ],
    kept: [{ table: 'setup_group_pis', column: 'user_id', label: 'PI of groups', count: 2 }],
    moved: [], dropped: [],
    fingerprint: `fp-${sourceId}-${targetId}-${JSON.stringify(choices)}`
});

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));   // someone is logged in
    __resetPageStateForTests();
    users = [record, matched, duplicate, usedBefore, neverUsed];
    linked = null;
    blockers = [];
    logEntries = [{ id: 1, created_at: '2026-11-27T10:00:00Z', action: 'merge', performed_by: 7, performed_by_username: 'boss', source_user_id: 30, source_username: 'qrs123', target_user_id: 12, target_username: 'qrs123' }];
    api.get.mockImplementation(async (url) => {
        if (url === '/users') return { data: { users } };
        if (url === '/users/merge-log') return { data: { entries: logEntries } };
        const m = url.match(/^\/users\/(\d+)\/merge-candidates$/);
        if (m) {
            const source = users.find((u) => u.id === Number(m[1]));
            if (!source) throw Object.assign(new Error('404'), { response: { status: 404, data: { message: 'User not found' } } });
            return { data: { source: { id: source.id, first_name: source.first_name, last_name: source.last_name, username: source.requested_username || source.username, email: source.requested_email || source.email }, problem: null, linked_target_id: linked, suggestions: [suggestion], records: [{ ...suggestion, reasons: undefined }, otherRecord] } };
        }
        if (url === '/page-state') return { data: { state: {} } };
        return { data: url === '/users/job-positions' ? { jobPositions: [] } : [] };
    });
    api.post.mockImplementation(async (url, body) => {
        let m = url.match(/^\/users\/(\d+)\/merge-preview$/);
        if (m) return { data: { plan: planFor(Number(m[1]), body.target_id, body.choices) } };
        m = url.match(/^\/users\/(\d+)\/merge$/);
        if (m) return { data: { success: true, emailed: true, message: 'qrs123 can now log in.' } };
        return { data: {} };
    });
    api.put.mockResolvedValue({ data: {} });
});

const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const ui = <UsersManagement userData={admin} />;
const open = async () => { const view = render(ui); await screen.findByText('User Management'); return view; };
const rowOf = (text) => screen.getByText((content, el) => el.tagName === 'TD' && (el.textContent === `${text}Standard` || el.textContent === `${text}No login`)).closest('tr');
const confirmButton = () => screen.getByRole('button', { name: 'Approve & merge' });
const callsTo = (suffix) => api.post.mock.calls.filter(([url]) => url.endsWith(suffix));
const reload = (view) => { view.unmount(); __resetPageStateForTests(); return render(ui); };
const backAfterLeaving = (view) => { view.unmount(); return render(ui); };

test('the pending list never shows a placeholder; the matched row offers merge instead of plain approve', async () => {
    await open();
    expect(screen.queryByText(/~reg-/)).toBeNull();
    const row = screen.getByText('Matches no-login record #12 (qrs123)').closest('tr');
    expect(row).toHaveTextContent('n.s@uni.example');
    expect(within(row).getByRole('button', { name: /Approve & merge/ })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(row).queryByRole('button', { name: /^Edit/ })).toBeNull();
    expect(within(row).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    // an ordinary pending registration (the qrs123_1 kind) has both
    const dup = rowOf('qrs123_1');
    expect(within(dup).getByRole('button', { name: /Approve & merge/ })).toBeInTheDocument();
    expect(within(dup).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
});

test('only accounts that never logged in can be merged, and only by an administrator or developer', async () => {
    const view = await open();
    expect(within(rowOf('never')).getByRole('button', { name: /Merge into record/ })).toBeInTheDocument();
    expect(within(rowOf('old')).queryByRole('button', { name: /Merge into record/ })).toBeNull();
    view.unmount();
    render(<UsersManagement userData={{ user: { id: 7, can_list_users: true }, roles: [{ role: 'facility_manager' }] }} />);
    await screen.findByText('User Management');
    expect(screen.queryByRole('button', { name: /merge/i })).toBeNull();
    expect(screen.getByText(/an administrator has to merge it/)).toBeInTheDocument();
});

test('the linked record is preselected; nothing is sent until the preview was shown and "same person" is ticked', async () => {
    linked = 12;
    await open();
    fireEvent.click(within(screen.getByText('Matches no-login record #12 (qrs123)').closest('tr')).getByRole('button', { name: /Approve & merge/ }));
    expect(await screen.findByTestId('merge-plan')).toHaveTextContent('Record #12 becomes the login account');
    expect(screen.getByTestId('merge-plan')).toHaveTextContent('PI of groups (2)');
    expect(screen.getByTestId('merge-plan')).toHaveTextContent('Check the e-mail address.');
    expect(screen.getByRole('radio', { name: /Nina Smith/ })).toBeChecked();
    expect(confirmButton()).toBeDisabled();
    expect(callsTo('/30/merge')).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox', { name: /same person/ }));
    fireEvent.click(confirmButton());
    expect(await screen.findByText('qrs123 can now log in.')).toBeInTheDocument();
    expect(callsTo('/30/merge')[0][1]).toEqual({ target_id: 12, choices: {}, fingerprint: 'fp-30-12-{}' });
    expect(screen.getByText('User Management')).toBeInTheDocument();
    expect(getPageState('core.users.merge')).toBeUndefined();
});

test('with no linked record the admin picks one from the suggestions (with reasons) or searches all records', async () => {
    await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    expect(await screen.findByText('Match: same username, same name')).toBeInTheDocument();
    expect(screen.queryByTestId('merge-plan')).toBeNull();
    expect(confirmButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Search no-login records'), { target: { value: 'jones' } });
    expect(screen.getByRole('radio', { name: /Ann Other/ })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search no-login records'), { target: { value: 'zzz' } });
    expect(screen.getByText('No record matches.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Nina Smith/ }));
    expect(await screen.findByTestId('merge-plan')).toBeInTheDocument();
});

test('choosing a field value previews again and is what gets sent; a new preview asks for the tick again', async () => {
    linked = 12;
    await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    await screen.findByTestId('merge-plan');
    expect(screen.getByLabelText('E-mail: keep the record value')).toBeChecked();
    expect(screen.queryByLabelText('Username: keep the registration value')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /same person/ }));
    fireEvent.click(screen.getByLabelText('E-mail: keep the registration value'));
    await waitFor(() => expect(screen.getByLabelText('E-mail: keep the registration value')).toBeChecked());
    expect(screen.getByRole('checkbox', { name: /same person/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: /same person/ }));
    fireEvent.click(confirmButton());
    await screen.findByText('qrs123 can now log in.');
    expect(callsTo('/31/merge')[0][1]).toMatchObject({ choices: { email: 'registration' }, fingerprint: 'fp-31-12-{"email":"registration"}' });
});

test('a refusal (blocker) is shown and the merge cannot be confirmed', async () => {
    linked = 12;
    blockers = ['Both records are login accounts. Two login accounts are never merged.'];
    await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Both records are login accounts');
    expect(screen.queryByRole('checkbox', { name: /same person/ })).toBeNull();
    expect(confirmButton()).toBeDisabled();
});

test('if the server says the records changed, the message is shown, the preview is fetched again and the tick cleared', async () => {
    linked = 12;
    await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    await screen.findByTestId('merge-plan');
    api.post.mockImplementationOnce(async () => { throw Object.assign(new Error('409'), { response: { status: 409, data: { message: 'The accounts changed since the preview.', stale: true } } }); });
    fireEvent.click(screen.getByRole('checkbox', { name: /same person/ }));
    const previews = callsTo('/merge-preview').length;
    fireEvent.click(confirmButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('changed since the preview');
    await waitFor(() => expect(callsTo('/merge-preview').length).toBe(previews + 1));
    expect(await screen.findByRole('checkbox', { name: /same person/ })).not.toBeChecked();
});

test('leaving the page and reloading keep the merge screen, record, field choice and search - never the tick', async () => {
    let view = await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Nina Smith/ }));
    await screen.findByTestId('merge-plan');
    fireEvent.click(screen.getByLabelText('E-mail: keep the registration value'));
    fireEvent.change(screen.getByLabelText('Search no-login records'), { target: { value: 'ann' } });
    await screen.findByTestId('merge-plan');
    fireEvent.click(screen.getByRole('checkbox', { name: /same person/ }));
    for (const again of [backAfterLeaving, reload]) {
        view = again(view);
        expect(await screen.findByTestId('merge-plan')).toBeInTheDocument();
        expect(screen.getByText(/Registration #31:/)).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: /Nina Smith/ })).toBeChecked();
        expect(screen.getByLabelText('E-mail: keep the registration value')).toBeChecked();
        expect(screen.getByLabelText('Search no-login records')).toHaveValue('ann');
        expect(screen.getByRole('checkbox', { name: /same person/ })).not.toBeChecked();
    }
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Approve & merge' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(getPageState('core.users.merge')).toBeUndefined();
    view = reload(view);
    await screen.findByText('User Management');
    expect(screen.queryByRole('dialog')).toBeNull();
});

test('a remembered screen whose registration or record is gone falls back quietly', async () => {
    let view = await open();
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: /Approve & merge/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Ann Other/ }));
    await screen.findByTestId('merge-plan');
    // the chosen record disappears
    const original = api.get.getMockImplementation();
    api.get.mockImplementation(async (url) => {
        const res = await original(url);
        if (url.endsWith('/merge-candidates')) return { data: { ...res.data, records: res.data.records.filter((r) => r.id !== 40) } };
        return res;
    });
    view = reload(view);
    await waitFor(() => expect(getPageState('core.users.merge')).toMatchObject({ sourceId: 31, targetId: null }));
    expect(screen.queryByTestId('merge-plan')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // the registration itself is settled by someone else
    api.get.mockImplementation(original);
    users = users.filter((u) => u.id !== 31);
    reload(view);
    expect(await screen.findByText('User Management')).toBeInTheDocument();
    await waitFor(() => expect(getPageState('core.users.merge')).toBeUndefined());
    expect(screen.queryByRole('alert')).toBeNull();
});

test('the merge log opens on demand, says who did what, and stays open after a reload', async () => {
    const view = await open();
    expect(api.get.mock.calls.some(([url]) => url === '/users/merge-log')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Merge log/ }));
    expect(await screen.findByText('Approved and merged')).toBeInTheDocument();
    expect(screen.getByText('boss')).toBeInTheDocument();
    expect(screen.getByText('#30 qrs123')).toBeInTheDocument();
    reload(view);
    expect(await screen.findByText('Approved and merged')).toBeInTheDocument();
});

test('the server\'s reason is shown when a plain approve is refused', async () => {
    await open();
    api.post.mockImplementation(async () => { throw Object.assign(new Error('409'), { response: { status: 409, data: { message: 'The username is taken: merge instead.', mergeRequired: true } } }); });
    fireEvent.click(within(rowOf('qrs123_1')).getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText('The username is taken: merge instead.')).toBeInTheDocument();
});

test('record search covers name, username, e-mail and group', () => {
    const list = [suggestion, otherRecord];
    expect(filterRecords(list, 'nina smi')).toEqual([suggestion]);
    expect(filterRecords(list, 'ABC1')).toEqual([otherRecord]);
    expect(filterRecords(list, 'uni.example')).toEqual([suggestion]);
    expect(filterRecords(list, 'jones')).toEqual([otherRecord]);
    expect(filterRecords(list, '  ')).toEqual(list);
});
