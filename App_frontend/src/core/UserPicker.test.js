/* eslint-disable testing-library/no-wait-for-side-effects */
/* eslint-disable testing-library/no-node-access */
// The shared person picker (single/multi, "First Last (username)", sorted, no-login option, stored value shown even if
// disabled since, remembered choice) and the group / job-position pickers (core's own values only, no free text).
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import UserPicker from './components/UserPicker';
import { names, clickChip } from './components/boxTesting';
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
            return { data: { users: people.filter((p) => !p.inactive && (params.includeNoLogin === 1 || params.forMail === 1 || p.account_type === 'standard') && `${p.first_name} ${p.last_name} ${p.username}`.toLowerCase().includes(q)) } };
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
    test('forMail asks for the people to e-mail: every account with an address, whatever its type', async () => {
        render(<UserPicker forMail onChange={() => {}} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        const options = await screen.findAllByRole('option');
        expect(options.map((o) => o.textContent)).toContain('Nora Nologin (nnologin) - no login');
        expect(api.get).toHaveBeenCalledWith('/directory', { params: expect.objectContaining({ forMail: 1, type: 'users' }) });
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
    test('multi: several people are chosen in the boxes of names', async () => {
        const onChange = jest.fn();
        render(<UserPicker mode="multi" value={[]} onChange={onChange} />);
        await waitFor(() => clickChip('Not chosen', 'Ann Adams (aadams)'));
        expect(onChange).toHaveBeenLastCalledWith([1], [expect.objectContaining({ id: 1 })]);
    });
    test('mayOffer leaves people out of those offered; somebody already chosen stays shown', async () => {
        render(<UserPicker mode="multi" value={[3]} mayOffer={(u) => u.id === 1} />);
        await waitFor(() => expect(names('Not chosen')).toEqual(['Ann Adams (aadams)']));
        expect(names('Chosen')).toHaveLength(1);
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

describe('UserPicker: a list of one\'s own (choices)', () => {
    const own = [{ id: 12, name: 'Zed Last' }, { id: 11, name: 'Amy First' }];
    test('offers only those, in the page\'s order, filtered by what is typed, without asking the directory', async () => {
        const onChange = jest.fn();
        render(<UserPicker choices={own} onChange={onChange} />);
        const box = screen.getByLabelText('Search people');
        fireEvent.focus(box);
        expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Zed Last', 'Amy First']);
        fireEvent.change(box, { target: { value: 'amy' } });
        expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Amy First']);
        fireEvent.click(screen.getByText('Amy First'));
        expect(onChange).toHaveBeenCalledWith(11, expect.objectContaining({ name: 'Amy First' }));
        expect(within(screen.getByLabelText('Chosen people')).getByText('Amy First')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Remove Amy First' })).toBeInTheDocument();
        expect(api.get.mock.calls.filter(([url, o]) => url === '/directory' && !(o && o.params && o.params.ids))).toEqual([]);
    });
    test('user rows are sorted A to Z', () => {
        render(<UserPicker choices={[U(3, 'Zoe', 'Young'), U(1, 'Ann', 'Adams')]} onChange={() => {}} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Ann Adams (aadams)', 'Zoe Young (zyoung)']);
    });
    test('several people: only those are offered, in the box of the not chosen', async () => {
        const onChange = jest.fn();
        render(<UserPicker mode="multi" choices={own} value={[]} onChange={onChange} />);
        expect(names('Not chosen')).toEqual(['Zed Last', 'Amy First']);
        clickChip('Not chosen', 'Amy First');
        expect(onChange.mock.calls[0][0]).toEqual([11]);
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

describe('showUsername', () => {
    test('showUsername={false}: rows and chip show "First Last" only, no-login tag stays, search still matches the username', async () => {
        const onChange = jest.fn();
        render(<UserPicker includeNoLogin showUsername={false} onChange={onChange} />);
        fireEvent.focus(screen.getByLabelText('Search people'));
        const options = await screen.findAllByRole('option');
        expect(options.map((o) => o.textContent)).toEqual(['Ann Adams', 'Ann Baker', 'Nora Nologin - no login', 'Zoe Young']);
        fireEvent.change(screen.getByLabelText('Search people'), { target: { value: 'abaker' } });
        fireEvent.click(await screen.findByText('Ann Baker'));
        expect(onChange).toHaveBeenCalledWith(2, expect.objectContaining({ id: 2 }));
        expect(await screen.findByLabelText('Remove Ann Baker')).toBeInTheDocument();
        expect(screen.queryByText(/abaker/)).toBeNull();
    });
});

describe('pick OR type (allowFreeText)', () => {
    test('UserPicker: typing offers `Use "x" (not in the app)`; choosing it reports (null, null) and the text, and shows a chip', async () => {
        const onChange = jest.fn();
        const onTextChange = jest.fn();
        render(<UserPicker allowFreeText onChange={onChange} onTextChange={onTextChange} />);
        const box = screen.getByLabelText('Search people');
        fireEvent.focus(box);
        fireEvent.change(box, { target: { value: 'Dr Visitor' } });
        fireEvent.click(await screen.findByText('Use "Dr Visitor" (not in the app)'));
        expect(onChange).toHaveBeenLastCalledWith(null, null);
        expect(onTextChange).toHaveBeenLastCalledWith('Dr Visitor');
        expect(within(screen.getByLabelText('Chosen people')).getByText(/Dr Visitor \(not in the app\)/)).toBeInTheDocument();
    });
    test('UserPicker: no free-text row unless allowFreeText', async () => {
        render(<UserPicker onChange={() => {}} />);
        const box = screen.getByLabelText('Search people');
        fireEvent.focus(box);
        fireEvent.change(box, { target: { value: 'Dr Visitor' } });
        await waitFor(() => expect(screen.getByText('No match.')).toBeInTheDocument());
        expect(screen.queryByText(/not in the app/)).toBeNull();
    });
    test('UserPicker: a controlled `text` is shown when no id is set; picking a person clears the text', async () => {
        const onChange = jest.fn();
        const onTextChange = jest.fn();
        render(<UserPicker allowFreeText text="Dr Visitor" value={null} onChange={onChange} onTextChange={onTextChange} />);
        expect(within(screen.getByLabelText('Chosen people')).getByText(/Dr Visitor/)).toBeInTheDocument();
        fireEvent.click(screen.getByText('Change'));
        fireEvent.click(await screen.findByText('Ann Adams (aadams)'));
        expect(onChange).toHaveBeenCalledWith(1, expect.objectContaining({ id: 1 }));
        expect(onTextChange).toHaveBeenCalledWith('');
    });
    test('UserPicker: switching from a picked person to typed text reports (null, null)', async () => {
        const onChange = jest.fn();
        render(<UserPicker allowFreeText value={1} onChange={onChange} onTextChange={() => {}} />);
        fireEvent.click(await screen.findByText('Change'));
        const box = screen.getByLabelText('Search people');
        fireEvent.change(box, { target: { value: 'Someone Else' } });
        fireEvent.click(await screen.findByText('Use "Someone Else" (not in the app)'));
        expect(onChange).toHaveBeenLastCalledWith(null, null);
    });
    test('UserPicker: with rememberAs the typed name is remembered and comes back', async () => {
        const ui = <UserPicker allowFreeText rememberAs="cryoem.proposal.applicant" onChange={() => {}} />;
        let view = render(ui);
        const box = screen.getByLabelText('Search people');
        fireEvent.focus(box);
        fireEvent.change(box, { target: { value: 'Dr Visitor' } });
        fireEvent.click(await screen.findByText('Use "Dr Visitor" (not in the app)'));
        view.unmount(); view = render(ui);
        expect(within(await screen.findByLabelText('Chosen people')).getByText(/Dr Visitor \(not in the app\)/)).toBeInTheDocument();
        view.unmount(); __resetPageStateForTests();
        api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: { 'cryoem.proposal.applicant.text': 'Dr Visitor' } } } : { data: { users: [] } }));
        render(ui);
        expect(within(await screen.findByLabelText('Chosen people')).getByText(/Dr Visitor/)).toBeInTheDocument();
    });
    test('GroupPicker: "Other (type a name)" shows a text box; typing reports the text; picking a group clears it', async () => {
        const onChange = jest.fn();
        const onTextChange = jest.fn();
        render(<GroupPicker allowFreeText onChange={onChange} onTextChange={onTextChange} />);
        await screen.findByRole('option', { name: 'Smith lab' });
        fireEvent.change(screen.getByLabelText('Group'), { target: { value: '__other__' } });
        const box = screen.getByLabelText('Group (typed name)');
        fireEvent.change(box, { target: { value: 'Visitors lab' } });
        expect(onTextChange).toHaveBeenLastCalledWith('Visitors lab');
        expect(box).toHaveValue('Visitors lab');
        fireEvent.change(screen.getByLabelText('Group'), { target: { value: '6' } });
        expect(onChange).toHaveBeenLastCalledWith(6, { id: 6, label: 'Jones lab' });
        expect(onTextChange).toHaveBeenLastCalledWith('');
        expect(screen.queryByLabelText('Group (typed name)')).toBeNull();
    });
    test('GroupPicker: a given `text` with no id opens on "Other" with the text shown; no Other option without allowFreeText', async () => {
        const { unmount } = render(<GroupPicker allowFreeText text="Visitors lab" onChange={() => {}} onTextChange={() => {}} />);
        await screen.findByRole('option', { name: 'Smith lab' });
        expect(screen.getByLabelText('Group')).toHaveValue('__other__');
        expect(screen.getByLabelText('Group (typed name)')).toHaveValue('Visitors lab');
        unmount();
        render(<GroupPicker onChange={() => {}} />);
        await screen.findByRole('option', { name: 'Smith lab' });
        expect(screen.queryByRole('option', { name: /Other/ })).toBeNull();
    });
    test('JobPositionPicker: choosing Other after a core position reports (null, null) and shows the text box', async () => {
        const onChange = jest.fn();
        render(<JobPositionPicker allowFreeText value={3} onChange={onChange} onTextChange={() => {}} />);
        await screen.findByRole('option', { name: 'PI' });
        fireEvent.change(screen.getByLabelText('Job position'), { target: { value: '__other__' } });
        expect(onChange).toHaveBeenLastCalledWith(null, null);
    });
});

