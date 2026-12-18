import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import EmbeddedApp from './EmbeddedApp';
import api from '../api/client';

jest.mock('../api/client', () => ({ __esModule: true, default: { post: jest.fn() } }));

beforeEach(() => api.post.mockReset());

test('asks the module for a ticket and shows the program in a frame', async () => {
    api.post.mockResolvedValue({ data: { url: 'https://apps.example:8444/api/m/app/?ticket=abc' } });
    render(<EmbeddedApp ticketPath="/m/app-ticket" to="/projects" title="Program" />);
    expect(screen.getByText(/Opening Program/)).toBeTruthy();
    const frame = await screen.findByTitle('Program');
    expect(frame.getAttribute('src')).toBe('https://apps.example:8444/api/m/app/?ticket=abc');
    expect(api.post).toHaveBeenCalledWith('/m/app-ticket', { to: '/projects' });
    expect(frame.getAttribute('sandbox')).toContain('allow-same-origin');
});

test('says what the server said when it refuses', async () => {
    api.post.mockRejectedValue({ response: { data: { error: 'The apps address is not set up.' } } });
    render(<EmbeddedApp ticketPath="/m/app-ticket" />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The apps address is not set up.'));
    expect(api.post).toHaveBeenCalledWith('/m/app-ticket', {});
});
