/* eslint-disable testing-library/no-node-access */
// Announcements: adding and editing open a dialog over the page (Cancel, x and Escape drop the draft, Save calls the
// server and closes it); the picture is cropped in core's ImageCropper, uploaded and shown small beside the text; the
// search box above the list filters as you type and keeps its text.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import AnnouncementsTab from './AnnouncementsTab';
import { __resetPageStateForTests } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => `/files/${p}`, buildPublicAssetUrl: (p) => p
}));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));
// the real cropper needs a canvas, which the test browser has not: this one hands back a picture at once
jest.mock('./components/ImageCropper', () => {
    const Cropper = ({ file, aspect, maxWidth, onDone, onCancel }) => (
        <div role="dialog" aria-label="Crop the picture" data-aspect={aspect} data-max-width={maxWidth}>
            {file.name}
            <button type="button" onClick={() => onDone(new Blob(['x'], { type: 'image/jpeg' }), 'banner.jpg')}>Crop</button>
            <button type="button" onClick={onCancel}>Cancel crop</button>
        </div>
    );
    return { __esModule: true, default: Cropper };
});

let list;
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    list = [
        { id: 1, title: 'Shutdown', content: 'The lab is closed on Friday', weight: 5, status: 'active', image_file_id: 4, file_name: 'pic.jpg', attachments: [] },
        { id: 2, title: 'New rota', content: 'See the attached file', weight: 3, status: 'active', image_file_id: null, attachments: [] }
    ];
    api.get.mockImplementation(async (url) => (url === '/page-state' ? { data: { state: {} } } : { data: url === '/announcements/all' ? list : [] }));
    api.post.mockImplementation(async (url) => (url === '/files/upload'
        ? { data: { fileId: 9, file: { filename: 'cropped.jpg', originalName: 'banner.jpg', size: 100 } } }
        : { data: { success: true, id: 5 } }));
    api.put.mockResolvedValue({ data: { success: true } });
});

test('"+ New Announcement" opens a dialog; Cancel, the x and Escape close it and drop what was typed', async () => {
    render(<AnnouncementsTab />);
    for (const how of ['Cancel', 'Close', 'Escape']) {
        fireEvent.click(await screen.findByRole('button', { name: '+ New Announcement' }));
        const form = screen.getByRole('dialog', { name: 'Create Announcement' });
        fireEvent.change(within(form).getByLabelText('Title *'), { target: { value: 'Typed' } });
        if (how === 'Escape') fireEvent.keyDown(form, { key: 'Escape' });
        else fireEvent.click(within(form).getByRole('button', { name: how }));
        expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: '+ New Announcement' }));
    expect(within(screen.getByRole('dialog')).getByLabelText('Title *')).toHaveValue('');
    expect(api.post).not.toHaveBeenCalled();
});

test('a half-typed announcement is still open after leaving the page', async () => {
    const view = render(<AnnouncementsTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New Announcement' }));
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Half' } });
    view.unmount();
    render(<AnnouncementsTab />);
    expect(await screen.findByLabelText('Title *')).toHaveValue('Half');
});

test('"Edit" is on the announcement\'s own card; Save sends the change and closes the dialog', async () => {
    render(<AnnouncementsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit New rota' }));
    const form = screen.getByRole('dialog', { name: 'Edit Announcement' });
    expect(within(form).getByLabelText('Title *')).toHaveValue('New rota');
    fireEvent.change(within(form).getByLabelText('Title *'), { target: { value: 'Rota 2027' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/announcements/2',
        { title: 'Rota 2027', content: 'See the attached file', image_file_id: null, weight: 3, status: 'active', attachment_ids: [] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

test('a refusal is shown in the dialog, which stays open with what was typed', async () => {
    api.put.mockRejectedValueOnce({ response: { data: { error: 'Not allowed' } } });
    render(<AnnouncementsTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Shutdown' }));
    const form = screen.getByRole('dialog', { name: 'Edit Announcement' });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('Not allowed');
    expect(within(form).getByLabelText('Title *')).toHaveValue('Shutdown');
});

test('a picture is chosen, cropped 2 to 1, uploaded, shown small and sent with the announcement', async () => {
    render(<AnnouncementsTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New Announcement' }));
    fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'With picture' } });
    fireEvent.change(screen.getByLabelText('Content *'), { target: { value: 'Look' } });
    fireEvent.change(screen.getByLabelText('Image (optional)'), { target: { files: [new File(['x'], 'big.png', { type: 'image/png' })] } });
    const crop = await screen.findByRole('dialog', { name: 'Crop the picture' });
    expect(crop).toHaveAttribute('data-aspect', '2');
    expect(crop).toHaveAttribute('data-max-width', '1200');
    fireEvent.click(within(crop).getByRole('button', { name: 'Crop' }));
    const thumb = await screen.findByAltText('Chosen thumbnail');
    expect(thumb).toHaveAttribute('src', '/files/cropped.jpg');
    expect(api.post.mock.calls[0][0]).toBe('/files/upload');
    expect(api.post.mock.calls[0][1].get('file_category')).toBe('image');
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/announcements',
        { title: 'With picture', content: 'Look', image_file_id: 9, weight: 5, status: 'active', attachment_ids: [] }));
});

test('cancelling the crop uploads nothing and keeps the form', async () => {
    render(<AnnouncementsTab />);
    fireEvent.click(await screen.findByRole('button', { name: '+ New Announcement' }));
    fireEvent.change(screen.getByLabelText('Image (optional)'), { target: { files: [new File(['x'], 'big.png', { type: 'image/png' })] } });
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Crop the picture' })).getByRole('button', { name: 'Cancel crop' }));
    expect(screen.queryByRole('dialog', { name: 'Crop the picture' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Create Announcement' })).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
});

test('an announcement with a picture shows it as a small thumbnail beside its text', async () => {
    render(<AnnouncementsTab />);
    const thumb = await screen.findByAltText('Shutdown');
    expect(thumb).toHaveAttribute('src', '/files/pic.jpg');
    expect(thumb.style.width).toBe('80px');
});

test('the search box above the list filters as you type and its text is kept', async () => {
    const view = render(<AnnouncementsTab />);
    const box = await screen.findByRole('searchbox', { name: 'Search announcements' });
    fireEvent.change(box, { target: { value: 'friday' } });
    expect(screen.queryByText('New rota')).toBeNull();
    expect(screen.getByText('Shutdown')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No announcement matches.')).toBeTruthy();
    view.unmount();
    render(<AnnouncementsTab />);
    expect(await screen.findByRole('searchbox', { name: 'Search announcements' })).toHaveValue('zzz');
});
