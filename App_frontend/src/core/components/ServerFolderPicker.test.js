/* eslint-disable testing-library/no-node-access */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import ServerFolderPicker from './ServerFolderPicker';
import { __resetPageStateForTests, getPageState, setPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api'
}));

const TREE = {
    '/home': ['alice', 'bob'],
    '/home/alice': ['run20', 'Run1', 'run3'],
    '/home/alice/run3': [],
    '/home/bob': []
};
const listing = (path) => ({
    ok: true, root: '/home', path, parent: path === '/home' ? null : path.slice(0, path.lastIndexOf('/')),
    folders: TREE[path].map((name) => ({ name, path: `${path}/${name}` })), truncated: false
});
const refusal = (status, reason, error) => Object.assign(new Error('refused'), { response: { status, data: { ok: false, reason, error } } });
let fails;   // path -> error to answer with

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    fails = {};
    api.get.mockImplementation(async (url, config) => {
        if (url === '/page-state') return { data: { state: {} } };
        const { path } = config.params;
        if (fails[path]) throw fails[path];
        if (!TREE[path]) throw refusal(404, 'not_found', 'No such folder under /home');
        return { data: listing(path) };
    });
    api.put.mockResolvedValue({ data: {} });
    api.delete.mockResolvedValue({ data: {} });
});

const props = { endpoint: '/mx/server-folders', rememberAs: 'mx.rawdata.addFolder' };
const show = (extra = {}) => render(<ServerFolderPicker {...props} onChoose={jest.fn()} onCancel={jest.fn()} {...extra} />);
const rows = () => Array.from(document.querySelectorAll('tbody tr')).map((r) => r.textContent.replace('📁 ', ''));
const here = () => document.querySelector('[aria-current="location"]').textContent;
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));
const shown = async (name) => screen.findByRole('button', { name });
const asked = () => api.get.mock.calls.filter((c) => c[0] === '/mx/server-folders').map((c) => c[1].params.path);

test('starts at /home, cannot go above it, and goes down and up', async () => {
    show();
    await shown('alice');
    expect(asked()).toEqual(['/home']);
    expect(rows()).toEqual(['alice', 'bob']);
    expect(screen.getByRole('button', { name: '↑ Up' })).toBeDisabled();
    press('alice');
    await shown('run3');
    expect(here()).toBe('alice');
    expect(rows()).toEqual(['Run1', 'run3', 'run20']);
    press('run3');
    expect(await screen.findByText('No folders in here.')).toBeInTheDocument();
    press('↑ Up');
    await shown('run20');
    press('/home');                       // the first breadcrumb
    await shown('bob');
    expect(here()).toBe('/home');
});

test('the two sort buttons, in natural order, remembered', async () => {
    let view = show();
    press(await shown('alice').then(() => 'alice'));
    await shown('run20');
    press('Sort by Folder, descending');
    expect(rows()).toEqual(['run20', 'run3', 'Run1']);
    view.unmount();
    __resetPageStateForTests();
    view = show();
    await shown('run20');
    expect(rows()).toEqual(['run20', 'run3', 'Run1']);
    press('Sort by Folder, ascending');
    expect(rows()).toEqual(['Run1', 'run3', 'run20']);
});

test('opens again in the last folder opened, also after a reload; each rememberAs has its own', async () => {
    let view = show();
    await shown('alice');
    press('alice');
    await shown('run3');
    view.unmount();
    __resetPageStateForTests();
    api.get.mockClear();
    view = show();
    await shown('run3');
    expect(asked()).toEqual(['/home/alice']);
    view.unmount();
    api.get.mockClear();
    show({ rememberAs: 'cryoem.rawdata.addFolder' });
    await shown('alice');
    expect(asked()).toEqual(['/home']);
});

test('a remembered folder that is gone or closed to core shows /home without an error', async () => {
    for (const problem of [refusal(404, 'not_found', 'No such folder under /home'), refusal(403, 'denied', 'MFF is not allowed to read this folder')]) {
        setPageState('mx.rawdata.addFolder.path', '/home/gone');
        fails['/home/gone'] = problem;
        api.get.mockClear();
        const view = show();
        await shown('alice');
        expect(asked()).toEqual(['/home/gone', '/home']);
        expect(screen.queryByRole('alert')).toBeNull();
        expect(getPageState('mx.rawdata.addFolder.path')).toBe('/home');
        view.unmount();
    }
});

test('a remembered folder whose disk does not answer shows /home and says why', async () => {
    setPageState('mx.rawdata.addFolder.path', '/home/dead');
    fails['/home/dead'] = refusal(500, 'timeout', 'This folder did not answer in time');
    show();
    await shown('alice');
    expect(screen.getByRole('alert')).toHaveTextContent('/home/dead: This folder did not answer in time');
});

test('a saved value outside /home is never asked for', async () => {
    setPageState('mx.rawdata.addFolder.path', '/etc');
    show();
    await shown('alice');
    expect(asked()).toEqual(['/home']);
});

test('a folder that cannot be opened says why and stays where it was', async () => {
    show();
    await shown('bob');
    fails['/home/bob'] = refusal(403, 'denied', 'MFF is not allowed to read this folder');
    press('bob');
    expect(await screen.findByRole('alert')).toHaveTextContent('not allowed to read');
    expect(here()).toBe('/home');
    expect(rows()).toEqual(['alice', 'bob']);
    expect(getPageState('mx.rawdata.addFolder.path')).toBe('/home');
});

test('nothing can be chosen while nothing could be listed (not allowed, or the server is away)', async () => {
    fails['/home'] = refusal(403, 'forbidden', 'Forbidden');
    const view = show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Forbidden');
    expect(screen.getByRole('button', { name: 'Choose this folder' })).toBeDisabled();
    view.unmount();
    // no answer at all: the remembered folder is kept for next time
    setPageState('mx.rawdata.addFolder.path', '/home/alice');
    fails['/home/alice'] = new Error('Network Error');
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(getPageState('mx.rawdata.addFolder.path')).toBe('/home/alice');
});

test('"Choose this folder" gives the folder shown; a refusal from the module is shown in the open dialog', async () => {
    const onChoose = jest.fn().mockRejectedValueOnce(refusal(409, undefined, 'This folder is already in the list')).mockResolvedValueOnce();
    show({ onChoose });
    await shown('alice');
    press('alice');
    await shown('run3');
    press('Choose this folder');
    expect(await screen.findByRole('alert')).toHaveTextContent('already in the list');
    expect(onChoose).toHaveBeenLastCalledWith('/home/alice');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose this folder' })).toBeEnabled());
    press('Choose this folder');
    await waitFor(() => expect(onChoose).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
});

test('a slow answer for a folder already left does not replace what is shown', async () => {
    show();
    await shown('alice');
    let release;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ data: listing('/home/alice') }); }));
    press('alice');
    expect(screen.getByRole('button', { name: 'Choose this folder' })).toBeDisabled();   // not while loading
    release();
    await shown('run3');
});

test('Cancel and Escape close it; the title and button text can be changed', async () => {
    const onCancel = jest.fn();
    show({ onCancel, title: 'Add a raw data folder', chooseLabel: 'Add this folder' });
    await shown('alice');
    expect(screen.getByRole('dialog', { name: 'Add a raw data folder' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add this folder' })).toBeEnabled();
    press('Cancel');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(2);
});

test('without rememberAs the key comes from the endpoint, and the server accepts it', async () => {
    api.get.mockImplementation(async (url, config) => (url === '/page-state' ? { data: { state: {} } } : { data: listing(config.params.path) }));
    render(<ServerFolderPicker endpoint="/mx/server-folders?kind=raw" onChoose={jest.fn()} onCancel={jest.fn()} />);
    await shown('alice');
    press('alice');
    await shown('run3');
    expect(getPageState('core.folderPicker.mx.server-folders.kind.raw.path')).toBe('/home/alice');
    await waitFor(() => expect(api.put).toHaveBeenCalled(), { timeout: 2000 });
    for (const [url] of api.put.mock.calls) expect(decodeURIComponent(url.replace('/page-state/', ''))).toMatch(/^[A-Za-z0-9_.:-]{1,120}$/);
});
