// A module must not see "no access" because the server was briefly unreachable.
import React from 'react';
import { render, screen, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useModuleAccess } from './useModuleAccess';
import { resetModules } from '../config/modules';
import api from '../api/client';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn() } }));

function Probe() {
    const { loading, visible, unreachable } = useModuleAccess('abcfold');
    return <div data-testid="s">{`loading=${loading} visible=${visible} unreachable=${unreachable}`}</div>;
}
const settle = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };

beforeEach(() => { jest.useFakeTimers(); jest.spyOn(console, 'error').mockImplementation(() => {}); api.get.mockReset(); act(() => resetModules()); });
afterEach(() => { act(() => resetModules()); jest.useRealTimers(); jest.restoreAllMocks(); });

test('server down: stays loading (not "no access"), says unreachable; when back, the module is visible', async () => {
    api.get.mockImplementation(() => Promise.reject(new Error('Network Error')));
    render(<Probe />);
    await settle();
    expect(screen.getByTestId('s')).toHaveTextContent('loading=true visible=false unreachable=true');

    api.get.mockImplementation(() => Promise.resolve({ data: [{ id: 'abcfold', pages: null }] }));
    await act(async () => { jest.advanceTimersByTime(2000); });
    await settle();
    expect(screen.getByTestId('s')).toHaveTextContent('loading=false visible=true unreachable=false');
});

test('a real list without the module really means not visible', async () => {
    api.get.mockImplementation(() => Promise.resolve({ data: [{ id: 'slurm', pages: null }] }));
    render(<Probe />);
    await settle();
    expect(screen.getByTestId('s')).toHaveTextContent('loading=false visible=false unreachable=false');
});
