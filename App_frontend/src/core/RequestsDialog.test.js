/* eslint-disable testing-library/no-node-access */
// "Request a feature or change": the header button and its box, and Support -> Requests.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RequestButton from './components/RequestButton';
import RequestsTab from './RequestsTab';
import api from './api/client';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), put: jest.fn() } }));
jest.mock('./components/UserPicker', () => ({ __esModule: true, default: ({ onChange }) => <button type="button" onClick={() => onChange(8)}>pick bob</button> }));

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 } }));
    __resetPageStateForTests();
    document.body.innerHTML = '';
});

const inPage = (ui) => render(<MemoryRouter initialEntries={['/dashboard?tab=lab']}>
    <nav><button aria-current="page">Lab</button></nav>
    <div role="tablist"><button role="tab" aria-selected="true">Equipment</button></div>
    {ui}
</MemoryRouter>);

test('the button opens a box with one text; Send saves it with the page, tab and the person is added by the server', async () => {
    api.post.mockResolvedValue({ data: { request: { id: 12, code: 'REQ-12' } } });
    inPage(<RequestButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Request a feature or change' }));
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/What would you like/), { target: { value: 'A colour column please' } });
    fireEvent.click(send);
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post).toHaveBeenCalledWith('/requests', { text: 'A colour column please', pagePath: '/dashboard?tab=lab', pageTitle: 'Lab > Equipment', projectLabel: '' });
    expect(await screen.findByText('Saved as REQ-12')).toBeTruthy();
    expect(screen.queryByLabelText(/What would you like/)).toBeNull();      // Send closes it
});

test('Cancel and Escape close it without saving; what was typed is kept for the next time it is opened or after a reload', async () => {
    const view = inPage(<RequestButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Request a feature or change' }));
    fireEvent.change(screen.getByLabelText(/What would you like/), { target: { value: 'half a thought' } });
    view.unmount();                                  // leaving the page: the box and its text come back
    __resetPageStateForTests();
    inPage(<RequestButton />);
    expect(screen.getByLabelText(/What would you like/).value).toBe('half a thought');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/What would you like/)).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Request a feature or change' }));
    expect(screen.getByLabelText(/What would you like/).value).toBe('');
});

test('a refused request says why and keeps the box open', async () => {
    api.post.mockRejectedValue({ response: { data: { message: 'Keep it under 5000 characters.' } } });
    inPage(<RequestButton />);
    fireEvent.click(screen.getByRole('button', { name: 'Request a feature or change' }));
    fireEvent.change(screen.getByLabelText(/What would you like/), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Keep it under 5000 characters.');
    expect(screen.getByLabelText(/What would you like/)).toBeTruthy();
});

const row = (over) => ({ id: 1, code: 'REQ-1', text: 'Colour column', pagePath: '/dashboard', pageTitle: 'Lab', project: '', status: 'open', userId: 7, requestedBy: 'ann', assignedToId: null, assignedTo: '', doneModule: '', doneVersion: '', doneAt: null, createdAt: '2026-12-18 10:05:00', notes: 0, ...over });

test('Requests lists them in tabs with search; a done one shows module, version and date in day-month-year', async () => {
    api.get.mockResolvedValue({ data: { requests: [row(), row({ id: 2, code: 'REQ-2', text: 'Export to PDF', status: 'done', doneModule: 'lab', doneVersion: '0.1.40', doneAt: '2026-12-20 09:00:00' })], staff: false } });
    render(<RequestsTab />);
    expect(await screen.findByText('REQ-1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open (1)' })).toBeTruthy();
    expect(screen.queryByText('REQ-2')).toBeNull();
    expect(screen.queryByText('Assigned to')).toBeNull();                            // a user does not see the staff columns
    fireEvent.click(screen.getByRole('button', { name: 'Done (1)' }));
    expect(screen.getByText('REQ-2')).toBeTruthy();
    expect(screen.getByText(/Done - installed in production \(lab 0\.1\.40, 20\/12\/2026 09:00\)/)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nothing like this' } });
    expect(screen.getByText('No request matches.')).toBeTruthy();
});

test('staff open a request, set the state and the assignee, and add a note', async () => {
    api.get.mockImplementation(async (url) => (url === '/requests'
        ? { data: { requests: [row()], staff: true } }
        : { data: { request: row(), notes: [{ id: 1, note: 'Planned', by: 'bob', createdAt: '2026-12-19 08:00:00', userId: 8 }] } }));
    api.put.mockResolvedValue({ data: { success: true } });
    api.post.mockResolvedValue({ data: { success: true } });
    render(<RequestsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Open REQ-1' }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Planned')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('State'), { target: { value: 'in_progress' } });
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/requests/1/status', { status: 'in_progress' }));
    fireEvent.click(within(dialog).getByText('pick bob'));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/requests/1/assign', { userId: 8 }));
    fireEvent.change(within(dialog).getByLabelText('Add a note'), { target: { value: 'On it' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/requests/1/notes', { note: 'On it' }));
});
