// Advanced Search uses core's search box (its text kept per user) and says "Search saved" on the page, not in a browser
// popup; Reports says an export failed on the page, not in a popup.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import SearchPage from './SearchPage';
import ReportsPage from './ReportsPage';
import api from './api/client';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    window.alert = jest.fn();
});

test('search: the keywords are in core\'s search box, kept per user; Enter and Search run it', async () => {
    api.get.mockImplementation((url) => Promise.resolve({ data: url === '/search' ? { users: { total: 1, items: [{ id: 1, username: 'ann', first_name: 'Ann', last_name: 'Person', email: 'a@x', status: 'active' }] } } : { items: [] } }));
    const view = render(<SearchPage />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search keywords' }), { target: { value: 'ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/search', { params: { q: 'ann', entity: 'all', page: 1, limit: 10 } }));
    expect(await screen.findByText('Users (1)')).toBeInTheDocument();
    view.unmount();
    render(<SearchPage />);
    expect(screen.getByRole('searchbox', { name: 'Search keywords' })).toHaveValue('ann');
});

test('search: Save says so on the page, with no popup; a refusal is shown on the page', async () => {
    api.get.mockResolvedValue({ data: { items: [] } });
    api.post.mockResolvedValueOnce({ data: { success: true } }).mockRejectedValueOnce(new Error('no'));
    render(<SearchPage />);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search keywords' }), { target: { value: 'ann' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Search saved');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to save search');
    expect(window.alert).not.toHaveBeenCalled();
});

test('reports: a failed export is said on the page, with no popup', async () => {
    api.get.mockImplementation((url) => (url === '/reports/users-summary'
        ? Promise.resolve({ data: { usersByStatus: [{ status: 'active', count: 2 }], usersByRole: [{ role: 'administrator', count: 1 }] } })
        : url === '/reports/files-summary' ? Promise.resolve({ data: { filesByType: [] } }) : Promise.reject(new Error('no'))));
    render(<ReportsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Export Users CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Export failed');
    expect(window.alert).not.toHaveBeenCalled();
});
