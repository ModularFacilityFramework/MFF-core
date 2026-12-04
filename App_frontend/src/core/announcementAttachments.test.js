/* eslint-disable testing-library/no-node-access, testing-library/render-result-naming-convention */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import AnnouncementsTab from './AnnouncementsTab';
import AnnouncementBanner from './components/AnnouncementBanner';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => `/files/${p}`, buildPublicAssetUrl: (p) => p
}));
jest.mock('./context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };
    return { useAuth: () => auth };
});

const FILE = { id: 3, file_name: 'x1.pdf', original_name: 'Rota.pdf', file_size: 2048 };
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: {} } } : { data: [] }));
    api.post.mockImplementation(async (url) => (url === '/files/upload'
        ? { data: { fileId: 3, file: { filename: 'x1.pdf', originalName: 'Rota.pdf', size: 2048 } } }
        : { data: { success: true, id: 1 } }));
});

const openForm = async () => {
    fireEvent.click(await screen.findByText('+ New Announcement'));
    const input = screen.getByLabelText('Attachments (optional)');
    fireEvent.change(input, { target: { files: [new File(['x'], 'Rota.pdf', { type: 'application/pdf' })] } });
    await screen.findByText('Rota.pdf');
};

test('an attached file stays in the draft over a reload and is sent with the announcement', async () => {
    let view = render(<AnnouncementsTab />);
    await openForm();
    fireEvent.change(document.querySelector('textarea'), { target: { value: 'New rota' } });
    fireEvent.change(document.querySelector('input[type="text"]'), { target: { value: 'Rota' } });
    view.unmount(); __resetPageStateForTests(); view = render(<AnnouncementsTab />);
    expect(await screen.findByText('Rota.pdf')).toHaveAttribute('href', '/files/x1.pdf');
    fireEvent.click(screen.getByText('Create'));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/announcements',
        { title: 'Rota', content: 'New rota', image_file_id: null, weight: 5, status: 'active', attachment_ids: [3] }));
});

test('a file can be taken off; one deleted meanwhile is named and taken off', async () => {
    render(<AnnouncementsTab />);
    await openForm();
    fireEvent.click(screen.getByLabelText('Remove Rota.pdf'));
    expect(screen.queryByText('Rota.pdf')).toBeNull();

    fireEvent.change(screen.getByLabelText('Attachments (optional)'), { target: { files: [new File(['x'], 'Rota.pdf')] } });
    await screen.findByText('Rota.pdf');
    fireEvent.change(document.querySelector('textarea'), { target: { value: 'c' } });
    fireEvent.change(document.querySelector('input[type="text"]'), { target: { value: 't' } });
    api.post.mockRejectedValueOnce({ response: { data: { error: 'An attached file no longer exists', missing: [3] } } });
    fireEvent.click(screen.getByText('Create'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rota.pdf no longer exists and was taken off');
    expect(screen.queryByRole('link', { name: 'Rota.pdf' })).toBeNull();
});

test('the banner shows a paperclip that lists the files', () => {
    render(<AnnouncementBanner announcements={[{ id: 1, title: 'Rota', content: 'New rota', attachments: [FILE] }]} />);
    fireEvent.click(screen.getByLabelText('Attached files (1)'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Rota.pdf2 kB');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
});

test('no paperclip when nothing is attached', () => {
    render(<AnnouncementBanner announcements={[{ id: 1, title: 'T', content: 'c' }]} />);
    expect(screen.queryByLabelText(/Attached files/)).toBeNull();
});
