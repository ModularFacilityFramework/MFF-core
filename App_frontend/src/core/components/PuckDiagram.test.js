/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// The shared puck drawing (coreApi.ui.PuckDiagram).
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import PuckDiagram, { rimPath } from './PuckDiagram';

const parts = (c, name) => [...c.querySelectorAll(`[data-part="${name}"]`)];

test('the MiTeGen Gen 2.0 cryo-EM puck: 12 wells, numbers 1 to 8 engraved on the rim, the lid and the screw', () => {
    const { container } = render(<PuckDiagram kind="mitegen-gen2-cryoem" />);
    expect(parts(container, 'well')).toHaveLength(12);
    expect(parts(container, 'engraved-number').map((t) => t.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(parts(container, 'lid')).toHaveLength(1);
    expect(parts(container, 'screw')).toHaveLength(1);
    expect(parts(container, 'box-top')).toHaveLength(0);
    expect(parts(container, 'empty-number')).toHaveLength(12);
    expect(PuckDiagram.kinds).toEqual(['mitegen-gen2-cryoem']);
});

test('the rim has two round notches, at the top and the bottom', () => {
    const d = rimPath({ cx: 925, cy: 925, radius: 900, notches: [{ angle: -90, r: 75 }, { angle: 90, r: 75 }] });
    expect(d.match(/A75,75 0 0 0/g)).toHaveLength(2);
    expect(d.match(/A900,900 0 0 1/g)).toHaveLength(2);
});

test('a grid box in a well is its top: a disc in the box colour with the position and box numbers; grey when no colour', () => {
    const { container } = render(<PuckDiagram positions={{ 3: { boxNumber: '629', colour: '#7b4fa3', label: 'Lysozyme' }, 9: { boxNumber: '7' } }} />);
    const tops = parts(container, 'box-top');
    expect(tops).toHaveLength(2);
    const three = container.querySelector('[data-part="well"][data-position="3"]');
    expect(three.querySelector('[data-part="box-top"] circle').style.fill).toBe('#7b4fa3');
    expect(three.querySelector('[data-part="position-number"]').textContent).toBe('3');
    expect(three.querySelector('[data-part="box-number"]').textContent).toBe('629');
    expect(three.querySelector('title').textContent).toBe('Position 3: box 629 - Lysozyme');
    const nine = container.querySelector('[data-part="well"][data-position="9"]');
    expect(nine.querySelector('[data-part="box-top"] circle').style.fill).toBe('var(--item-box-grey)');
    expect(parts(container, 'empty-number')).toHaveLength(10);
});

test('onSelect: a click, Enter or Space on a well gives its position; the selected well has a ring', () => {
    const seen = [];
    const { container } = render(<PuckDiagram selected={5} onSelect={(n) => seen.push(n)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Position 2: empty' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Position 11: empty' }), { key: 'Enter' });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Position 12: empty' }), { key: ' ' });
    expect(seen).toEqual([2, 11, 12]);
    expect(parts(container, 'selection')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Position 5: empty' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Position 6: empty' }).getAttribute('aria-pressed')).toBe('false');
});

test('without onSelect the wells are not buttons', () => {
    render(<PuckDiagram />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
});

test('an unknown kind shows a notice and does not crash', () => {
    render(<PuckDiagram kind="nothing-like-it" />);
    expect(screen.getByRole('alert').textContent).toContain('nothing-like-it');
});

test('no two wells of the Gen 2.0 puck overlap (the given centres are at least 320 apart)', () => {
    const { container } = render(<PuckDiagram />);
    const circles = parts(container, 'well').map((w) => { const c = w.querySelector('circle'); return [Number(c.getAttribute('cx')), Number(c.getAttribute('cy')), Number(c.getAttribute('r'))]; });
    for (let i = 0; i < circles.length; i += 1) for (let j = i + 1; j < circles.length; j += 1) {
        expect(Math.hypot(circles[i][0] - circles[j][0], circles[i][1] - circles[j][1])).toBeGreaterThanOrEqual(circles[i][2] + circles[j][2] - 1);
    }
});
