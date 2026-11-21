/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// Modules page: "Update all" sits above the per-module buttons, asks ONE confirm listing the modules and versions, and
// starts one job; cancelling starts nothing; the results of a finished update (with failures) stay on screen.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PreferencesTab from './PreferencesTab';
import { setPageState, __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p, errorMessage: (e) => String((e && e.message) || e)
}));
jest.mock('../config/appConfig', () => ({ getConfigSync: () => ({ apiBasePath: '/api' }), getConfig: async () => ({}) }));
const MODS = [{ id: 'slurm', label: 'SLURM', version: '1.0.0', requires: [] }, { id: 'desk', label: 'Desk', version: '0.2.0', requires: [] }];
jest.mock('../config/modules', () => ({ getModules: async () => MODS, onModulesChanged: () => () => {}, getModulesSync: () => MODS, getModulesStatus: () => ({ unreachable: false }), onModulesStatusChanged: () => () => {} }));

const dev = { user: { id: 1 }, roles: [{ role: 'developer' }] };
let job;
function setup(preview) {
    api.get.mockImplementation(async (url) => {
        if (url === '/modules-management/update-all/preview') return { data: { success: true, ...preview } };
        if (url === '/modules-management/job') return { data: { job } };
        if (url === '/modules-management/available') return { data: { available: [] } };
        if (url === '/modules-management/access-summary') return { data: {} };
        return { data: [] };
    });
    api.post.mockResolvedValue({ data: { success: true, message: 'Updating 2 module(s)', job: { id: '1', action: 'update-all', status: 'updating', modules: [], log: [] } } });
    setPageState('core.preferences.tab', 'modules');
    return render(<PreferencesTab userData={dev} accessiblePages={{}} />);
}
beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests(); job = null; window.confirm = jest.fn(() => true); });

test('Update all is above the table of per-module buttons', async () => {
    const { container } = setup({ updates: [], unchecked: [] });
    const btn = await screen.findByText('⬆ Update all');
    const table = await waitFor(() => { const t = container.querySelector('table'); expect(t).toBeTruthy(); return t; });
    expect(btn.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('one confirm lists every module with its versions; yes starts the job with exactly those modules', async () => {
    setup({ updates: [{ id: 'slurm', label: 'SLURM', from: '1.0.0', to: '1.1.0', behind: 3 }, { id: 'desk', label: 'Desk', from: '0.2.0', to: '0.3.0', behind: 1 }], unchecked: [] });
    fireEvent.click(await screen.findByText('⬆ Update all'));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    expect(window.confirm).toHaveBeenCalledTimes(1);
    const text = window.confirm.mock.calls[0][0];
    expect(text).toMatch(/SLURM \(slurm\): 1\.0\.0 -> 1\.1\.0, 3 new commits/);
    expect(text).toMatch(/Desk \(desk\): 0\.2\.0 -> 0\.3\.0, 1 new commit\b/);
    expect(text).toMatch(/backed up first/);
    expect(api.post).toHaveBeenCalledWith('/modules-management/update-all', { modules: ['slurm', 'desk'] });
});

test('cancelling the confirm starts nothing', async () => {
    window.confirm = jest.fn(() => false);
    setup({ updates: [{ id: 'slurm', label: 'SLURM', from: '1.0.0', to: '1.1.0', behind: 1 }], unchecked: [] });
    fireEvent.click(await screen.findByText('⬆ Update all'));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(api.post).not.toHaveBeenCalled();
});

test('nothing to update: says so, no confirm, no job', async () => {
    setup({ updates: [], unchecked: [{ id: 'desk', reason: 'no upstream branch' }] });
    fireEvent.click(await screen.findByText('⬆ Update all'));
    expect(await screen.findByText(/already up to date.*desk \(no upstream branch\)/)).toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
});

test('a running update-all job is picked up after a reload and shows each module', async () => {
    job = { id: '1', action: 'update-all', status: 'updating', log: ['Step 1/3'], modules: [
        { id: 'slurm', label: 'SLURM', from: '1.0.0', to: '1.1.0', status: 'done', message: 'Schema up to date.' },
        { id: 'desk', label: 'Desk', from: '0.2.0', to: '0.3.0', status: 'failed', step: 'pull', message: 'pull failed: conflict' }] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText('Updating the modules (backup, pull, schema)...')).toBeInTheDocument();
    const table = await screen.findByTestId('update-all-results');
    expect(table).toHaveTextContent('updated - Schema up to date.');
    expect(table).toHaveTextContent('failed (pull): pull failed: conflict');
});
