import React, { useEffect, useRef, useState } from 'react';
import { usePageState } from '../hooks/usePageState';

// THE 3D structure viewer of MFF (coreApi.ui.StructureViewer): a PDB or mmCIF structure in WebGL (NGL, bundled with the app,
// loaded only when a viewer is shown; nothing comes from a CDN). By default it shows the computed molecular surface of all
// atoms, transparent (about 35%), with the C-alpha trace inside it, coloured by chain. Mouse: drag rotates, wheel zooms, right
// drag moves. Controls above it: Colour by (Chain, pLDDT, B-factor), Surface on/off (kept per user), Reset view.
//   url          where the structure is (a URL the browser can fetch, e.g. a file URL from the module's own route)
//   file         instead of url: a File or Blob already in the browser
//   format       'pdb' | 'mmcif' (default: from the name or URL: .pdb/.ent -> pdb, .cif/.mmcif -> mmcif, else pdb)
//   colorBy      'chain' (default) | 'plddt' | 'bfactor': the first choice, until the user has chosen
//   surface      false to start without the surface (default true), until the user has chosen
//   opacity      of the surface, 0 to 1 (default 0.35)
//   height       px (default 420)
//   rememberAs   key of the user's choices (default 'core.structureViewer'); give one per page that has its own
//   onError      (message) => ... when the structure could not be shown
// pLDDT colours (very high, confident, low, very low) are the theme's --plddt-* variables; B-factor is a blue to red scale.
const COLOR_CHOICES = [['chain', 'Chain'], ['plddt', 'pLDDT'], ['bfactor', 'B-factor']];
const COLOR_KEYS = COLOR_CHOICES.map(([key]) => key);

const formatOf = (format, name) => {
    if (format === 'pdb' || format === 'mmcif') return format;
    return /\.(cif|mmcif|mcif)(\?|#|$)/i.test(name || '') ? 'mmcif' : 'pdb';
};
const cssColour = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// the scheme NGL colours an atom with
function schemeFor(NGL, colorBy) {
    if (colorBy === 'plddt') {
        const bands = ['--plddt-very-high', '--plddt-confident', '--plddt-low', '--plddt-very-low'].map((v) => new NGL.Color(cssColour(v) || 'gray').getHex());
        return NGL.ColormakerRegistry.addScheme(function plddtScheme() {
            this.atomColor = (atom) => {
                const b = atom.bfactor;
                return b > 90 ? bands[0] : b > 70 ? bands[1] : b > 50 ? bands[2] : bands[3];
            };
        }, 'mffPlddt');
    }
    return colorBy === 'bfactor' ? 'bfactor' : 'chainid';
}

export default function StructureViewer({ url, file, format, colorBy = 'chain', surface = true, opacity = 0.35, height = 420, rememberAs = 'core.structureViewer', onError }) {
    const holder = useRef(null);
    const view = useRef({ stage: null, component: null, shapes: [] });
    const [colour, setColour] = usePageState(`${rememberAs}.colorBy`, colorBy, COLOR_KEYS);
    const [showSurface, setShowSurface] = usePageState(`${rememberAs}.surface`, !!surface, (v) => typeof v === 'boolean');
    const [state, setState] = useState({ status: 'loading', message: '' });
    const latest = useRef({ colour, showSurface });
    latest.current = { colour, showSurface };

    const fail = (message) => { setState({ status: 'failed', message }); if (onError) onError(message); };

    // (re)draw the pictures of the structure: the surface and the C-alpha trace
    const draw = (NGL) => {
        const { component } = view.current;
        if (!component) return;
        component.removeAllRepresentations();
        const scheme = schemeFor(NGL, latest.current.colour);
        if (latest.current.showSurface) {
            component.addRepresentation('surface', { sele: 'polymer', colorScheme: scheme, opacity: Number(opacity), transparent: true, depthWrite: false, side: 'front', surfaceType: 'ms' });
        }
        component.addRepresentation('trace', { sele: 'polymer', colorScheme: scheme, lineWidth: 3 });
    };

    // load the structure
    useEffect(() => {
        let alive = true;
        let resize;
        setState({ status: 'loading', message: '' });
        (async () => {
            try {
                const NGL = await import('ngl');
                if (!alive || !holder.current) return;
                const stage = new NGL.Stage(holder.current, { backgroundColor: cssColour('--surface') || undefined, tooltip: false });
                view.current = { stage, component: null, NGL };
                resize = new ResizeObserver(() => stage.handleResize());
                resize.observe(holder.current);
                const source = file || url;
                if (!source) throw new Error('There is no structure to show.');
                const component = await stage.loadFile(source, { ext: formatOf(format, file ? file.name : url), defaultRepresentation: false });
                if (!alive) return;
                view.current.component = component;
                stage.autoView();      // the pictures are drawn when the state says ready
                setState({ status: 'ready', message: '' });
            } catch (err) {
                if (alive) fail(err && err.message && /webgl/i.test(err.message) ? 'This browser cannot show 3D structures (WebGL is off).' : 'The structure could not be shown.');
            }
        })();
        return () => {
            alive = false;
            if (resize) resize.disconnect();
            if (view.current.stage) view.current.stage.dispose();
            view.current = { stage: null, component: null };
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [url, file, format]);

    // the user's choices change what is drawn
    useEffect(() => {
        if (state.status === 'ready' && view.current.NGL) draw(view.current.NGL);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [colour, showSurface, opacity, state.status]);

    return (
        <div className="mff-structure">
            <div className="mff-toolbar">
                <label>Colour by{' '}
                    <select className="mff-input" value={colour} onChange={(e) => setColour(e.target.value)} disabled={state.status === 'failed'}>
                        {COLOR_CHOICES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                </label>
                <label>
                    <input type="checkbox" checked={showSurface} onChange={(e) => setShowSurface(e.target.checked)} disabled={state.status === 'failed'} /> Surface
                </label>
                <button type="button" className="mff-btn" disabled={state.status !== 'ready'} onClick={() => view.current.stage && view.current.stage.autoView(300)}>Reset view</button>
            </div>
            {state.status === 'failed' && <div className="mff-error" role="alert">{state.message}</div>}
            {state.status === 'loading' && <span className="mff-meta" role="status">Loading the structure…</span>}
            <div ref={holder} className="mff-structure-view" style={{ height: `${Number(height) || 420}px` }} aria-label="3D structure" role="img" />
        </div>
    );
}
