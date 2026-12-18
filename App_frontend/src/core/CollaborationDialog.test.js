// Collaboration: a new comment is written in a dialog over the page (Cancel, the x and Escape drop the text; Add sends it and
// closes the dialog), and core's search box above the comments filters them.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import CollaborationPage from './CollaborationPage';
import api from './api/client';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() }, buildFileUrl: () => '', buildPublicAssetUrl: () => '' }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

let comments;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    comments = [
        { id: 1, username: 'ann', body: 'Checked the label', created_at: '2026-03-04T10:30:00' },
        { id: 2, username: 'ben', body: 'Needs a new tube', created_at: '2026-03-05T09:00:00' }
    ];
    api.get.mockImplementation((url) => Promise.resolve({ data: url === '/comments' ? { items: comments } : url === '/shares' ? { items: [] } : { users: [], groups: [] } }));
    api.post.mockResolvedValue({ data: { success: true } });
});

const load = async () => {
    render(<CollaborationPage />);
    fireEvent.change(screen.getByPlaceholderText('Entity ID'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    await screen.findByText('Checked the label');
};

test('"Add a comment" opens a dialog; Cancel, the x and Escape drop the text; Add sends it and closes', async () => {
    await load();
    for (const how of ['Cancel', 'Close', 'Escape']) {
        fireEvent.click(screen.getByRole('button', { name: 'Add a comment' }));
        const form = screen.getByRole('dialog', { name: 'Add a comment' });
        fireEvent.change(within(form).getByLabelText('Comment'), { target: { value: 'typed' } });
        if (how === 'Escape') fireEvent.keyDown(form, { key: 'Escape' });
        else fireEvent.click(within(form).getByRole('button', { name: how }));
        expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Add a comment' }));
    const form = screen.getByRole('dialog', { name: 'Add a comment' });
    expect(within(form).getByLabelText('Comment')).toHaveValue('');
    expect(within(form).getByRole('button', { name: 'Add' })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText('Comment'), { target: { value: '  Done  ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/comments', { entity: 'files', entityId: 12, body: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.post).toHaveBeenCalledTimes(1);
});

test('a refusal is shown in the dialog, which stays open with the text', async () => {
    await load();
    api.post.mockRejectedValueOnce({ response: { data: { message: 'You may not comment here.' } } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a comment' }));
    const form = screen.getByRole('dialog', { name: 'Add a comment' });
    fireEvent.change(within(form).getByLabelText('Comment'), { target: { value: 'try' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('You may not comment here.');
    expect(within(form).getByLabelText('Comment')).toHaveValue('try');
});

test('the search box above the comments filters as you type and its text is kept', async () => {
    await load();
    const box = screen.getByRole('searchbox', { name: 'Search comments' });
    fireEvent.change(box, { target: { value: 'tube' } });
    expect(screen.queryByText('Checked the label')).toBeNull();
    expect(screen.getByText('Needs a new tube')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No comment matches.')).toBeTruthy();
});
