/* eslint-disable testing-library/no-node-access */
// Files: "Upload a file" and "Edit" open a dialog over the page (Cancel, the x and Escape drop what was typed; the buttons
// call the server and close it), who can open a file is chosen in the boxes of names, and core's search box filters the list.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import FileUploadTab from './FileUploadTab';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), patch: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => `/files/${p}`, buildPublicAssetUrl: (p) => p
}));
jest.mock('./context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };
    return { useAuth: () => auth };
});
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const file = (id, name, extra = {}) => ({
    id, file_name: `x${id}.pdf`, original_name: name, description: `About ${name}`, file_category: 'document', roles: [], file_size: 2048,
    first_name: 'Ann', last_name: 'Person', upload_timestamp: '2026-03-04T10:30:00', ...extra
});
let files;

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    window.__profileHydrated = true;
    files = [file(1, 'Rota.pdf', { roles: ['facility_staff'] }), file(2, 'Manual.pdf', { description: 'Pipette manual' })];
    api.get.mockImplementation((url) => Promise.resolve({
        data: url === '/files' ? files : url === '/files/available-roles' ? { success: true, roles: ['facility_staff', 'facility_user'] } : {}
    }));
    api.post.mockResolvedValue({ data: { fileId: 3 } });
    api.patch.mockResolvedValue({ data: { success: true } });
    api.delete.mockResolvedValue({ data: { success: true } });
});

const pick = (form) => fireEvent.change(within(form).getByLabelText('File to upload'), { target: { files: [new File(['x'], 'New.pdf', { type: 'application/pdf' })] } });

test('"Upload a file" opens a dialog; Cancel, the x and Escape drop what was typed and chosen', async () => {
    render(<FileUploadTab />);
    for (const how of ['Cancel', 'Close', 'Escape']) {
        fireEvent.click(await screen.findByRole('button', { name: 'Upload a file' }));
        const form = screen.getByRole('dialog', { name: 'Upload a file' });
        fireEvent.change(within(form).getByLabelText('Description:'), { target: { value: 'typed' } });
        pick(form);
        if (how === 'Escape') fireEvent.keyDown(form, { key: 'Escape' });
        else fireEvent.click(within(form).getByRole('button', { name: how }));
        expect(screen.queryByRole('dialog')).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Upload a file' }));
    const form = screen.getByRole('dialog', { name: 'Upload a file' });
    expect(within(form).getByLabelText('Description:')).toHaveValue('');
    expect(within(form).getByRole('button', { name: 'Upload File' })).toBeDisabled();
    expect(api.post).not.toHaveBeenCalled();
});

test('Upload File sends the chosen file with its category and description, then closes the dialog and says so', async () => {
    render(<FileUploadTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload a file' }));
    const form = screen.getByRole('dialog', { name: 'Upload a file' });
    fireEvent.change(within(form).getByLabelText('File Category:'), { target: { value: 'manual' } });
    fireEvent.change(within(form).getByLabelText('Description:'), { target: { value: 'Pipettes' } });
    pick(form);
    fireEvent.click(within(form).getByRole('button', { name: 'Upload File' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/files/upload', expect.any(FormData), expect.anything()));
    const sent = api.post.mock.calls[0][1];
    expect(sent.get('file_category')).toBe('manual');
    expect(sent.get('description')).toBe('Pipettes');
    expect(sent.get('file').name).toBe('New.pdf');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('status')).toHaveTextContent('New.pdf: File uploaded successfully');
});

test('a refused upload is shown in the dialog, which stays open', async () => {
    api.post.mockRejectedValueOnce({ response: { data: { error: 'File type not allowed' } } });
    render(<FileUploadTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload a file' }));
    const form = screen.getByRole('dialog', { name: 'Upload a file' });
    pick(form);
    fireEvent.click(within(form).getByRole('button', { name: 'Upload File' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('File type not allowed');
    expect(screen.getByRole('dialog', { name: 'Upload a file' })).toBeTruthy();
});

test('"Edit" is on the file\'s own row; Cancel drops what was typed; Save sends the change, the roles chosen in the boxes, and closes', async () => {
    render(<FileUploadTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Manual.pdf' }));
    let form = screen.getByRole('dialog', { name: 'Edit File' });
    fireEvent.change(within(form).getByLabelText('Description:'), { target: { value: 'Other' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Manual.pdf' }));
    form = screen.getByRole('dialog', { name: 'Edit File' });
    expect(within(form).getByLabelText('Description:')).toHaveValue('Pipette manual');
    fireEvent.change(within(form).getByLabelText('Description:'), { target: { value: 'Pipette manual v2' } });
    // a click on a role in "not in" adds it
    fireEvent.click(await within(form).findByText((_, el) => el.tagName === 'SPAN' && el.getAttribute('draggable') === 'true' && el.textContent.includes('facility_user')));
    fireEvent.click(within(form).getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/files/2', { file_category: 'document', description: 'Pipette manual v2' }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/files/2/roles', { roles: ['facility_user'] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('row', { name: /Manual\.pdf.*Pipette manual v2.*facility_user/ })).toBeTruthy();
});

test('a half-typed edit is still open after leaving the page', async () => {
    const view = render(<FileUploadTab />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Rota.pdf' }));
    fireEvent.change(screen.getByLabelText('Description:'), { target: { value: 'Half' } });
    view.unmount();
    render(<FileUploadTab />);
    expect(await screen.findByLabelText('Description:')).toHaveValue('Half');
});

test('the search box above the list filters as you type and its text is kept', async () => {
    const view = render(<FileUploadTab />);
    const box = await screen.findByRole('searchbox', { name: 'Search files' });
    fireEvent.change(box, { target: { value: 'pipette' } });
    expect(screen.queryByText('Rota.pdf')).toBeNull();
    expect(screen.getByText('Manual.pdf')).toBeTruthy();
    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(screen.getByText('No file matches.')).toBeTruthy();
    view.unmount();
    render(<FileUploadTab />);
    expect(await screen.findByRole('searchbox', { name: 'Search files' })).toHaveValue('zzz');
});
