/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// The shared puck drawing (coreApi.ui.PuckDiagram): three kinds, measured from photographs.
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import PuckDiagram from './PuckDiagram';
import { PUCK_KINDS, UNIPUCK_SOCKETS } from './puckKinds';
import { bitePath } from './itemGeometry';

const parts = (c, name) => [...c.querySelectorAll(`[data-part="${name}"]`)];

test('the three kinds', () => {
    expect(PuckDiagram.kinds).toEqual(['mitegen-gen2-cryoem', 'moldim-cryoem', 'unipuck']);
});

test('MiTeGen Gen 2.0: 12 wells with two tweezer lobes each, numbers printed on the lid, lid with a slot, screw under a window, centre pin, 3 holes', () => {
    const { container } = render(<PuckDiagram kind="mitegen-gen2-cryoem" />);
    expect(parts(container, 'well')).toHaveLength(12);
    expect(parts(container, 'lobe')).toHaveLength(24);
    expect(parts(container, 'number').map((t) => t.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']);
    expect(parts(container, 'lid')).toHaveLength(1);
    expect(parts(container, 'screw')).toHaveLength(1);
    expect(parts(container, 'centre-pin')).toHaveLength(1);
    expect(parts(container, 'hole')).toHaveLength(2);
    expect(parts(container, 'big-hole')).toHaveLength(1);
    expect(parts(container, 'empty-number')).toHaveLength(12);
    // the slot runs from the bottom edge: its path starts below the centre of the puck
    const slotStart = parts(container, 'lid')[0].querySelectorAll('path')[1].getAttribute('d');
    expect(Number(slotStart.match(/^M[\d.]+,([\d.]+)/)[1])).toBeGreaterThan(385 + 200);
});

test('Molecular Dimensions: 11 wells, no lid, no lobes, numbers turned to read outward, hex screw, through hole and two dark holes', () => {
    const { container } = render(<PuckDiagram kind="moldim-cryoem" />);
    expect(parts(container, 'well')).toHaveLength(11);
    expect(parts(container, 'lid')).toHaveLength(0);
    expect(parts(container, 'lobe')).toHaveLength(0);
    expect(parts(container, 'hex-screw')).toHaveLength(1);
    expect(parts(container, 'through-hole')).toHaveLength(1);
    expect(parts(container, 'hole')).toHaveLength(2);
    expect(parts(container, 'number').every((t) => t.getAttribute('transform') && t.getAttribute('transform').startsWith('rotate('))).toBe(true);
});

test('Unipuck: 16 sockets, inner ring 1-5 and outer ring 6-16, a pin is a cap with a coloured dot', () => {
    const { container } = render(<PuckDiagram kind="unipuck" positions={{ 2: { colour: '#e9ab40', sample: 'X' }, 16: {} }} />);
    expect(parts(container, 'socket')).toHaveLength(16);
    expect(parts(container, 'pin')).toHaveLength(2);
    expect(parts(container, 'pin-dot')[0].style.fill).toBe('#e9ab40');
    expect(parts(container, 'pin-dot')[1].style.fill).toBe('var(--item-box-grey)');
    expect(Object.keys(UNIPUCK_SOCKETS)).toHaveLength(16);
    expect(Object.values(UNIPUCK_SOCKETS).filter((s) => s.ring === 'inner')).toHaveLength(5);
    // 16 sits beside the key notch at the top, to the right of it
    const s16 = PUCK_KINDS.unipuck.wells.find((w) => w.n === 16);
    expect(s16.y).toBeLessThan(PUCK_KINDS.unipuck.cy - 150);
    expect(s16.x).toBeGreaterThan(PUCK_KINDS.unipuck.cx);
});

test('a bite on the rim: round, centred on the rim gives the small inner arc, centred inside gives the large one', () => {
    expect(bitePath({ R: 100, bite: { x: 0, y: -100, r: 10 } })).toMatch(/A10,10 0 0 0/);
    expect(bitePath({ R: 100, bite: { x: 0, y: -95, r: 20 } })).toMatch(/A20,20 0 1 0/);
});

test('a grid box in a cryo-EM well is a small grid box, notch down, with its number on a label at the top of the well; grey when no colour', () => {
    const { container } = render(<PuckDiagram positions={{ 3: { boxNumber: '629', colour: '#7b4fa3', label: 'Lysozyme', clipped: [1] }, 9: { boxNumber: '7' } }} />);
    expect(parts(container, 'box-top')).toHaveLength(2);
    const three = container.querySelector('[data-part="well"][data-position="3"]');
    expect(three.querySelector('[data-part="outline"]').style.fill).toBe('#7b4fa3');
    expect(three.querySelector('g[transform="rotate(180)"]')).toBeTruthy();                     // notch down
    expect(three.querySelectorAll('[data-part="autogrid"]')).toHaveLength(1);
    expect(three.querySelector('[data-part="box-number"]').textContent).toBe('629');
    expect(three.querySelector('title').textContent).toBe('Position 3: box 629 - Lysozyme');
    // the label sits in the upper half of the well
    expect(Number(three.querySelector('[data-part="box-number"]').getAttribute('y'))).toBeLessThan(Number(three.querySelector('circle').getAttribute('cy')));
    const nine = container.querySelector('[data-part="well"][data-position="9"]');
    expect(nine.querySelector('[data-part="outline"]').style.fill).toBe('var(--item-box-grey)');
    expect(parts(container, 'empty-number')).toHaveLength(10);
});

test('onSelect: a click, Enter or Space gives its position; the selected one has a gold ring', () => {
    const seen = [];
    const { container } = render(<PuckDiagram selected={5} onSelect={(n) => seen.push(n)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Position 2: empty' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Position 11: empty' }), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Position 12: empty' }), { key: ' ' });
    expect(seen).toEqual([2, 11, 12]);
    expect(parts(container, 'selection')).toHaveLength(1);
    expect(parts(container, 'selection')[0].style.stroke).toBe('var(--accent)');
    expect(screen.getByRole('button', { name: 'Position 5: empty' }).getAttribute('aria-pressed')).toBe('true');
});

test('without onSelect nothing is a button; an unknown kind shows a notice', () => {
    const { unmount } = render(<PuckDiagram />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    unmount();
    render(<PuckDiagram kind="nothing-like-it" />);
    expect(screen.getByRole('alert').textContent).toContain('nothing-like-it');
});

test('no two wells or sockets of any kind overlap', () => {
    Object.entries(PUCK_KINDS).forEach(([name, k]) => {
        const r = k.family === 'pins' ? k.socketR : k.wellR;
        for (let i = 0; i < k.wells.length; i += 1) for (let j = i + 1; j < k.wells.length; j += 1) {
            const d = Math.hypot(k.wells[i].x - k.wells[j].x, k.wells[i].y - k.wells[j].y);
            expect([name, d >= 2 * r]).toEqual([name, true]);
        }
    });
});

test('caption: a text under the puck, none when not given; the puck stays non-clickable without onSelect', () => {
    const { container, rerender } = render(<PuckDiagram kind="moldim-cryoem" size={90} />);
    expect(parts(container, 'caption')).toHaveLength(0);
    expect(container.querySelectorAll('[role="button"]')).toHaveLength(0);
    const h0 = container.querySelector('svg').getAttribute('viewBox').split(' ')[3];
    rerender(<PuckDiagram kind="moldim-cryoem" size={90} caption="12" />);
    expect(parts(container, 'caption').map((t) => t.textContent)).toEqual(['12']);
    expect(Number(container.querySelector('svg').getAttribute('viewBox').split(' ')[3])).toBeGreaterThan(Number(h0));
});

test('side view: the same puck at the same scale as the top view (same colours, diameter, slot), the number split round the barcode label; other kinds fall back to the top view', () => {
    expect(PuckDiagram.sideKinds).toEqual(['mitegen-gen2-cryoem']);
    const top = render(<PuckDiagram kind="mitegen-gen2-cryoem" size={200} />).container;
    const { container, rerender } = render(<PuckDiagram kind="mitegen-gen2-cryoem" view="side" caption="AG03148" size={200} />);
    expect(parts(container, 'well')).toHaveLength(0);
    ['body', 'lid', 'slot', 'label', 'letters', 'digits'].forEach((n) => expect(parts(container, n)).toHaveLength(1));
    expect(parts(container, 'letters')[0].textContent).toBe('AG');
    expect(parts(container, 'digits')[0].textContent).toBe('03148');
    const vb = container.querySelector('svg').getAttribute('viewBox').split(' ').map(Number);
    const tvb = top.querySelector('svg').getAttribute('viewBox').split(' ').map(Number);
    expect(vb[2]).toBe(tvb[2]);                                                  // same width in units, so the same scale at one size
    expect(container.querySelector('svg').style.width).toBe(top.querySelector('svg').style.width);
    expect((vb[3] - 24) / (vb[2] - 24)).toBeCloseTo(0.36, 2);                    // 0.36 of the diameter high
    // the colours are the top view's: both read PUCK_KINDS[kind].body (jsdom drops var() colours, so the render is checked by eye)
    expect(container.querySelectorAll('stop')).toHaveLength(4);
    // the slot is as wide as the top view's slot
    expect(Number(parts(container, 'slot')[0].getAttribute('width'))).toBe(140);
    rerender(<PuckDiagram kind="mitegen-gen2-cryoem" view="side" caption="03148" />);
    expect(parts(container, 'letters')).toHaveLength(0);
    expect(parts(container, 'digits')[0].textContent).toBe('03148');
    rerender(<PuckDiagram kind="mitegen-gen2-cryoem" view="side" />);
    expect(parts(container, 'digits')).toHaveLength(0);
    rerender(<PuckDiagram kind="unipuck" view="side" />);
    expect(parts(container, 'socket')).toHaveLength(16);
});

test('drag and drop: a position takes accepted items (onDropWell), shows a ring while one is over it, a filled position can be dragged away', () => {
    const dt = () => ({ data: {}, setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k]; }, effectAllowed: '', dropEffect: '' });
    const onDropWell = jest.fn();
    const positions = { 1: { boxNumber: '5', colour: '#7b4fa3', drag: { type: 'gridbox', id: 5, data: { from: 1 }, label: 'Box 5' } } };
    const { container } = render(<PuckDiagram kind="mitegen-gen2-cryoem" positions={positions} onDropWell={onDropWell} dropAccept="gridbox" dropDisabled={(n) => n === 3} />);
    const well = (n) => container.querySelector(`[data-part="well"][data-position="${n}"]`);
    expect(well(1).getAttribute('draggable')).toBe('true');
    expect(well(2).getAttribute('draggable')).toBeNull();
    const t = dt();
    fireEvent.dragStart(well(1), { dataTransfer: t });
    expect(well(1).getAttribute('data-dragging')).toBe('true');
    expect(parts(container, 'box-top')[0].getAttribute('style')).toContain('opacity');
    fireEvent.dragOver(well(2), { dataTransfer: t });
    expect(well(2).getAttribute('data-over')).toBe('true');
    expect(parts(container, 'drop-ring')).toHaveLength(1);
    fireEvent.dragOver(well(3), { dataTransfer: t });                                // disabled: no ring
    expect(well(3).getAttribute('data-over')).toBeNull();
    fireEvent.drop(well(3), { dataTransfer: t });
    expect(onDropWell).not.toHaveBeenCalled();
    fireEvent.drop(well(2), { dataTransfer: t });
    expect(onDropWell).toHaveBeenCalledTimes(1);
    expect(onDropWell).toHaveBeenCalledWith(2, { type: 'gridbox', id: 5, data: { from: 1 } });
    expect(well(2).getAttribute('data-over')).toBeNull();
    fireEvent.dragEnd(well(1), { dataTransfer: t });
    expect(well(1).getAttribute('data-dragging')).toBeNull();
});

test('drag and drop: an item of another type is not taken; without onDropWell nothing is dropped; the Unipuck takes drops too', () => {
    const dt = () => ({ data: {}, setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k]; }, effectAllowed: '', dropEffect: '' });
    const onDropWell = jest.fn();
    const { container, rerender } = render(<PuckDiagram kind="mitegen-gen2-cryoem" positions={{ 1: { boxNumber: '5', drag: { type: 'pin', id: 1 } } }} onDropWell={onDropWell} dropAccept={['gridbox']} />);
    const t = dt();
    fireEvent.dragStart(container.querySelector('[data-part="well"][data-position="1"]'), { dataTransfer: t });
    const w2 = container.querySelector('[data-part="well"][data-position="2"]');
    fireEvent.dragOver(w2, { dataTransfer: t });
    fireEvent.drop(w2, { dataTransfer: t });
    expect(onDropWell).not.toHaveBeenCalled();
    rerender(<PuckDiagram kind="unipuck" positions={{ 1: { drag: { type: 'pin', id: 1 } } }} onDropWell={onDropWell} />);
    const s5 = container.querySelector('[data-part="socket"][data-position="5"]');
    fireEvent.dragOver(s5, { dataTransfer: t });
    fireEvent.drop(s5, { dataTransfer: t });
    expect(onDropWell).toHaveBeenCalledWith(5, { type: 'pin', id: 1, data: undefined });
});

test('a clipped4 box in a well: drawn with its 4 pockets, the box name on the label (long names cut) and in the tooltip', () => {
    const { container } = render(<PuckDiagram kind="mitegen-gen2-cryoem" positions={{ 2: { kind: 'clipped4', boxName: 'Ribosome A', colour: '#7b4fa3', clipped: [1, 2, 3, 4] }, 3: { boxNumber: '629', colour: '#7b4fa3' } }} />);
    const well = (n) => container.querySelector(`[data-part="well"][data-position="${n}"]`);
    expect(well(2).querySelectorAll('[data-part="clipped-pocket"]')).toHaveLength(4);
    expect(well(2).querySelectorAll('[data-part="autogrid"]')).toHaveLength(4);
    expect(well(2).querySelector('[data-part="box-number"]').textContent).toBe('Riboso…');
    expect(well(2).querySelector('title').textContent).toBe('Position 2: box Ribosome A');
    expect(well(3).querySelectorAll('[data-part="diamond-pocket"]')).toHaveLength(4);
    expect(well(3).querySelector('[data-part="box-number"]').textContent).toBe('629');
});
