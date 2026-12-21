/* eslint-disable testing-library/no-node-access, testing-library/no-container */
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import Plot from './Plot';
import Sparkline from './Sparkline';
import Gauge from './Gauge';
import UsageBar from './UsageBar';
import BarStrips from './BarStrips';
import { numberText, timeTicks, DAY } from './format';

// jsdom gives every element a size of 0: the pointer is put in the drawing's own coordinates
const size = (el, width, height) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, width, height }); };
const paths = (container) => [...container.querySelectorAll('path')].map((p) => p.getAttribute('d'));

describe('numbers and times', () => {
    test('units', () => {
        expect([numberText(1500000, 'B'), numberText(2500, 'bit/s'), numberText(45, '%'), numberText(21.5, '°C'), numberText(3)]).toEqual(['1.5 MB', '2.5 kbit/s', '45%', '21.5 °C', '3']);
        expect(numberText(null, 'B')).toBe('');
    });
    test('a time axis: the clock within two days, the date where a day begins; else dates', () => {
        const from = new Date(2030, 2, 4, 20, 0).getTime();
        const near = timeTicks(from, from + 12 * 3600000);
        expect(near.map((t) => t.text)).toContain('00:00');
        expect(near.find((t) => t.text === '00:00').under).toBe('05/03/2030');
        const far = timeTicks(from, from + 20 * DAY);
        expect(far.every((t) => /^\d{2}\/\d{2}\/2030$/.test(t.text))).toBe(true);
    });
});

describe('Plot', () => {
    const at = (h) => new Date(2030, 2, 4, h, 0).getTime();
    const history = [
        { name: 'running', kind: 'line', x: [at(1), at(2), at(3), at(4)], y: [1, 2, null, 4] },
        { name: 'pending', kind: 'line', dash: true, colour: 'warn', x: [at(1), at(2), at(3), at(4)], y: [5, 6, 7, 8] }
    ];
    test('a missing value is a gap, never joined across', () => {
        const { container } = render(<Plot x={{ type: 'time' }} y={{ zero: true, whole: true }} series={history} />);
        const [running, pending] = paths(container);
        expect(running.match(/M/g)).toHaveLength(2);
        expect(pending.match(/M/g)).toHaveLength(1);
        expect(screen.getByText('running')).toBeInTheDocument();
    });
    test('on a time axis hovering gives the moment and every line there; clicking reports the point', () => {
        const onPointClick = jest.fn();
        render(<Plot x={{ type: 'time' }} series={history} height={200} onPointClick={onPointClick} />);
        const svg = screen.getByTestId('plot');
        size(svg, 600, 200);
        fireEvent.mouseMove(svg, { clientX: 55, clientY: 100 });
        expect(screen.getByRole('status')).toHaveTextContent('04/03/2030 01:00running: 1pending: 5');
        fireEvent.click(svg, { clientX: 55, clientY: 160 });
        expect(onPointClick).toHaveBeenCalledWith(expect.objectContaining({ index: 0, x: at(1) }));
    });
    test('bars over names, with a cut-off line; the words of a point can be given', () => {
        const { container } = render(<Plot x={{ type: 'category' }} y={{ min: 0, max: 1 }} lines={[{ axis: 'y', value: 0.6, label: 'cut-off' }]}
            series={[{ name: 'best', kind: 'bar', x: ['alpha', 'beta'], y: [0.9, 0.4], labels: ['alpha 0.90', 'beta 0.40'] }]} />);
        expect(container.querySelectorAll('g[fill] > rect')).toHaveLength(2);
        expect(screen.getByText('alpha')).toBeInTheDocument();
        expect(screen.getByText('cut-off')).toBeInTheDocument();
    });
    test('no point at all: the words given', () => {
        render(<Plot series={[{ name: 's', x: [], y: [] }]} empty="No history yet" />);
        expect(screen.getByText('No history yet')).toBeInTheDocument();
        expect(screen.queryByTestId('plot')).toBeNull();
    });
});

test('Sparkline: a gap stays a gap; hovering gives moment and value; nothing draws an empty box', () => {
    const at = (h) => new Date(2030, 2, 4, h, 0).getTime();
    const { container, rerender } = render(<Sparkline points={[[at(1), 10], [at(2), null], [at(3), 30]]} min={0} max={100} unit="%" />);
    const svg = screen.getByRole('img', { name: 'Trend' });
    size(svg, 120, 32);
    expect(paths(container)[0].match(/M/g)).toHaveLength(2);
    fireEvent.mouseMove(svg, { clientX: 118, clientY: 10 });
    expect(screen.getByRole('status')).toHaveTextContent('04/03/2030 03:00 · 30%');
    rerender(<Sparkline points={[]} />);
    expect(screen.getByRole('img')).toBeInTheDocument();
});

test('Gauge and UsageBar write the word as well as the colour; no value draws nothing', () => {
    const { container, rerender } = render(<Gauge label="/scratch" value={93.4} status="critical" limit={90} />);
    expect(screen.getByRole('img', { name: '/scratch: 93% CRITICAL' })).toBeInTheDocument();
    expect(screen.getByText('limit 90%')).toBeInTheDocument();
    // another unit: the number and its unit, the arc filled by value / max, the limit in the same unit
    rerender(<Gauge label="CPU temp" value={36} unit="°C" max={90} status="warning" limit={33} />);
    expect(screen.getByRole('img', { name: 'CPU temp: 36 °C WARNING' })).toBeInTheDocument();
    expect(screen.getByText('limit 33 °C')).toBeInTheDocument();
    expect(container.querySelectorAll('path')[1]).toHaveAttribute('stroke-dasharray', '40 100');
    rerender(<Gauge label="x" value={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UsageBar label="RAM" value={85} warn={80} crit={95} limit={90} />);
    expect(screen.getByRole('progressbar', { name: 'RAM' })).toHaveAttribute('aria-valuenow', '85');
    expect(container).toHaveTextContent('RAM85% / limit 90% WARNING');
});

test('BarStrips: each strip its own scale; pointing lists the figures; click and Enter open', () => {
    const onOpen = jest.fn();
    render(<BarStrips items={[{ key: 1, name: 'one' }, { key: 2, name: 'two', faded: true, mark: '!' }]} selected={2} onOpen={onOpen}
        strips={[{ key: 'a', label: 'ipTM', values: [0.5, 0.9], max: 1, line: 0.6 }, { key: 'b', label: 'PAE', values: [12, null], max: 32, digits: 1 }]} />);
    const second = screen.getByRole('button', { name: 'two: ipTM: 0.90, PAE: -' });
    fireEvent.mouseEnter(second);
    expect(screen.getByRole('status')).toHaveTextContent('twoipTM: 0.90PAE: -');
    fireEvent.click(second);
    fireEvent.keyDown(screen.getByRole('button', { name: 'one: ipTM: 0.50, PAE: 12.0' }), { key: 'Enter' });
    expect(onOpen.mock.calls).toEqual([[2], [1]]);
    expect(screen.getByTestId('strip-selected')).toBeInTheDocument();
    expect(screen.getByText('!')).toBeInTheDocument();
});
