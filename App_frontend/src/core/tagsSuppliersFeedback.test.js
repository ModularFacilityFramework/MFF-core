/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
// Tags, Suppliers and Feedback screens and the two pickers: what they send, and that every choice and half-typed form
// is still there after leaving and after a reload.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import TagsTab from './setup/TagsTab';
import SuppliersTab, { webLink } from './setup/SuppliersTab';
import Feedback from './Feedback';
import TagPicker from './components/TagPicker';
import SupplierPicker from './components/SupplierPicker';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p
}));
jest.mock('./context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };
    return { useAuth: () => auth };
});

const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
const plain = { user: { id: 7 }, roles: [{ role: 'facility_user' }] };
const TAGS = [
    { id: 1, name: 'Grids', created_by_name: 'Ann T', created_at: '2026-03-05T10:00:00Z', can_change: true },
    { id: 2, name: 'Buffers', created_by_name: null, created_at: '2026-01-02T10:00:00Z', can_change: false }
];
const SUPPLIERS = [
    { id: 5, name: 'Acme', short_name: null, website: 'acme.example', account_number: 'AC-1', country: 'UK', notes: '', is_active: true,
        tags: [{ id: 3, name: 'Gas', color: '#3498db' }], contacts: [{ id: 11, contact_name: 'Zed', email: 'z@example.org', phone: '', role: '', notes: '', is_primary: true }] },
    { id: 6, name: 'Old Co', is_active: false, tags: [], contacts: [] }
];
const ITEMS = [{ id: 4, title: 'Fridge', description: 'It leaks', type: 'complaint', category: 'equipment', rating: 2, status: 'submitted',
    response: null, is_anonymous: true, author_name: null, created_at: '2026-12-04T09:30:00' }];

let feedback;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    feedback = { staff: false, items: [] };
    api.get.mockImplementation(async (url) => {
        if (url === '/tags') return { data: TAGS };
        if (url === '/suppliers') return { data: SUPPLIERS };
        if (url === '/suppliers/tags') return { data: [{ id: 3, name: 'Gas', color: '#3498db' }] };
        if (url === '/suppliers/names') return { data: SUPPLIERS.map(({ id, name, is_active }) => ({ id, name, is_active, tags: [] })) };
        if (url === '/feedback') return { data: feedback };
        if (url === '/page-state') return { data: { state: {} } };
        return { data: [] };
    });
    api.post.mockResolvedValue({ data: { id: 9, name: 'New one', can_change: true } });
    api.put.mockResolvedValue({ data: {} });
    api.delete.mockResolvedValue({ data: {} });
});
const reload = (view, ui) => { view.unmount(); __resetPageStateForTests(); return render(ui); };
const rowNames = () => screen.getAllByRole('row').slice(1).map((r) => r.firstChild.textContent);

describe('tags', () => {
    test('sorted, dated day month year; the search text and a rename in progress survive a reload', async () => {
        const ui = <TagsTab />;
        let view = render(ui);
        await screen.findByText('Grids');
        expect(rowNames()).toEqual(['Buffers', 'Grids']);
        expect(screen.getByText(/05\/03\/2026/)).toBeInTheDocument();
        expect(screen.getAllByText('Rename')).toHaveLength(1);                 // only a tag this person may change
        fireEvent.change(screen.getByLabelText('Search tags'), { target: { value: 'gri' } });
        fireEvent.click(screen.getByRole('button', { name: 'Rename Grids' }));
        const dialog = screen.getByRole('dialog', { name: 'Rename Grids' });
        fireEvent.change(within(dialog).getByLabelText('New name of Grids'), { target: { value: 'Grids 2' } });
        view = reload(view, ui);
        await waitFor(() => expect(screen.getByLabelText('New name of Grids')).toHaveValue('Grids 2'));
        expect(screen.getByLabelText('Search tags')).toHaveValue('gri');
        expect(screen.queryByText('Buffers')).toBeNull();
        fireEvent.click(screen.getByText('Save'));
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/tags/1', { name: 'Grids 2' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    test('"Add a tag" opens a dialog: a half-typed name survives a reload, Cancel and Escape drop it, Save sends it and closes', async () => {
        const ui = <TagsTab />;
        let view = render(ui);
        fireEvent.click(await screen.findByRole('button', { name: 'Add a tag' }));
        expect(screen.getByRole('dialog', { name: 'New tag' })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'Half typed' } });
        view = reload(view, ui);
        await waitFor(() => expect(screen.getByLabelText('Tag name')).toHaveValue('Half typed'));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Add a tag' }));
        expect(screen.getByLabelText('Tag name')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'Dropped' } });
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'New tag' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Add a tag' }));
        expect(screen.getByLabelText('Tag name')).toHaveValue('');
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'Pipettes' } });
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/tags', { name: 'Pipettes' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        view.unmount();
    });

    test('a refusal is shown in the dialog, which stays open; the search box says when nothing matches', async () => {
        render(<TagsTab />);
        fireEvent.click(await screen.findByRole('button', { name: 'Add a tag' }));
        fireEvent.change(screen.getByLabelText('Tag name'), { target: { value: 'Grids' } });
        api.post.mockRejectedValueOnce({ response: { data: { error: 'That tag already exists.' } } });
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }));
        expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('That tag already exists.');
        expect(screen.getByLabelText('Tag name')).toHaveValue('Grids');
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search tags' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No tag matches.')).toBeInTheDocument();
    });

    test('the picker adds a new tag, picks an old one whatever the case, and takes one off', async () => {
        const onChange = jest.fn();
        render(<TagPicker value={[2, 99]} onChange={onChange} />);
        await screen.findByLabelText('Remove Buffers');
        const input = screen.getByLabelText('Tags');
        fireEvent.change(input, { target: { value: 'grids' } });
        fireEvent.click(screen.getByText('Add'));
        expect(onChange).toHaveBeenLastCalledWith([2, 99, 1], [TAGS[1], TAGS[0]]);
        expect(api.post).not.toHaveBeenCalled();
        fireEvent.change(input, { target: { value: 'New one' } });
        fireEvent.click(screen.getByText('Add'));
        await waitFor(() => expect(onChange.mock.calls[onChange.mock.calls.length - 1][0]).toEqual([2, 99, 9]));
        expect(api.post).toHaveBeenCalledWith('/tags', { name: 'New one' });
        fireEvent.click(screen.getByLabelText('Remove Buffers'));
        expect(onChange).toHaveBeenLastCalledWith([99], []);
    });
});

describe('suppliers', () => {
    test('inactive hidden until asked for; search reaches contacts; filters and the open form survive a reload', async () => {
        const ui = <SuppliersTab userData={admin} />;
        let view = render(ui);
        await screen.findByText('Acme');
        expect(screen.queryByText('Old Co')).toBeNull();
        fireEvent.click(screen.getByLabelText('Show inactive'));
        expect(screen.getByText('Old Co')).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Search suppliers'), { target: { value: 'z@example' } });
        expect(screen.queryByText('Old Co')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Edit Acme' }));
        expect(screen.getByRole('dialog', { name: 'Edit supplier' })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Supplier name *'), { target: { value: 'Acme Ltd' } });
        view = reload(view, ui);
        await waitFor(() => expect(screen.getByLabelText('Supplier name *')).toHaveValue('Acme Ltd'));
        expect(screen.getByLabelText('Show inactive')).toBeChecked();
        expect(screen.getByLabelText('Search suppliers')).toHaveValue('z@example');
        fireEvent.click(screen.getByText('Save supplier'));
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/suppliers/5', expect.objectContaining({
            name: 'Acme Ltd', tag_ids: [3], contacts: [expect.objectContaining({ id: 11, is_primary: true })]
        })));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    test('Cancel, the x and Escape close the supplier dialog without saving and drop what was typed', async () => {
        render(<SuppliersTab userData={admin} />);
        await screen.findByText('Acme');
        for (const close of [
            () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })),
            () => fireEvent.click(screen.getByRole('button', { name: 'Close' })),
            () => fireEvent.keyDown(screen.getByRole('dialog', { name: 'Edit supplier' }), { key: 'Escape' })
        ]) {
            fireEvent.click(screen.getByRole('button', { name: 'Edit Acme' }));
            expect(screen.getByLabelText('Supplier name *')).toHaveValue('Acme');
            fireEvent.change(screen.getByLabelText('Supplier name *'), { target: { value: 'Changed' } });
            close();
            expect(screen.queryByRole('dialog')).toBeNull();
        }
        expect(api.put).not.toHaveBeenCalled();
    });

    test('the search box above the list filters as you type and says when nothing matches', async () => {
        render(<SuppliersTab userData={admin} />);
        await screen.findByText('Acme');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search suppliers' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No supplier matches.')).toBeInTheDocument();
        expect(screen.queryByText('Acme')).toBeNull();
    });

    test('a supplier tag is added and edited in a dialog; Cancel drops the draft, Save sends it and closes', async () => {
        const ui = <SuppliersTab userData={admin} />;
        let view = render(ui);
        await screen.findByText('Acme');
        fireEvent.click(screen.getByRole('button', { name: /Supplier tags/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Add a supplier tag' }));
        fireEvent.change(screen.getByLabelText('Supplier tag name'), { target: { value: 'Half' } });
        view = reload(view, ui);
        await waitFor(() => expect(screen.getByLabelText('Supplier tag name')).toHaveValue('Half'));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Add a supplier tag' }));
        expect(screen.getByLabelText('Supplier tag name')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('Supplier tag name'), { target: { value: 'Dry ice' } });
        fireEvent.click(screen.getByRole('button', { name: 'Colour #2ecc71' }));
        fireEvent.click(screen.getByRole('button', { name: '+ Add tag' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/suppliers/tags', { name: 'Dry ice', color: '#2ecc71' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.click(screen.getByTitle('Change this tag'));
        expect(screen.getByRole('dialog', { name: 'Edit supplier tag' })).toBeInTheDocument();
        fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(api.put).not.toHaveBeenCalled();
    });

    test('a new supplier; only one contact is primary', async () => {
        render(<SuppliersTab userData={admin} />);
        fireEvent.click(await screen.findByText('+ Add supplier'));
        expect(screen.getByRole('dialog', { name: 'Add supplier' })).toBeInTheDocument();
        const form = screen.getByRole('form', { name: 'Add supplier' });
        fireEvent.change(screen.getByLabelText('Supplier name *'), { target: { value: 'New' } });
        fireEvent.click(within(form).getByText('+ Add contact'));
        fireEvent.click(within(form).getAllByText('Set primary')[0]);
        fireEvent.click(within(form).getAllByText('Set primary')[0]);   // now the second one's
        fireEvent.click(screen.getByText('Save supplier'));
        await waitFor(() => expect(api.post).toHaveBeenCalled());
        expect(api.post.mock.calls[0][1].contacts.map((c) => c.is_primary)).toEqual([false, true]);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    test('someone who does not keep suppliers is told so and nothing is asked for', () => {
        render(<SuppliersTab userData={plain} />);
        expect(screen.getByText(/kept by the facility staff/)).toBeInTheDocument();
        expect(api.get).not.toHaveBeenCalledWith('/suppliers');
    });

    test('only web addresses become links', () => {
        expect(webLink('acme.example')).toBe('https://acme.example');
        expect(webLink('http://a.example/x')).toBe('http://a.example/x');
        expect(webLink('javascript:alert(1)')).toBeNull();
        expect(webLink('data:text/html,x.y')).toBeNull();
    });

    test('the picker: inactive ones are not offered, the chosen one stays, a deleted one is said so', async () => {
        const onChange = jest.fn();
        const view = render(<SupplierPicker value={null} onChange={onChange} />);
        await screen.findByRole('option', { name: 'Acme' });
        expect(screen.queryByRole('option', { name: /Old Co/ })).toBeNull();
        fireEvent.change(screen.getByLabelText('Supplier'), { target: { value: '5' } });
        expect(onChange).toHaveBeenCalledWith(5, expect.objectContaining({ name: 'Acme' }));
        view.rerender(<SupplierPicker value={6} onChange={onChange} />);
        expect(screen.getByRole('option', { name: 'Old Co (inactive)' })).toBeInTheDocument();
        view.rerender(<SupplierPicker value={404} onChange={onChange} />);
        expect(screen.getByRole('option', { name: 'A deleted supplier' })).toBeInTheDocument();
    });
});

describe('feedback', () => {
    test('sent to the server; the draft is cleared and the sender is thanked', async () => {
        render(<Feedback userData={plain} />);
        fireEvent.click(screen.getByText('Send feedback', { selector: 'button[type="submit"]' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Please fill in the title and the description');
        fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'T' } });
        fireEvent.change(screen.getByLabelText('Description *'), { target: { value: 'D' } });
        fireEvent.click(screen.getByRole('radio', { name: '3 of 5' }));
        fireEvent.click(screen.getByLabelText('Send anonymously'));
        fireEvent.click(screen.getByText('Send feedback', { selector: 'button[type="submit"]' }));
        expect(await screen.findByRole('status')).toHaveTextContent('without your name');
        expect(api.post).toHaveBeenCalledWith('/feedback', { type: 'suggestion', category: 'general', title: 'T', description: 'D', rating: 3, anonymous: true });
        expect(screen.getByLabelText('Title *')).toHaveValue('');
    });

    test('staff: dates day month year, the open message and the answer being written survive a reload', async () => {
        feedback = { staff: true, items: ITEMS };
        const ui = <Feedback userData={admin} />;
        let view = render(ui);
        fireEvent.click(await screen.findByRole('tab', { name: 'All feedback (1)' }));
        expect(screen.getByText('04/12/2026 09:30')).toBeInTheDocument();
        expect(screen.getByText('Anonymous')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Fridge/ }));
        expect(screen.getByRole('dialog', { name: 'Fridge' })).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('Response'), { target: { value: 'Looking' } });
        fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'planned' } });
        view = reload(view, ui);
        await waitFor(() => expect(screen.getByLabelText('Response')).toHaveValue('Looking'));
        expect(screen.getByLabelText('Status')).toHaveValue('planned');
        fireEvent.click(screen.getByText('Save answer'));
        await waitFor(() => expect(api.put).toHaveBeenCalledWith('/feedback/4', { status: 'planned', response: 'Looking' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        fireEvent.change(screen.getByLabelText('Filter by status'), { target: { value: 'resolved' } });
        view = reload(view, ui);
        expect(await screen.findByText('No feedback matches.')).toBeInTheDocument();
        view.unmount();
    });

    test('Cancel and Escape close the message without saving and drop the answer being written; the search box filters', async () => {
        feedback = { staff: true, items: ITEMS };
        render(<Feedback userData={admin} />);
        fireEvent.click(await screen.findByRole('tab', { name: 'All feedback (1)' }));
        fireEvent.click(screen.getByRole('button', { name: /Fridge/ }));
        fireEvent.change(screen.getByLabelText('Response'), { target: { value: 'Typed' } });
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Fridge/ }));
        expect(screen.getByLabelText('Response')).toHaveValue('');
        fireEvent.change(screen.getByLabelText('Response'), { target: { value: 'Typed' } });
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Fridge' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(api.put).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search feedback' }), { target: { value: 'leaks' } });   // in the description
        expect(screen.getByRole('button', { name: /Fridge/ })).toBeInTheDocument();
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search feedback' }), { target: { value: 'zzz' } });
        expect(screen.getByText('No feedback matches.')).toBeInTheDocument();
    });

    test('a user reads the response and has no answer form', async () => {
        feedback = { staff: false, items: [{ ...ITEMS[0], is_anonymous: false, response: 'New seal ordered', status: 'planned' }] };
        render(<Feedback userData={plain} />);
        fireEvent.click(await screen.findByRole('tab', { name: 'My feedback (1)' }));
        fireEvent.click(screen.getByRole('button', { name: /Fridge/ }));
        expect(screen.getByText('New seal ordered')).toBeInTheDocument();
        expect(screen.queryByText('Save answer')).toBeNull();
    });
});
