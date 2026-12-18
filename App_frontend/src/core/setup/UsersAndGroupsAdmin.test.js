/* eslint-disable testing-library/no-node-access, testing-library/no-container, testing-library/no-wait-for-side-effects */
// Setup -> Users classification (pending registration / active / inactive, independent of account type) and the
// group PI editor (several PIs, exactly one primary).
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import UsersManagement, { classifyUsers } from './UsersManagement';
import GroupsTab, { PiEditor } from './GroupsTab';
import { names, clickChip, dragChip } from '../components/boxTesting';
import { __resetPageStateForTests } from '../pageState';

// remembered page state (open forms, drafts) lives for the whole test file: start every test clean
beforeEach(() => { __resetPageStateForTests(); });

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));

const U = (id, status, type, pending = 0) => ({ id, username: `u${id}`, first_name: 'F', last_name: String(id), email: `u${id}@x`, status, account_type: type, registration_pending: pending, roles: [] });

describe('classifyUsers', () => {
    test('pending is its own state; the rest split by status whatever the type', () => {
        const r = classifyUsers([
            U(1, 'active', 'standard'), U(2, 'active', 'no_login'), U(3, 'inactive', 'standard'),
            U(4, 'inactive', 'no_login'), U(5, 'inactive', 'standard', 1)
        ]);
        expect(r.pending.map(u => u.id)).toEqual([5]);
        expect(r.active.map(u => u.id)).toEqual([1, 2]);
        expect(r.inactive.map(u => u.id)).toEqual([3, 4]);
    });
    test('every list is sorted by first name, then last name, whatever order the server sent', () => {
        const N = (id, first, last, status, extra = {}) => ({ id, username: `u${id}`, first_name: first, last_name: last, status, account_type: 'standard', registration_pending: 0, ...extra });
        const r = classifyUsers([
            N(1, 'Zoe', 'Z', 'active'), N(2, 'amy', 'B', 'active'), N(3, 'Amy', 'A', 'active'),
            N(4, 'Ben', 'Y', 'inactive'), N(5, 'Al', 'Q', 'inactive'),
            N(6, 'Max', 'M', 'inactive', { registration_pending: 1 }), N(7, 'Eve', 'E', 'inactive', { registration_pending: 1 })
        ]);
        expect(r.active.map(u => u.id)).toEqual([3, 2, 1]);
        expect(r.inactive.map(u => u.id)).toEqual([5, 4]);
        expect(r.pending.map(u => u.id)).toEqual([7, 6]);
    });
    test('handles an empty/missing list', () => {
        expect(classifyUsers(undefined)).toEqual({ pending: [], active: [], inactive: [] });
    });
});

describe('UsersManagement', () => {
    const admin = { roles: [{ role: 'administrator' }] };
    beforeEach(() => {
        jest.clearAllMocks();
        api.get.mockImplementation(async (url) => {
            if (url === '/users') return { data: { users: [U(1, 'active', 'standard'), U(2, 'active', 'no_login'), U(3, 'inactive', 'no_login'), U(4, 'inactive', 'standard', 1)] } };
            return { data: url === '/users/job-positions' ? { jobPositions: [] } : [] };
        });
        api.put.mockResolvedValue({ data: {} });
        api.post.mockResolvedValue({ data: {} });
    });

    test('shows each account\'s type; a no-login contact is not in the approval list', async () => {
        render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        expect(screen.getAllByText('No login').length).toBe(2);
        const pendingTable = screen.getByText('Pending Approval').parentElement;
        expect(pendingTable).toHaveTextContent('u4');
        expect(pendingTable).not.toHaveTextContent('u3');
        expect(screen.getByText('Inactive Users').parentElement).toHaveTextContent('u3');
    });

    test('Make inactive uses the status endpoint; Reject uses reject', async () => {
        render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        fireEvent.click(screen.getAllByText('Make inactive')[0]);
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/users/1/status', { status: 'inactive' }));
        fireEvent.click(screen.getByText('Reject'));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/users/4/reject', {}));
    });

    test('editing a no-login account: switching to standard demands a password before anything is sent', async () => {
        render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        const row = screen.getByText('u2').closest('tr');
        fireEvent.click(row.querySelector('button'));   // Edit
        fireEvent.change(screen.getByDisplayValue('No login (contact / record only)'), { target: { name: 'account_type', value: 'standard' } });
        fireEvent.click(screen.getByText('Save Changes'));
        expect(await screen.findByText(/Set a password/)).toBeInTheDocument();
        expect(api.put).not.toHaveBeenCalled();
        fireEvent.change(document.querySelector('input[name="password"]'), { target: { name: 'password', value: 'BrandNew1pass' } });
        fireEvent.click(screen.getByText('Save Changes'));
        await waitFor(() => expect(api.put).toHaveBeenCalled());
        const [url, body] = api.put.mock.calls[0];
        expect(url).toBe('/users/2');
        expect(body).toMatchObject({ account_type: 'standard', password: 'BrandNew1pass' });
        expect(body.originalAccountType).toBeUndefined();
    });
});

describe('UsersManagement: Job position column', () => {
    const admin = { roles: [{ role: 'administrator' }] };
    const viewer = { user: { can_list_users: true }, roles: [{ role: 'facility_staff' }] };
    const positions = [{ id: 1, name: 'PI' }, { id: 2, name: 'Postdoc' }, { id: 3, name: 'Technician' }];
    beforeEach(() => {
        jest.clearAllMocks();
        api.get.mockImplementation(async (url) => {
            if (url === '/users') {
                return { data: { users: [
                    { ...U(1, 'active', 'standard'), job_position: 'Technician', job_position_id: 3 },
                    { ...U(2, 'active', 'standard'), job_position: 'PI', job_position_id: 1 },
                    { ...U(3, 'active', 'standard'), job_position: null, job_position_id: null },
                    { ...U(4, 'inactive', 'standard', 1), job_position: 'Postdoc', job_position_id: 2 }
                ] } };
            }
            return { data: url === '/users/job-positions' ? { jobPositions: positions } : [] };
        });
        api.put.mockResolvedValue({ data: {} });
    });

    test('Active Users and Pending Approval both have a sortable "Job position" column between Group and Role', async () => {
        render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        for (const title of ['Pending Approval', 'Active Users']) {
            const headers = [...screen.getByText(title).parentElement.querySelectorAll('thead th')].map((th) => th.textContent);
            const at = headers.findIndex((h) => h.includes('Job position'));
            expect(at).toBeGreaterThan(-1);
            expect(headers[at - 1]).toContain('Group');
            expect(headers[at + 1]).toMatch(/Role/);
        }
        // sort buttons: two per column, like every column
        const active = screen.getByText('Active Users').parentElement;
        expect(active.querySelectorAll('thead th')[5].querySelectorAll('button').length).toBe(2);
    });

    test('the position is shown as text in the row ("—" when none) and set in the Edit dialog; others only read it', async () => {
        const { unmount } = render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        expect(screen.queryByLabelText('Job position of u3')).toBeNull();   // no box in the row any more
        expect(screen.getByText('u3').closest('tr')).toHaveTextContent('—');
        expect(screen.getByText('u2').closest('tr')).toHaveTextContent('PI');
        fireEvent.click(screen.getByRole('button', { name: 'Edit u3' }));
        const dialog = screen.getByRole('dialog', { name: 'Edit User' });
        expect(within(dialog).getByLabelText('Job position')).toHaveValue('');
        fireEvent.change(within(dialog).getByLabelText('Job position'), { target: { name: 'job_position_id', value: '2' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/users/3', expect.objectContaining({ job_position_id: '2' })));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        unmount();

        render(<UsersManagement userData={viewer} />);
        await screen.findByText('User Management');
        expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
        expect(screen.getByText('u3').closest('tr')).toHaveTextContent('—');
        expect(screen.getByText('u2').closest('tr')).toHaveTextContent('PI');
    });
});

describe('Create No-Login User', () => {
    const admin = { roles: [{ role: 'administrator' }] };
    beforeEach(() => {
        jest.clearAllMocks();
        api.get.mockImplementation(async (url) => {
            if (url === '/users') return { data: { users: [U(1, 'active', 'standard')] } };
            if (url === '/groups') return { data: [{ id: 7, group_name: 'Smith lab' }] };
            if (url === '/users/job-positions') return { data: { jobPositions: [{ id: 3, name: 'PhD student' }] } };
            return { data: [] };
        });
        api.post.mockResolvedValue({ data: { success: true, id: 99 } });
    });
    const open = async () => {
        render(<UsersManagement userData={admin} />);
        await screen.findByText('User Management');
        fireEvent.click(screen.getByText('+ Create No-Login User'));
        await screen.findByRole('heading', { name: 'Create No-Login User' });
    };
    const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

    test('the button opens the form; missing required fields send nothing; a valid form posts to /users/no-login and returns to the list', async () => {
        await open();
        fireEvent.click(screen.getByRole('button', { name: 'Create No-Login User' }));
        expect(await screen.findByText(/required/)).toBeInTheDocument();
        expect(api.post).not.toHaveBeenCalled();
        fill('Username *', 'phd1'); fill('First name *', 'Pia'); fill('Last name *', 'Student'); fill('Email *', 'pia@x.org');
        fill('Group', '7'); fill('Job position', '3'); fill('Room', 'B12');
        fireEvent.click(screen.getByRole('button', { name: 'Create No-Login User' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/users/no-login', expect.objectContaining({ username: 'phd1', email: 'pia@x.org', group_id: '7', job_position_id: '3', room: 'B12' })));
        expect(await screen.findByText('User Management')).toBeInTheDocument();
    });

    test('a username or email already in the list is refused before anything is sent (case-insensitive)', async () => {
        await open();
        fill('Username *', 'U1'); fill('First name *', 'A'); fill('Last name *', 'B'); fill('Email *', 'new@x.org');
        expect(screen.getByText('This username is already taken.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Create No-Login User' }));
        expect(api.post).not.toHaveBeenCalled();
        fill('Username *', 'free'); fill('Email *', 'U1@X');
        expect(screen.getByText('A user with this email already exists.')).toBeInTheDocument();
    });

    test('a server refusal is shown and the form stays', async () => {
        api.post.mockRejectedValue({ response: { data: { message: 'Username already exists' } } });
        await open();
        fill('Username *', 'zzz'); fill('First name *', 'A'); fill('Last name *', 'B'); fill('Email *', 'z@x.org');
        fireEvent.click(screen.getByRole('button', { name: 'Create No-Login User' }));
        expect(await screen.findByText('Username already exists')).toBeInTheDocument();
        expect(screen.getByLabelText('Username *')).toBeInTheDocument();
    });

    test('Cancel returns to the list without sending anything', async () => {
        await open();
        fireEvent.click(screen.getByText('Cancel'));
        expect(await screen.findByText('User Management')).toBeInTheDocument();
        expect(api.post).not.toHaveBeenCalled();
    });

    test('a non-admin does not see the button', async () => {
        render(<UsersManagement userData={{ user: { can_list_users: true }, roles: [{ role: 'facility_manager' }] }} />);
        await screen.findByText('User Management');
        expect(screen.queryByText('+ Create No-Login User')).toBeNull();
    });
});

describe('GroupsTab editing a group whose PIs are not job-position PI', () => {
    const cand = (id, first, last, extra = {}) => ({ id, first_name: first, last_name: last, username: first.toLowerCase(), name: `${first} ${last}`, email: `${first}@x`, account_type: 'standard', is_pi: false, ...extra });
    const group = { id: 5, group_name: 'Facility', created_at: '2026-01-01', member_count: 3, pi_name: 'Nia', pi_email: 'n@x', archived_at: null,
        pis: [{ user_id: 1, is_primary: true, name: 'Nia L', email: 'n@x' }, { user_id: 2, is_primary: false, name: 'Sue R', email: 's@x' }] };
    beforeEach(() => {
        jest.clearAllMocks();
        api.get.mockImplementation(async (url) => {
            if (url === '/groups') return { data: [group] };
            if (url === '/groups/pi-candidates') return { data: [cand(1, 'Nia', 'L'), cand(2, 'Sue', 'R', { job_position: 'SRA' }), cand(3, 'Pia', 'Pi', { is_pi: true, job_position: 'PI' }), cand(4, 'Stu', 'Dent')] };
            return { data: [] };
        });
        api.put.mockResolvedValue({ data: { message: 'ok' } });
    });
    const openEdit = async () => {
        render(<GroupsTab userData={{ roles: [{ role: 'administrator' }] }} />);
        await screen.findByText('Facility');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Facility' }));
        await screen.findByRole('dialog', { name: 'Edit Facility' });
    };

    test('the group can be saved as it is: the linked non-PI PIs are kept and sent unchanged', async () => {
        await openEdit();
        expect(names('Primary PI')).toEqual(['Nia L (nia)']);
        expect(names('Other PIs')).toEqual(['Sue R (sue)']);
        fireEvent.click(screen.getByText('Save Changes'));
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/groups/5', {
            group_name: 'Facility', pis: [{ user_id: 1, is_primary: true }, { user_id: 2, is_primary: false }]
        }));
    });

    test('new picks are limited to job-position PI; a removed linked PI can be put back; removing and changing the primary save', async () => {
        await openEdit();
        const offered = () => names('Not a PI of this group');
        expect(offered()).toEqual(['Pia Pi (pia)']);   // Stu (no position) is not offered; Nia and Sue are already linked
        clickChip('Other PIs', 'Sue R');
        expect(offered()).toEqual(['Pia Pi (pia)', 'Sue R (sue)']);   // she can be put back
        clickChip('Not a PI of this group', 'Pia Pi');
        dragChip('others', 'Primary PI', 'user', 3);
        fireEvent.click(screen.getByText('Save Changes'));
        await waitFor(() => expect(api.put).toHaveBeenCalled());
        expect(api.put.mock.calls[0][1].pis).toEqual([{ user_id: 1, is_primary: false }, { user_id: 3, is_primary: true }]);
    });
});

describe('GroupsTab: choosing a PI is never silently lost', () => {
    const cand = (id, first, last, extra = {}) => ({ id, first_name: first, last_name: last, username: first.toLowerCase(), name: `${first} ${last}`, email: `${first}@x`, account_type: 'standard', is_pi: true, job_position: 'PI', ...extra });
    beforeEach(() => {
        jest.clearAllMocks();
        api.get.mockImplementation(async (url) => {
            if (url === '/groups') return { data: [{ id: 5, group_name: 'Old', created_at: '2026-01-01', member_count: 0, pis: [] }] };
            if (url === '/groups/pi-candidates') return { data: [cand(3, 'Pia', 'Pi'), cand(4, 'Stu', 'Dent', { is_pi: false, job_position: null })] };
            return { data: [] };
        });
    });
    const admin = { roles: [{ role: 'administrator' }] };

    test('picking a PI in the list adds them at once (no separate Add click needed) and Create sends them', async () => {
        api.post.mockResolvedValue({ data: { id: 9, pis: [{ user_id: 3, is_primary: true }] } });
        render(<GroupsTab userData={admin} />);
        await screen.findByText('Old');
        fireEvent.click(screen.getByText('Create New Group'));
        await screen.findByRole('dialog', { name: 'New group' });
        fireEvent.change(document.querySelector('input[name="group_name"]'), { target: { name: 'group_name', value: 'Beckham' } });
        await waitFor(() => clickChip('Not a PI of this group', 'Pia Pi'));
        expect(names('Primary PI')).toEqual(['Pia Pi (pia)']);
        fireEvent.click(screen.getByText('Create Group'));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/groups', { group_name: 'Beckham', pis: [{ user_id: 3, is_primary: true }] }));
    });

    test('when the server reports the PI was not stored, the form stays open with an error - never a silent success', async () => {
        api.put.mockResolvedValue({ data: { message: 'Group updated successfully', pis: [] } });
        render(<GroupsTab userData={admin} />);
        await screen.findByText('Old');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
        await waitFor(() => clickChip('Not a PI of this group', 'Pia Pi'));
        fireEvent.click(screen.getByText('Save Changes'));
        expect(await within(screen.getByRole('dialog')).findByText(/PI .* was not saved/)).toBeInTheDocument();
        expect(screen.getByRole('dialog', { name: 'Edit Old' })).toBeInTheDocument();
    });

    test('a group saved with its PI shows no error and closes', async () => {
        api.put.mockResolvedValue({ data: { message: 'ok', pis: [{ user_id: 3, is_primary: true }] } });
        render(<GroupsTab userData={admin} />);
        await screen.findByText('Old');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
        await waitFor(() => clickChip('Not a PI of this group', 'Pia Pi'));
        fireEvent.click(screen.getByText('Save Changes'));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(screen.queryByText(/was not saved/)).toBeNull();
    });

    test('with nobody marked PI the editor says why the list is empty', async () => {
        api.get.mockImplementation(async (url) => {
            if (url === '/groups') return { data: [{ id: 5, group_name: 'Old', created_at: '2026-01-01', member_count: 0, pis: [] }] };
            if (url === '/groups/pi-candidates') return { data: [cand(4, 'Stu', 'Dent', { is_pi: false, job_position: null })] };
            return { data: [] };
        });
        render(<GroupsTab userData={admin} />);
        await screen.findByText('Old');
        fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
        expect(await screen.findByText(/No user has the job position PI/)).toBeInTheDocument();
    });

    test('Cancel and Escape close the dialogs without saving and drop the draft; the search box filters the list', async () => {
        api.get.mockImplementation(async (url) => {
            if (url === '/groups') return { data: [{ id: 5, group_name: 'Old', created_at: '2026-01-01', member_count: 0, pis: [] }, { id: 6, group_name: 'Newer', created_at: '2026-02-01', member_count: 2, pis: [] }] };
            if (url === '/groups/pi-candidates') return { data: [] };
            return { data: [] };
        });
        render(<GroupsTab userData={admin} />);
        await screen.findByText('Old');
        fireEvent.click(screen.getByText('Create New Group'));
        fireEvent.change(document.querySelector('input[name="group_name"]'), { target: { name: 'group_name', value: 'Typed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByText('Create New Group'));
        expect(document.querySelector('input[name="group_name"]').value).toBe('');
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'New group' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
        fireEvent.change(document.querySelector('input[name="group_name"]'), { target: { name: 'group_name', value: 'Other' } });
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Edit Old' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Old' }));
        expect(document.querySelector('input[name="group_name"]').value).toBe('Old');
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        expect(api.put).not.toHaveBeenCalled();
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search groups' }), { target: { value: 'newer' } });
        expect(screen.queryByText('Old')).toBeNull();
        expect(screen.getByText('Newer')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search groups' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No groups match.')).toBeInTheDocument();
    });
});

describe('PiEditor', () => {
    const C = (id, first, last, username, extra = {}) => ({ id, first_name: first, last_name: last, username, name: `${first} ${last}`, email: `${username}@x`, account_type: 'standard', is_pi: true, ...extra });
    const candidates = [
        C(1, 'Ann', 'A', 'ann'),
        C(2, 'Bob', 'B', 'bob', { account_type: 'no_login' }),
        C(3, 'Cy', 'C', 'cy')
    ];
    test('the first PI added is primary; switching primary keeps exactly one; removing the primary promotes another', () => {
        let value = [];
        const onChange = jest.fn((v) => { value = v; });
        const { rerender } = render(<PiEditor value={value} onChange={onChange} candidates={candidates} />);
        clickChip('Not a PI of this group', 'Ann A');
        expect(value).toEqual([{ user_id: 1, is_primary: true }]);
        rerender(<PiEditor value={value} onChange={onChange} candidates={candidates} />);
        clickChip('Not a PI of this group', 'Bob B');
        expect(value).toEqual([{ user_id: 1, is_primary: true }, { user_id: 2, is_primary: false }]);
        rerender(<PiEditor value={value} onChange={onChange} candidates={candidates} />);
        dragChip('others', 'Primary PI', 'user', 2);
        expect(value.filter(p => p.is_primary).map(p => p.user_id)).toEqual([2]);
        rerender(<PiEditor value={value} onChange={onChange} candidates={candidates} />);
        clickChip('Primary PI', 'Bob B');
        expect(value).toEqual([{ user_id: 1, is_primary: true }]);
    });
    test('an already-chosen user is not offered again; no-login users are labelled', () => {
        render(<PiEditor value={[{ user_id: 1, is_primary: true }]} onChange={() => {}} candidates={candidates} />);
        const options = names('Not a PI of this group');
        expect(options.some(t => t.includes('Ann A'))).toBe(false);
        expect(options.some(t => t.includes('Bob B') && t.includes('no login'))).toBe(true);
    });
    test('only users whose job position is PI are offered, as "First Last (username)", sorted by first name then last name', () => {
        const mixed = [
            C(10, 'Zed', 'Zulu', 'zed'), C(11, 'amy', 'Young', 'amy'), C(12, 'Amy', 'Adams', 'amya'),
            C(13, 'Student', 'Person', 'stud', { is_pi: false }), C(14, 'Pat', 'NoPos', 'pat', { is_pi: undefined })
        ];
        render(<PiEditor value={[]} onChange={() => {}} candidates={mixed} />);
        const options = names('Not a PI of this group');
        expect(options).toEqual(['Amy Adams (amya)', 'amy Young (amy)', 'Zed Zulu (zed)']);
    });
    test('a PI already linked stays shown by name even when their position is not PI', () => {
        const cands = [C(20, 'Old', 'Timer', 'old', { is_pi: false })];
        render(<PiEditor value={[{ user_id: 20, is_primary: true }]} onChange={() => {}} candidates={cands} />);
        expect(names('Primary PI')).toEqual(['Old Timer (old)']);
    });
});
