/* eslint-disable testing-library/no-node-access, testing-library/no-container */
// The shared grid box drawing (coreApi.ui.GridBoxDiagram).
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import GridBoxDiagram, { outlinePath } from './GridBoxDiagram';
import { __resetPageStateForTests } from '../pageState';

beforeEach(() => { localStorage.clear(); __resetPageStateForTests(); });

const parts = (c, name) => [...c.querySelectorAll(`[data-part="${name}"]`)];

test('draws the box: 4 diamond pockets, 2 clipped pockets, 4 seats, 6 holes and the centre hole', () => {
    const { container } = render(<GridBoxDiagram boxNumber="629" />);
    expect(parts(container, 'diamond-pocket')).toHaveLength(4);
    expect(parts(container, 'clipped-pocket')).toHaveLength(2);
    expect(parts(container, 'seat')).toHaveLength(4);
    expect(parts(container, 'through-hole')).toHaveLength(3);
    expect(parts(container, 'shallow-hole')).toHaveLength(3);
    expect(parts(container, 'centre-bore')).toHaveLength(1);
    expect(parts(container, 'autogrid')).toHaveLength(0);
    expect(parts(container, 'grid')).toHaveLength(0);
    expect(screen.getByText('Clipped')).toBeTruthy();
    expect(screen.getByText('Unclipped')).toBeTruthy();
    expect(screen.getByText('Box 629')).toBeTruthy();
    expect(screen.getAllByText('3')).toHaveLength(2);        // position 3 numbered on both sides
});

test('the outline is a circle of 125 with a round bite exactly on the line between the two sides: two arcs, the second the notch of radius 20', () => {
    const d = outlinePath();
    expect(d.startsWith('M19.94,-123.40')).toBe(true);          // the rim meets the notch at (+-19.9, -123.4)
    expect(d).toMatch(/A125,125 0 1 1/);
    expect(d).toMatch(/A20,20 0 0 0/);
});

test('copper only where a grid is in place; arrays and objects both name the positions', () => {
    const { container } = render(<GridBoxDiagram clipped={[1, 4]} unclipped={{ 2: true, 3: false }} orientation="up" />);
    expect(parts(container, 'autogrid').map((g) => g.getAttribute('data-position'))).toEqual(['1', '4']);
    expect(parts(container, 'grid').map((g) => g.getAttribute('data-position'))).toEqual(['2']);
});

test('the box colour is used when it is a hex value; anything else is grey', () => {
    const { container, rerender } = render(<GridBoxDiagram colour="#7b4fa3" orientation="up" />);
    expect(parts(container, 'outline')[0].style.fill).toBe('#7b4fa3');
    rerender(<GridBoxDiagram colour="red; background:url(x)" orientation="up" />);
    expect(parts(container, 'outline')[0].style.fill).toBe('var(--item-box-grey)');
    rerender(<GridBoxDiagram orientation="up" />);
    expect(parts(container, 'outline')[0].style.fill).toBe('var(--item-box-grey)');
});

test('notch down is the default and turns the drawing 180 degrees; the switch changes it and is remembered per user', () => {
    const { container, unmount } = render(<GridBoxDiagram />);
    expect(container.querySelector('g[transform="rotate(180)"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notch down' }).getAttribute('aria-pressed')).toBe('true');
    // upright text: the Clipped side is the drawing's left, so notch down it sits on the right of the screen
    const clippedX = Number(parts(container, 'side-clipped')[0].getAttribute('x'));
    const unclippedX = Number(parts(container, 'side-unclipped')[0].getAttribute('x'));
    expect(clippedX).toBeGreaterThan(unclippedX);
    // position 1 is at the notch end: the bottom when the notch is down
    const y1 = Number(parts(container, 'clipped-number').find((t) => t.getAttribute('data-position') === '1').getAttribute('y'));
    const y4 = Number(parts(container, 'clipped-number').find((t) => t.getAttribute('data-position') === '4').getAttribute('y'));
    expect(y1).toBeGreaterThan(y4);

    fireEvent.click(screen.getByRole('button', { name: 'Notch up' }));
    expect(container.querySelector('g[transform="rotate(180)"]')).toBeNull();
    expect(Number(parts(container, 'side-clipped')[0].getAttribute('x'))).toBeLessThan(0);
    const up1 = Number(parts(container, 'clipped-number').find((t) => t.getAttribute('data-position') === '1').getAttribute('y'));
    expect(up1).toBeLessThan(0);
    unmount();
    render(<GridBoxDiagram />);
    expect(screen.getByRole('button', { name: 'Notch up' }).getAttribute('aria-pressed')).toBe('true');
});

test('a given orientation is fixed and there is no switch', () => {
    const { container } = render(<GridBoxDiagram orientation="up" />);
    expect(screen.queryByRole('button', { name: 'Notch down' })).toBeNull();
    expect(container.querySelector('g[transform="rotate(180)"]')).toBeNull();
});

test('labels sit beside their positions, long ones are cut and keep their full text as the tooltip', () => {
    const { container } = render(<GridBoxDiagram orientation="up" clipped={[1]} clippedLabels={{ 1: 'Lysozyme' }} unclippedLabels={{ 2: 'A very long sample name here' }} />);
    expect(parts(container, 'clipped-label')[0].textContent).toContain('Lysozyme');
    const long = parts(container, 'unclipped-label')[0];
    expect(long.textContent).toContain('…');
    expect(long.querySelector('title').textContent).toBe('A very long sample name here');
});

test('a screen reader gets a summary', () => {
    render(<GridBoxDiagram boxNumber="7" clipped={[2]} unclipped={[1, 3]} orientation="up" />);
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe('Grid box 7, notch up; clipped positions in use: 2; unclipped positions in use: 1, 3');
});

test('positions can be given as {position, label} entries, and size can be small', () => {
    const { container } = render(<GridBoxDiagram orientation="up" size="small" clipped={[{ position: 2, label: 'Apo' }]} unclipped={[{ position: 4 }]} />);
    expect(parts(container, 'autogrid').map((g) => g.getAttribute('data-position'))).toEqual(['2']);
    expect(parts(container, 'grid').map((g) => g.getAttribute('data-position'))).toEqual(['4']);
    expect(parts(container, 'clipped-label')[0].textContent).toContain('Apo');
    expect(container.querySelector('svg').style.width).toBe('150px');
});

test('kind clipped4: the box of 4 clipped grids, identified by a name: 4 pockets, no unclipped side, copper where a grid is, the name under the drawing', () => {
    expect(GridBoxDiagram.kinds).toEqual(['hybrid', 'clipped4']);
    const { container } = render(<GridBoxDiagram kind="clipped4" boxName="Ribosome A" clipped={[1, 4]} clippedLabels={{ 1: 'Lysozyme' }} unclipped={[2]} orientation="down" />);
    expect(parts(container, 'clipped-pocket')).toHaveLength(4);
    expect(parts(container, 'diamond-pocket')).toHaveLength(0);
    expect(parts(container, 'grid')).toHaveLength(0);                                   // no unclipped side
    expect(parts(container, 'autogrid').map((g) => g.getAttribute('data-position'))).toEqual(['1', '4']);
    expect(parts(container, 'clipped-number').map((t) => t.textContent)).toEqual(['1', '2', '3', '4']);
    expect(parts(container, 'clipped-label')).toHaveLength(1);
    expect(parts(container, 'box-name')[0].textContent).toContain('Ribosome A');
    expect(parts(container, 'box-number')).toHaveLength(0);
    expect(screen.queryByText('Unclipped')).toBeNull();
    expect(container.querySelector('svg').getAttribute('aria-label')).toBe('Clipped grid box (4 positions) Ribosome A, notch down; positions in use: 1, 4');
});

test('kind clipped4 without boxName shows boxNumber as the name, as written; the default kind is unchanged', () => {
    const { container, rerender } = render(<GridBoxDiagram kind="clipped4" boxNumber="Mix 2" orientation="up" />);
    expect(parts(container, 'box-name')[0].textContent).toContain('Mix 2');
    rerender(<GridBoxDiagram boxNumber="629" orientation="up" />);
    expect(screen.getByText('Box 629')).toBeTruthy();
    expect(parts(container, 'diamond-pocket')).toHaveLength(4);
});

test('every kind has the same outer box (same viewBox, so the same circle diameter at one size), with or without labels', () => {
    const boxes = [
        <GridBoxDiagram key="a" orientation="up" size="small" />,
        <GridBoxDiagram key="b" orientation="up" size="small" clipped={[{ position: 1, label: 'Apo' }]} />,
        <GridBoxDiagram key="c" orientation="up" size="small" kind="clipped4" boxName="Ribosome" />,
        <GridBoxDiagram key="d" orientation="up" size="small" kind="clipped4" clipped={[{ position: 2, label: 'Apo' }]} />,
    ];
    const views = boxes.map((b) => render(b).container.querySelector('svg').getAttribute('viewBox'));
    expect(new Set(views).size).toBe(1);
});
