import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import OpenApp from './OpenApp';
import api from './api/client';

jest.mock('./api/client', () => ({ __esModule: true, default: { post: jest.fn() } }));

const originalLocation = window.location;
beforeEach(() => {
    api.post.mockReset();
    delete window.location;
    window.location = { replace: jest.fn() };
});
afterEach(() => { window.location = originalLocation; });

const show = (search) => render(<MemoryRouter initialEntries={[`/open-app${search}`]}><OpenApp /></MemoryRouter>);

test('asks for the address and goes there in the same tab', async () => {
    api.post.mockResolvedValue({ data: { url: 'http://localhost:5555/__mff/open?ticket=t' } });
    show('?module=ccp4cloud&return=http%3A%2F%2Flocalhost%3A5555');
    await waitFor(() => expect(window.location.replace).toHaveBeenCalledWith('http://localhost:5555/__mff/open?ticket=t'));
    expect(api.post).toHaveBeenCalledWith('/open-app', { module: 'ccp4cloud', return: 'http://localhost:5555' });
});

test('says so in plain words when the person may not use the program', async () => {
    api.post.mockRejectedValue({ response: { status: 404, data: { error: 'Not found' } } });
    show('?module=ccp4cloud&return=http%3A%2F%2Flocalhost%3A5555');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/not available to you/);
    expect(window.location.replace).not.toHaveBeenCalled();
});
