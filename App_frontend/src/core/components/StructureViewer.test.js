/* eslint-disable testing-library/no-node-access */
// The 3D structure viewer: what it draws by default (transparent surface and the C-alpha trace), its three controls and
// the choices kept per user. WebGL is not there in the test, so NGL is a recording stand-in.
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import StructureViewer from './StructureViewer';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

const calls = [];
const fake = { loadFails: false };
jest.mock('ngl', () => ({
    Color: function Color(value) { this.getHex = () => (String(value).length || 1); },
    ColormakerRegistry: { addScheme: () => 'scheme-id' },
    Stage: function Stage(el, options) {
        calls.push(['stage', options.backgroundColor]);
        this.handleResize = () => {};
        this.autoView = (ms) => calls.push(['autoView', ms]);
        this.dispose = () => calls.push(['dispose']);
        this.loadFile = (source, options2) => {
            calls.push(['loadFile', source, options2.ext]);
            if (fake.loadFails) return Promise.reject(new Error('bad file'));
            return Promise.resolve({
                removeAllRepresentations: () => calls.push(['clear']),
                addRepresentation: (type, params) => calls.push(['add', type, params])
            });
        };
    }
}), { virtual: true });

beforeAll(() => { global.ResizeObserver = class { observe() {} disconnect() {} }; });
beforeEach(() => {
    calls.length = 0;
    fake.loadFails = false;
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 } }));
    __resetPageStateForTests();
});

const adds = () => calls.filter((c) => c[0] === 'add');

test('shows a transparent surface (35%) with the C-alpha trace, coloured by chain, and fits the view', async () => {
    render(<StructureViewer url="/files/model.cif?token=x" />);
    await waitFor(() => expect(adds()).toHaveLength(2));
    expect(calls.find((c) => c[0] === 'loadFile').slice(1)).toEqual(['/files/model.cif?token=x', 'mmcif']);
    const [surface, trace] = adds();
    expect(surface[1]).toBe('surface');
    expect(surface[2]).toMatchObject({ opacity: 0.35, transparent: true, colorScheme: 'chainid', sele: 'polymer' });
    expect(trace[1]).toBe('trace');
    expect(calls.some((c) => c[0] === 'autoView')).toBe(true);
    expect(screen.getByRole('img', { name: '3D structure' })).toBeTruthy();
});

test('colour by pLDDT or B-factor redraws; the surface can be switched off; the choices are kept per user', async () => {
    const view = render(<StructureViewer url="/m.pdb" />);
    await waitFor(() => expect(adds()).toHaveLength(2));
    expect(calls.find((c) => c[0] === 'loadFile')[2]).toBe('pdb');
    calls.length = 0;
    fireEvent.change(screen.getByLabelText(/Colour by/), { target: { value: 'bfactor' } });
    await waitFor(() => expect(adds()).toHaveLength(2));
    expect(adds()[0][2].colorScheme).toBe('bfactor');
    calls.length = 0;
    fireEvent.change(screen.getByLabelText(/Colour by/), { target: { value: 'plddt' } });
    await waitFor(() => expect(adds()).toHaveLength(2));
    expect(adds()[0][2].colorScheme).toBe('scheme-id');
    calls.length = 0;
    fireEvent.click(screen.getByLabelText('Surface'));
    await waitFor(() => expect(adds().map((c) => c[1])).toEqual(['trace']));
    view.unmount();
    __resetPageStateForTests();
    calls.length = 0;
    render(<StructureViewer url="/m.pdb" />);
    await waitFor(() => expect(adds().length).toBeGreaterThan(0));
    expect(screen.getByLabelText(/Colour by/).value).toBe('plddt');
    expect(screen.getByLabelText('Surface').checked).toBe(false);
    expect(adds().map((c) => c[1])).toEqual(['trace']);
});

test('Reset view fits the structure again; a File is loaded as it is; the viewer is taken down on leaving', async () => {
    const file = new File(['ATOM'], 'fold.pdb');
    const view = render(<StructureViewer file={file} colorBy="plddt" surface={false} />);
    await waitFor(() => expect(adds().length).toBe(1));
    expect(calls.find((c) => c[0] === 'loadFile')[1]).toBe(file);
    expect(screen.getByLabelText(/Colour by/).value).toBe('plddt');
    calls.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Reset view' }));
    expect(calls).toEqual([['autoView', 300]]);
    view.unmount();
    expect(calls.some((c) => c[0] === 'dispose')).toBe(true);
});

test('a structure that cannot be shown says so and calls onError', async () => {
    fake.loadFails = true;
    const onError = jest.fn();
    render(<StructureViewer url="/bad.pdb" onError={onError} />);
    expect((await screen.findByRole('alert')).textContent).toBe('The structure could not be shown.');
    expect(onError).toHaveBeenCalledWith('The structure could not be shown.');
    expect(screen.getByRole('button', { name: 'Reset view' }).disabled).toBe(true);
});
