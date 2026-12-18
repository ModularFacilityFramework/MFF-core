/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// Modules page: "Update all" sits above the per-module buttons and starts one job straight away (no dialog); the modules
// being updated show in the progress area; the results of a finished update (with failures) stay on screen.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PreferencesTab from './PreferencesTab';
import { reloadNow } from '../appUpdate';
import { setPageState, __resetPageStateForTests } from '../pageState';

jest.mock('../appUpdate', () => ({ reloadNow: jest.fn(), holdReload: () => () => {} }));
jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p, errorMessage: (e) => String((e && e.message) || e)
}));
jest.mock('../config/appConfig', () => ({ getConfigSync: () => ({ apiBasePath: '/api' }), getConfig: async () => ({}) }));
const MODS = [{ id: 'slurm', label: 'SLURM', version: '1.0.0', requires: [] }, { id: 'desk', label: 'Desk', version: '0.2.0', requires: [] }];
jest.mock('../config/modules', () => ({ getModules: async () => MODS, onModulesChanged: () => () => {}, onModulesReset: () => () => {}, getModulesSync: () => MODS, getModulesStatus: () => ({ unreachable: false }), onModulesStatusChanged: () => () => {} }));

const dev = { user: { id: 1 }, roles: [{ role: 'developer' }] };
let job;
let problems;
let availableList = [];
function setup(preview) {
    api.get.mockImplementation(async (url) => {
        if (url === '/modules-management/update-all/preview') return { data: { success: true, ...preview } };
        if (url === '/modules-management/job') return { data: { job } };
        if (url === '/modules-management/health') return { data: { modules: problems } };
        if (url === '/modules-management/available') return { data: { available: availableList } };
        if (url === '/modules-management/access-summary') return { data: {} };
        return { data: [] };
    });
    api.post.mockResolvedValue({ data: { success: true, message: 'Updating 2 module(s)', job: { id: '1', action: 'update-all', status: 'updating', modules: [], log: [] } } });
    setPageState('core.preferences.tab', 'modules');
    return render(<PreferencesTab userData={dev} accessiblePages={{}} />);
}
beforeEach(() => { jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests(); job = null; problems = []; availableList = []; window.confirm = jest.fn(() => true); });

test('Update all is above the table of per-module buttons', async () => {
    const { container } = setup({ updates: [], unchecked: [] });
    const btn = await screen.findByText('⬆ Update all');
    const table = await waitFor(() => { const t = container.querySelector('table'); expect(t).toBeTruthy(); return t; });
    expect(btn.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('clicking starts the job straight away: no dialog, no preview call, the server decides what is updated', async () => {
    api.post.mockResolvedValue({ data: { success: true, message: 'Updating 2 module(s): slurm, desk.', job: { id: '1', action: 'update-all', status: 'updating', log: [], modules: [
        { id: 'slurm', label: 'SLURM', from: '1.0.0', to: '1.1.0', behind: 3, status: 'pending' }, { id: 'desk', label: 'Desk', from: '0.2.0', to: '0.3.0', behind: 1, status: 'pending' }] } } });
    setup({ updates: [], unchecked: [] });
    api.post.mockResolvedValue({ data: { success: true, message: 'Updating 2 module(s): slurm, desk.', job: { id: '1', action: 'update-all', status: 'updating', log: [], modules: [
        { id: 'slurm', label: 'SLURM', from: '1.0.0', to: '1.1.0', behind: 3, status: 'pending' }, { id: 'desk', label: 'Desk', from: '0.2.0', to: '0.3.0', behind: 1, status: 'pending' }] } } });
    fireEvent.click(await screen.findByText('⬆ Update all'));
    const table = await screen.findByTestId('update-all-results');
    expect(api.post).toHaveBeenCalledWith('/modules-management/update-all');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalledWith('/modules-management/update-all/preview', expect.anything());
    expect(table).toHaveTextContent('1.0.0 → 1.1.0, 3 new commits');
    expect(table).toHaveTextContent('0.2.0 → 0.3.0, 1 new commit');
    expect(screen.getByText(/Updating 2 module\(s\)/)).toBeInTheDocument();
});

test('nothing to update: a short inline note, no dialog, no job', async () => {
    setup({ updates: [], unchecked: [] });
    api.post.mockResolvedValue({ data: { success: true, job: null, unchecked: [{ id: 'desk', reason: 'no upstream branch' }], message: 'Every installed module is already up to date.' } });
    fireEvent.click(await screen.findByText('⬆ Update all'));
    expect(await screen.findByText(/already up to date.*desk \(no upstream branch\)/)).toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalled();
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

test('a module whose update did not finish is shown as failed (not as up to date), with the reasons', async () => {
    problems = [{ id: 'desk', label: 'Desk', registered: true, reasons: [{ code: 'failed', message: 'last update failed (npm): npm ci failed' }, { code: 'build', message: 'the live site was built before its code moved to 1cbd2ee' }] }];
    setup({ updates: [], unchecked: [] });
    const panel = await screen.findByTestId('module-problems');
    expect(panel).toHaveTextContent('1 module has an update that did not finish');
    expect(panel).toHaveTextContent('Desk: last update failed (npm): npm ci failed; the live site was built before its code moved to 1cbd2ee');
    expect(await screen.findAllByText('Update failed - retry needed')).toHaveLength(1);
});

test('only a not-loaded module left: Update all is still enabled, and the retry is marked in the job', async () => {
    MODS.splice(0, MODS.length);
    problems = [{ id: 'ai', label: 'AI', registered: false, reasons: [{ code: 'deps', message: 'its packages are not installed (missing: x)' }] }];
    setup({ updates: [], unchecked: [] });
    api.post.mockResolvedValue({ data: { success: true, message: 'Updating 1 module(s): ai.', job: { id: '2', action: 'update-all', status: 'updating', log: [], modules: [{ id: 'ai', label: 'AI', from: '1.0.0', to: '1.0.0', behind: 0, retry: true, status: 'pending' }] } } });
    expect(await screen.findByTestId('module-problems')).toHaveTextContent('AI (not loaded): its packages are not installed');
    const btn = screen.getByText('⬆ Update all');
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(await screen.findByTestId('update-all-results')).toHaveTextContent('1.0.0 → 1.0.0, retrying an unfinished update');
});

test('no unfinished update: no failed panel or badge', async () => {
    setup({ updates: [], unchecked: [] });
    await screen.findByText('⬆ Update all');
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/modules-management/health', expect.anything()));
    expect(screen.queryByTestId('module-problems')).toBeNull();
    expect(screen.queryByText('Update failed - retry needed')).toBeNull();
});

test('the job waits for the work a module does after it, and shows what could not be done', async () => {
    job = { id: '1', action: 'update-all', status: 'finishing', log: [], modules: [], steps: [{ id: 'help', label: 'Help & documentation', status: 'running', message: '', failed: [] }] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText(/Finishing the update/)).toBeInTheDocument();
    expect(screen.getByTestId('update-step-results')).toHaveTextContent('Help & documentation: running...');
    job = { ...job, status: 'done', finishedAt: new Date(2026, 11, 7, 14, 5).getTime(), failedSteps: ['help'],
        steps: [{ id: 'help', label: 'Help & documentation', status: 'failed', message: '11 of 12 pages written', failed: [{ item: 'Lab benches', error: 'the wiki said no' }], failedCount: 1 }] };
    expect(await screen.findByText(/not all the work after it was done \(help\)/, {}, { timeout: 6000 })).toBeInTheDocument();
    expect(screen.getByTestId('update-step-results')).toHaveTextContent('11 of 12 pages written');
    expect(screen.getByTestId('update-step-results')).toHaveTextContent('Lab benches: the wiki said no');
    expect(screen.getByText('Update all - result (07/12/2026 14:05)')).toBeInTheDocument();
}, 15000);

test.each([
    ['no work after it', {}],
    ['work after it that was all done', { steps: [{ id: 'help', label: 'Help & documentation', status: 'done', message: '12 pages written', failed: [] }], failedSteps: [] }]
])('a job that ends well (%s) says it is reloading and reloads the page by itself', async (_name, extra) => {
    job = { id: '1', action: 'update-all', status: 'restarting', log: [], modules: [] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText(/Restarting the backend/)).toBeInTheDocument();
    job = { ...job, status: 'done', finishedAt: Date.now(), ...extra };
    await waitFor(() => expect(reloadNow).toHaveBeenCalledTimes(1), { timeout: 6000 });
    expect(screen.getByText('Reloading the page...')).toBeInTheDocument();
    expect(screen.queryByText(/reload this page|Reload now/i)).toBeNull();
}, 15000);

test('a failed job shows its error and does not reload', async () => {
    job = { id: '1', action: 'update-all', status: 'building', log: [], modules: [] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText(/Building the frontend/)).toBeInTheDocument();
    job = { ...job, status: 'failed', error: 'The frontend build failed, so nothing was changed.' };
    expect(await screen.findByText(/so nothing was changed/, {}, { timeout: 6000 })).toBeInTheDocument();
    expect(reloadNow).not.toHaveBeenCalled();
}, 15000);

test('each step is shown as it happens, with how long it has taken', async () => {
    job = { id: '1', action: 'update-all', status: 'updating', log: [], current: { id: 'desk', step: 'npm' }, modules: [
        { id: 'slurm', label: 'SLURM', status: 'done' }, { id: 'desk', label: 'Desk', status: 'running', step: 'npm' }] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText('Installing Desk (2 of 2): installing its packages...')).toBeInTheDocument();
    expect(await screen.findByText(/^[1-9] s$/, {}, { timeout: 3000 })).toBeInTheDocument();
    job = { ...job, status: 'building', current: null };
    expect(await screen.findByText('Building the frontend (takes a few minutes)...', {}, { timeout: 6000 })).toBeInTheDocument();
}, 15000);

test('a poll that fails during the build is not called a restart', async () => {
    job = { id: '1', action: 'update-all', status: 'building', log: [], modules: [] };
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText(/Building the frontend/)).toBeInTheDocument();
    api.get.mockImplementation(async () => { throw new Error('no answer'); });
    expect(await screen.findByText(/no answer from the server, trying again/, {}, { timeout: 6000 })).toBeInTheDocument();
    expect(screen.getByText(/Building the frontend/)).toBeInTheDocument();
    expect(screen.queryByText(/Restarting the backend/)).toBeNull();
}, 15000);

// the list is answered by `available`; the override is in place before the page asks
function openWithList(available) {
    api.get.mockImplementation(async (url) => {
        if (url === '/modules-management/available') return available();
        if (url === '/modules-management/job') return { data: { job: null } };
        if (url === '/modules-management/health') return { data: { modules: [] } };
        return { data: [] };
    });
    setPageState('core.preferences.tab', 'modules');
    return render(<PreferencesTab userData={dev} accessiblePages={{}} />);
}

test('every opening of the page asks for the install list again, and a failure shows on the page with no earlier list', async () => {
    const answers = [
        { data: { available: [{ id: 'bindcraft', repo: 'MFF-Module-BindCraft', label: 'BindCraft', requires: [] }] } },
        { data: { available: [], discoveryError: 'GitHub API 403: API rate limit exceeded' } }
    ];
    const first = openWithList(() => answers.shift());
    expect(await screen.findByText('repo: MFF-Module-BindCraft')).toBeInTheDocument();
    first.unmount();
    openWithList(() => answers.shift());
    expect(await screen.findByText(/Could not list modules from GitHub: GitHub API 403: API rate limit exceeded/)).toBeInTheDocument();
    expect(screen.queryByText('repo: MFF-Module-BindCraft')).not.toBeInTheDocument();
    expect(api.get.mock.calls.filter(([url]) => url === '/modules-management/available')).toHaveLength(2);
});

test('the server failing to answer for the list is shown on the page too', async () => {
    openWithList(() => { throw Object.assign(new Error('Request failed'), { response: { data: { message: 'Failed to discover available modules', error: 'boom' } } }); });
    expect(await screen.findByText(/Could not list modules from GitHub: boom/)).toBeInTheDocument();
    expect(screen.getByText('Nothing to show — see the error above.')).toBeInTheDocument();
});

const CLOUD = { id: 'ccp4cloud', label: 'CCP4 Cloud', repo: 'MFF-Module-CCP4Cloud', alreadyCloned: true, pendingRestart: false, requires: [], missingRequirements: [] };

test('code on disc but never installed: reads "Not installed" with an Install button, never "Update failed"', async () => {
    availableList = [CLOUD];
    setup({ updates: [], unchecked: [] });
    expect(await screen.findByText('CCP4 Cloud')).toBeInTheDocument();
    const row = screen.getByText('CCP4 Cloud').closest('tr');
    expect(row).toHaveTextContent('Not installed');
    expect(row).not.toHaveTextContent('failed');
    expect(row).not.toHaveTextContent('Not loaded');
    fireEvent.click(row.querySelector('button'));
    expect(row.querySelector('button')).toHaveTextContent('Install');
    expect(api.post).toHaveBeenCalledWith('/modules-management/ccp4cloud/update');
});

test('while a job works on it, a module reads as installing', async () => {
    availableList = [CLOUD];
    job = { id: '1', action: 'update', moduleId: 'ccp4cloud', status: 'building', log: [], after: [{ id: 'ccp4cloud' }] };
    setup({ updates: [], unchecked: [] });
    const row = (await screen.findByText('CCP4 Cloud')).closest('tr');
    await waitFor(() => expect(row).toHaveTextContent('Installing...'));
});

test('an install that really failed shows that job\'s error', async () => {
    availableList = [CLOUD];
    problems = [{ id: 'ccp4cloud', label: 'CCP4 Cloud', registered: false, reasons: [{ code: 'failed', message: 'last update failed (npm): npm ci failed' }] }];
    setup({ updates: [], unchecked: [] });
    const row = (await screen.findAllByText('CCP4 Cloud')).map((e) => e.closest('tr')).find(Boolean);
    await waitFor(() => expect(row).toHaveTextContent('Install failed'));
    expect(row).toHaveTextContent('npm ci failed');
    expect(row).toHaveTextContent('Update failed - retry needed');
});
