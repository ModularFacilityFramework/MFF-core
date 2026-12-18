import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import EmbeddedApp, { insideOf } from './EmbeddedApp';
import api from '../api/client';

jest.mock('../api/client', () => ({ __esModule: true, default: { post: jest.fn() } }));
// the page-state helper, kept in memory here (its own tests are elsewhere)
const mockStore = {};
jest.mock('../hooks/usePageState', () => {
    const React = require('react');
    return {
        usePageState: (key, def) => {
            const [, force] = React.useReducer((n) => n + 1, 0);
            const set = React.useCallback((v) => { mockStore[key] = v; force(); }, [key]);
            return [key in mockStore ? mockStore[key] : def, set];
        }
    };
});

beforeEach(() => { api.post.mockReset(); Object.keys(mockStore).forEach((k) => delete mockStore[k]); });

const tell = (frame, origin, path) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { mffEmbed: 'location', path }, origin, source: frame.contentWindow }));
});

test('asks the module for a ticket and shows the program in a frame', async () => {
    api.post.mockResolvedValue({ data: { url: 'https://apps.example:8444/api/m/app/?ticket=abc', base: '/api/m/app' } });
    render(<EmbeddedApp ticketPath="/m/app-ticket" to="/projects" title="Program" />);
    expect(screen.getByText(/Opening Program/)).toBeTruthy();
    const frame = await screen.findByTitle('Program');
    expect(frame.getAttribute('src')).toBe('https://apps.example:8444/api/m/app/?ticket=abc');
    expect(api.post).toHaveBeenCalledWith('/m/app-ticket', { to: '/projects' });
    expect(frame.getAttribute('sandbox')).toContain('allow-same-origin');
});

test('says what the server said when it refuses', async () => {
    api.post.mockRejectedValue({ response: { status: 409, data: { error: 'The apps address is not set up.' } } });
    render(<EmbeddedApp ticketPath="/m/app-ticket" />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('The apps address is not set up.'));
    expect(api.post).toHaveBeenCalledWith('/m/app-ticket', {});
});

test('keeps where the person went in the program, and opens there next time', async () => {
    api.post.mockResolvedValue({ data: { url: 'https://apps.example:8444/api/m/app/?ticket=abc', base: '/api/m/app' } });
    const first = render(<EmbeddedApp ticketPath="/m/app-ticket" title="Program" />);
    const frame = await screen.findByTitle('Program');
    expect(api.post).toHaveBeenLastCalledWith('/m/app-ticket', {});
    // a message from something else is not believed
    tell({ contentWindow: {} }, 'https://apps.example:8444', '/api/m/app/other');
    tell(frame, 'https://evil.example', '/api/m/app/other');
    tell(frame, 'https://apps.example:8444', '/elsewhere');
    expect(mockStore['core.embedded./m/app-ticket']).toBeUndefined();
    tell(frame, 'https://apps.example:8444', '/api/m/app/projects/3?tab=a#x');
    expect(mockStore['core.embedded./m/app-ticket']).toBe('/projects/3?tab=a');
    // moving inside the program does not ask for another ticket
    expect(api.post).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<EmbeddedApp ticketPath="/m/app-ticket" title="Program" />);
    await screen.findByTitle('Program');
    expect(api.post).toHaveBeenLastCalledWith('/m/app-ticket', { to: '/projects/3?tab=a' });
});

test('an address kept from before that the program refuses is forgotten and the program opens at its start', async () => {
    mockStore['core.embedded./m/app-ticket'] = '/gone';
    api.post.mockRejectedValueOnce({ response: { status: 400, data: { error: 'no' } } });
    api.post.mockResolvedValueOnce({ data: { url: 'https://apps.example:8444/', base: '' } });
    render(<EmbeddedApp ticketPath="/m/app-ticket" title="Program" />);
    await screen.findByTitle('Program');
    expect(api.post.mock.calls.map((c) => c[1])).toEqual([{ to: '/gone' }, {}]);
    expect(mockStore['core.embedded./m/app-ticket']).toBe('');
});

test('insideOf: the address inside the program, or null', () => {
    expect(insideOf('/api/m/app/a/b?c=1#d', '/api/m/app')).toBe('/a/b?c=1');
    expect(insideOf('/api/m/app', '/api/m/app')).toBe('');
    expect(insideOf('/api/m/app/', '/api/m/app')).toBe('');
    expect(insideOf('/api/m/application', '/api/m/app')).toBeNull();
    expect(insideOf('/other', '/api/m/app')).toBeNull();
    expect(insideOf('/x/y', '')).toBe('/x/y');
    expect(insideOf('//evil', '')).toBeNull();
    expect(insideOf('/__mff/open', '')).toBeNull();
    expect(insideOf('/a b', '')).toBeNull();
    expect(insideOf(5, '')).toBeNull();
});
