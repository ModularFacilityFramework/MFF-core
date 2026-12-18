// Support tickets: a new ticket, a response and the details of a ticket each open a dialog over the page (Cancel, the x and
// Escape drop what was typed; the buttons call the server and close it), and the search box filters the list.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import Tickets from './Tickets';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const ticket = (id, title, extra = {}) => ({
    id, title, status: 'open', priority: 'low', category: 'technical', description: `About ${title}`, assigned_to: 'Unassigned',
    created_at: '2026-03-04T10:30:00', user_name: 'Ann Person', user_email: 'ann@x', ...extra
});
const admin = { user: { id: 7 }, roles: [{ role: 'administrator' }] };
let tickets;

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    tickets = [ticket(1, 'Printer jammed'), ticket(2, 'Login fails', { user_name: 'Ben Person' })];
    api.get.mockImplementation((url) => Promise.resolve({ data: url === '/tickets' ? tickets : [] }));
    api.post.mockResolvedValue({ data: { success: true } });
});

test('"+ New Ticket" opens a dialog; Cancel, the x and Escape drop what was typed; Create saves and closes', async () => {
    render(<Tickets userData={admin} />);
    for (const how of ['Cancel', 'Close', 'Escape']) {
        fireEvent.click(await screen.findByRole('button', { name: '+ New Ticket' }));
        const form = screen.getByRole('dialog', { name: 'Create New Ticket' });
        fireEvent.change(within(form).getByLabelText('Title *'), { target: { value: 'Typed' } });
        if (how === 'Escape') fireEvent.keyDown(form, { key: 'Escape' });
        else fireEvent.click(within(form).getByRole('button', { name: how }));
        expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: '+ New Ticket' }));
    const form = screen.getByRole('dialog', { name: 'Create New Ticket' });
    expect(within(form).getByLabelText('Title *')).toHaveValue('');
    fireEvent.click(within(form).getByRole('button', { name: 'Create Ticket' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Please fill in all required fields');
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.change(within(form).getByLabelText('Title *'), { target: { value: 'Fridge' } });
    fireEvent.change(within(form).getByLabelText('Description *'), { target: { value: 'Too warm' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Create Ticket' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/tickets', { title: 'Fridge', category: 'technical', priority: 'medium', description: 'Too warm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a half-typed ticket is still open after leaving the page', async () => {
    const view = render(<Tickets userData={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New Ticket' }));
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Half' } });
    view.unmount();
    render(<Tickets userData={admin} />);
    expect(await screen.findByLabelText('Title *')).toHaveValue('Half');
});

test('"Add Response" opens a dialog with no browser prompt; Cancel drops the text, Add Response sends it and closes', async () => {
    window.prompt = jest.fn();
    render(<Tickets userData={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add response to ticket 1' }));
    let form = screen.getByRole('dialog', { name: 'Respond to ticket #1' });
    fireEvent.change(within(form).getByLabelText('Your response'), { target: { value: 'draft' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add response to ticket 1' }));
    form = screen.getByRole('dialog', { name: 'Respond to ticket #1' });
    expect(within(form).getByLabelText('Your response')).toHaveValue('');
    fireEvent.change(within(form).getByLabelText('Your response'), { target: { value: 'Engineer called' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add Response' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/tickets/1/response', { response: 'Engineer called' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(window.prompt).not.toHaveBeenCalled();
});

test('"View Details" opens a dialog with the ticket, not a browser alert; Escape closes it', async () => {
    window.alert = jest.fn();
    render(<Tickets userData={admin} />);
    fireEvent.click(await screen.findByRole('button', { name: 'View details of ticket 2' }));
    const details = screen.getByRole('dialog', { name: 'Ticket #2' });
    expect(details.textContent).toContain('Login fails');
    expect(details.textContent).toContain('Ben Person');
    expect(details.textContent).toContain('04/03/2026 10:30');
    fireEvent.keyDown(details, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.alert).not.toHaveBeenCalled();
});

test('the search box above the list filters as you type and its text is kept', async () => {
    const view = render(<Tickets userData={admin} />);
    const box = await screen.findByRole('searchbox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'ben' } });
    expect(screen.queryByRole('heading', { name: /Printer jammed/ })).toBeNull();
    expect(screen.getByRole('heading', { name: /Login fails/ })).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No ticket matches.')).toBeTruthy();
    view.unmount();
    render(<Tickets userData={admin} />);
    expect(await screen.findByRole('searchbox', { name: 'Search tickets' })).toHaveValue('zzz');
});
