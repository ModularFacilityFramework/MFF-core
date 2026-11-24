/* eslint-disable testing-library/no-node-access */
// The shared person picker (single/multi, "First Last (username)", sorted, no-login option, stored value shown even if
// disabled since, remembered choice) and the group / job-position pickers (core's own values only, no free text).
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import UserPicker from './components/UserPicker';
import GroupPicker from './components/GroupPicker';
import JobPositionPicker from './components/JobPositionPicker';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));

const U = (id, first, last, over = {}) => ({ id, username: `${first[0].toLowerCase()}${last.toLowerCase()}`, first_name: first, last_name: last, account_type: 'standard', inactive: false, ...over });
let people;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    people = [U(3, 'Zoe', 'Young'), U(1, 'Ann', 'Adams'), U(2, 'Ann', 'Baker'), U(9, 'Nora', 'Nologin', { account_type: 'no_login' }), U(8, 'Old', 'Gone', { inactive: true })];
    api.get.mockImplementation(async (url, { params = {} } = {}) => {
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/directory' && params.ids) {
            const want = String(params.ids).split(',').map(Number);
            return { data: { users: people.filter((p) => want.includes(p.id)) } };
        }
        if (url === '/directory') {
            const q = String(params.search || '').toLowerCase();
            return { data: { users: people.filter((p) => !p.inactive && (params.includeNoLogin === 1 || p.account_type === 'standard') && `${p.first_name} ${p.last_name} ${p.username}`.toLowerCase().includes(q)) } };
        }
        if (url === '/directory/groups') return { data: { groups: [{ id: 5, label: 'Smith lab' }, { id: 6, label: 'Jones lab' }] } };
        if (url === '/directory/job-positions') return { data: { jobPositions: [{ id: 1, name: 'PhD student' }, { id: 3, name: 'PI' }] } };
        return { data: [] };
    });
    api.put.mockResolvedValue({ data: {} });
});

describe('UserPicker', () => {
    test('labels are "First Last (username)", sorted by first then last name; accounts that can log in only by default', async () => {
        render(<UserPicker onChange={() => {}} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        const options = await screen.findAllByRole('option');
        expect(options.map((o) => o.textContent)).toEqual(['Ann Adams (aadams)', 'Ann Baker (abaker)', 'Zoe Young (zyoung)']);
    });
    test('includeNoLogin also offers active no-login contacts, marked; a disabled one is never offered', async () => {
        render(<UserPicker includeNoLogin onChange={() => {}} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        const options = await screen.findAllByRole('option');
        expect(options.map((o) => o.textContent)).toContain('Nora Nologin (nnologin) - no login');
        expect(options.map((o) => o.textContent).join('|')).not.toMatch(/Old Gone/);
        expect(api.get).toHaveBeenCalledWith('/directory', { params: expect.objectContaining({ includeNoLogin: 1, type: 'users' }) });
    });
    test('single: picking reports (id, user) and shows the choice; clearing reports (null, null)', async () => {
        const onChange = jest.fn();
        render(<UserPicker onChange={onChange} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        fireEvent.click(await screen.findByText('Ann Baker (abaker)'));
        expect(onChange).toHaveBeenCalledWith(2, expect.objectContaining({ id: 2, first_name: 'Ann' }));
        expect(within(screen.getByLabelText('Chosen people')).getByText('Ann Baker (abaker)')).toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Remove Ann Baker (abaker)'));
        expect(onChange).toHaveBeenLastCalledWith(null, null);
    });
    test('search is sent to the directory', async () => {
        render(<UserPicker onChange={() => {}} />);
        const box = screen.getByLabelText('Search people');
        fireEvent.focus(box);
        await screen.findAllByRole('option');
        fireEvent.change(box, { target: { value: 'zoe' } });
        await waitFor(() => expect(api.get).toHaveBeenCalledWith('/directory', { params: expect.objectContaining({ search: 'zoe' }) }));
        await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    });
    test('multi: several chosen people as chips', async () => {
        const onChange = jest.fn();
        render(<UserPicker mode="multi" value={[]} onChange={onChange} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        fireEvent.click(await screen.findByText('Ann Adams (aadams)'));
        expect(onChange).toHaveBeenLastCalledWith([1], [expect.objectContaining({ id: 1 })]);
    });
    test('a stored value is shown by id even when that person is disabled since (marked inactive)', async () => {
        render(<UserPicker value={8} onChange={() => {}} />);
        expect(await within(await screen.findByLabelText('Chosen people')).findByText(/Old Gone \(ogone\) \(inactive\)/)).toBeInTheDocument();
    });
    test('rememberAs keeps the choice after leaving the page and after a reload', async () => {
        const ui = <UserPicker rememberAs="cryoem.proposal.applicant" onChange={() => {}} />;
        let view = render(ui);
        fireEvent.focus(screen.getByLabelText('Search people'));
        fireEvent.click(await screen.findByText('Zoe Young (zyoung)'));
        view.unmount(); view = render(ui);
        expect(await within(await screen.findByLabelText('Chosen people')).findByText('Zoe Young (zyoung)')).toBeInTheDocument();
        view.unmount(); __resetPageStateForTests();
        api.get.mockImplementation(async (url, { params = {} } = {}) => (url === '/page-state' ? { data: { state: { 'cryoem.proposal.applicant': 3 } } } : url === '/directory' && params.ids ? { data: { users: people.filter((p) => p.id === 3) } } : { data: { users: [] } }));
        render(ui);
        expect(await within(await screen.findByLabelText('Chosen people')).findByText('Zoe Young (zyoung)')).toBeInTheDocument();
    });
    test('a failing search says so', async () => {
        api.get.mockImplementation(async (url) => { if (url === '/page-state') return { data: { state: {} } }; throw new Error('boom'); });
        render(<UserPicker onChange={() => {}} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        expect(await screen.findByRole('alert')).toHaveTextContent(/Could not load people/);
    });
});

describe('GroupPicker and JobPositionPicker', () => {
    test('groups: a select over core\'s groups only, reports (id, group), can be cleared', async () => {
        const onChange = jest.fn();
        render(<GroupPicker onChange={onChange} />);
        await screen.findByRole('option', { name: 'Smith lab' });
        fireEvent.change(screen.getByLabelText('Group'), { target: { value: '5' } });
        expect(onChange).toHaveBeenCalledWith(5, { id: 5, label: 'Smith lab' });
        fireEvent.change(screen.getByLabelText('Group'), { target: { value: '' } });
        expect(onChange).toHaveBeenLastCalledWith(null, null);
        expect(screen.queryByRole('textbox')).toBeNull();
    });
    test('a stored group that is no longer offered (archived) is shown as not available, not dropped', async () => {
        render(<GroupPicker value={99} onChange={() => {}} />);
        expect(await screen.findByRole('option', { name: '(not available: 99)' })).toBeInTheDocument();
    });
    test('job positions: a select over core\'s positions, reports (id, {id,name})', async () => {
        const onChange = jest.fn();
        render(<JobPositionPicker value={1} onChange={onChange} />);
        await screen.findByRole('option', { name: 'PI' });
        expect(screen.getByLabelText('Job position')).toHaveValue('1');
        fireEvent.change(screen.getByLabelText('Job position'), { target: { value: '3' } });
        expect(onChange).toHaveBeenCalledWith(3, { id: 3, name: 'PI' });
    });
});
