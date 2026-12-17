import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { __resetPageStateForTests } from '../../pageState';
import DrillDownPie from './DrillDownPie';
import { buildSlices, percentText, slicePath } from './pieGeometry';
import { normalizeSlices, fetchSlices } from './chartData';

const DATA = [
    { key: 'a', name: 'Alpha', value: 6 },
    { key: 'b', name: 'Beta', value: 3 },
    { key: 'c', name: 'Gamma', value: 1 }
];

describe('pieGeometry', () => {
    test('buildSlices drops non-positive values, assigns fractions that add up and colours', () => {
        const { total, slices } = buildSlices([{ key: 1, name: 'x', value: 2 }, { key: 2, name: 'y', value: 0 }, { key: 3, name: 'z', value: 2 }, { key: 4, name: 'bad', value: -1 }]);
        expect(total).toBe(4);
        expect(slices.map((s) => s.key)).toEqual([1, 3]);
        expect(slices[0].fraction).toBeCloseTo(0.5);
        expect(slices[0].color).toBeTruthy();
        expect(slices[0].color).not.toBe(slices[1].color);
    });
    test('a single slice is a full circle path, percentText formats', () => {
        const { slices } = buildSlices([{ key: 1, name: 'only', value: 5 }]);
        expect(slices[0].whole).toBe(true);
        expect(slicePath(150, 150, 100, 0, slices[0].start, slices[0].end, slices[0].whole)).toMatch(/A/);
        expect(percentText(0.5)).toBe('50%');
    });
});

describe('chartData', () => {
    test('normalizeSlices accepts a response body, an array, and fills a missing name', () => {
        expect(normalizeSlices({ success: true, data: [{ key: 1, name: 'a', value: '3' }] })).toEqual([{ key: 1, name: 'a', value: 3 }]);
        expect(normalizeSlices([{ key: 7, value: 2, name: '' }])[0]).toMatchObject({ name: 'Unknown', key: 7, value: 2 });
        expect(normalizeSlices(null)).toEqual([]);
        expect(normalizeSlices([{ name: 'nan', value: 'x' }])).toEqual([]);
    });
    test('fetchSlices calls the client with params and normalizes', async () => {
        const api = { get: jest.fn().mockResolvedValue({ data: { success: true, data: [{ key: 1, name: 'a', value: 1 }] } }) };
        const out = await fetchSlices(api, '/x', { groupId: 3 });
        expect(api.get).toHaveBeenCalledWith('/x', { params: { groupId: 3 } });
        expect(out).toHaveLength(1);
    });
});

describe('DrillDownPie', () => {
    test('renders a slice per entry, legend, total and a title', () => {
        render(<DrillDownPie title="Things" data={DATA} />);
        expect(screen.getByText('Things')).toBeInTheDocument();
        expect(screen.getByTestId('drilldown-pie-slice-a')).toBeInTheDocument();
        expect(screen.getByTestId('drilldown-pie-slice-c')).toBeInTheDocument();
        expect(screen.getByTestId('drilldown-pie-legend')).toHaveTextContent('Alpha (6)');
        expect(screen.getByTestId('drilldown-pie-total')).toHaveTextContent('Total: 10');
        expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
    });

    test('empty and loading and error states', async () => {
        const view = render(<DrillDownPie data={[]} emptyText="Nothing here" />);
        expect(screen.getByText('Nothing here')).toBeInTheDocument();
        view.unmount();
        let resolve;
        render(<DrillDownPie loadData={() => new Promise((r) => { resolve = r; })} loadingText="Wait..." />);
        expect(screen.getByRole('status')).toHaveTextContent('Wait...');
        await waitFor(() => expect(resolve).toBeDefined());
        await act(async () => { resolve(DATA); });
        expect(await screen.findByTestId('drilldown-pie-slice-a')).toBeInTheDocument();
    });

    test('a failing loader shows the server message', async () => {
        const err = Object.assign(new Error('boom'), { response: { data: { message: 'Failed to load groups distribution' } } });
        render(<DrillDownPie loadData={() => Promise.reject(err)} />);
        expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load groups distribution');
    });

    test('hover shows a tooltip with name, value and percentage', () => {
        render(<DrillDownPie data={DATA} />);
        fireEvent.mouseEnter(screen.getByTestId('drilldown-pie-slice-b'), { clientX: 10, clientY: 10 });
        const tip = screen.getByRole('tooltip');
        expect(tip).toHaveTextContent('Beta');
        expect(tip).toHaveTextContent('3');
        expect(tip).toHaveTextContent('30%');
    });

    test('linked mode: click selects, click again clears, Reset clears and tells the parent', () => {
        const onSelect = jest.fn();
        render(<DrillDownPie data={DATA} onSelect={onSelect} />);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-a'));
        expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'a' }));
        expect(screen.getByTestId('drilldown-pie-slice-a')).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-a'));
        expect(onSelect).toHaveBeenLastCalledWith(null);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-b'));
        fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
        expect(onSelect).toHaveBeenLastCalledWith(null);
        expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
    });

    test('controlled selection follows selectedKey', () => {
        const { rerender } = render(<DrillDownPie data={DATA} selectedKey="b" onSelect={() => {}} />);
        expect(screen.getByTestId('drilldown-pie-slice-b')).toHaveAttribute('aria-pressed', 'true');
        rerender(<DrillDownPie data={DATA} selectedKey={null} onSelect={() => {}} />);
        expect(screen.getByTestId('drilldown-pie-slice-b')).toHaveAttribute('aria-pressed', 'false');
    });

    test('keyboard Enter activates a slice', () => {
        const onSelect = jest.fn();
        render(<DrillDownPie data={DATA} onSelect={onSelect} />);
        fireEvent.keyDown(screen.getByTestId('drilldown-pie-slice-c'), { key: 'Enter' });
        expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ key: 'c' }));
    });

    test('drill-down into static children, breadcrumb, back to root and Reset', () => {
        const data = [
            { key: 'eu', name: 'Europe', value: 5, children: [{ key: 'uk', name: 'UK', value: 3 }, { key: 'fr', name: 'France', value: 2 }] },
            { key: 'as', name: 'Asia', value: 4 }
        ];
        render(<DrillDownPie data={data} drillDown rootLabel="World" />);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-eu'));
        expect(screen.getByTestId('drilldown-pie-slice-uk')).toBeInTheDocument();
        expect(screen.queryByTestId('drilldown-pie-slice-as')).not.toBeInTheDocument();
        expect(screen.getByTestId('drilldown-pie-breadcrumb')).toHaveTextContent('World › Europe');
        fireEvent.click(screen.getByRole('button', { name: 'World' }));
        expect(screen.getByTestId('drilldown-pie-slice-as')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-eu'));
        fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
        expect(screen.getByTestId('drilldown-pie-slice-as')).toBeInTheDocument();
    });

    test('drill-down with a loader calls it with the path of slices drilled into', async () => {
        const loadData = jest.fn(async (path) => (path.length === 0 ? [{ key: 'x', name: 'X', value: 2 }] : [{ key: 'x1', name: 'X1', value: 2 }]));
        render(<DrillDownPie loadData={loadData} drillDown />);
        fireEvent.click(await screen.findByTestId('drilldown-pie-slice-x'));
        expect(await screen.findByTestId('drilldown-pie-slice-x1')).toBeInTheDocument();
        expect(loadData).toHaveBeenLastCalledWith([expect.objectContaining({ key: 'x' })]);
    });

    test('drillDown predicate decides which slices drill', () => {
        const data = [{ key: 'p', name: 'P', value: 2, children: [{ key: 'p1', name: 'P1', value: 1 }] }, { key: 'q', name: 'Q', value: 2, children: [{ key: 'q1', name: 'Q1', value: 1 }] }];
        render(<DrillDownPie data={data} drillDown={(s) => s.key === 'p'} />);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-q'));
        expect(screen.queryByTestId('drilldown-pie-slice-q1')).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-p'));
        expect(screen.getByTestId('drilldown-pie-slice-p1')).toBeInTheDocument();
    });

    test('changing reloadKey reloads, and a new loader identity alone never loops', async () => {
        const loadData = jest.fn(async () => DATA);
        const { rerender } = render(<DrillDownPie loadData={loadData} reloadKey={1} />);
        await screen.findByTestId('drilldown-pie-slice-a');
        rerender(<DrillDownPie loadData={loadData} reloadKey={1} />);
        rerender(<DrillDownPie loadData={async () => DATA} reloadKey={1} />);
        await waitFor(() => expect(loadData).toHaveBeenCalledTimes(1));
        rerender(<DrillDownPie loadData={loadData} reloadKey={2} />);
        await waitFor(() => expect(loadData).toHaveBeenCalledTimes(2));
    });

    test('a single slice renders as a full circle', () => {
        render(<DrillDownPie data={[{ key: 'only', name: 'Only', value: 4 }]} />);
        expect(screen.getByTestId('drilldown-pie-slice-only').getAttribute('d')).toMatch(/A/);
        expect(screen.getByTestId('drilldown-pie-legend')).toHaveTextContent('Only (4)');
    });

    test('custom colours and valueFormatter are used', () => {
        render(<DrillDownPie data={DATA} colors={['#111111', '#222222', '#333333']} valueFormatter={(v) => `${v} items`} />);
        expect(screen.getByTestId('drilldown-pie-slice-a')).toHaveAttribute('fill', '#111111');
        expect(screen.getByTestId('drilldown-pie-total')).toHaveTextContent('10 items');
    });
});

describe('the open level is remembered (rememberAs)', () => {
    const nested = [{ key: 'a', name: 'Alpha', value: 2, children: [{ key: 'a1', name: 'A one', value: 2 }] }, { key: 'b', name: 'Beta', value: 1 }];
    beforeEach(() => { localStorage.clear(); __resetPageStateForTests(); });

    test('the page comes back as it was left; without a name it starts at the top', () => {
        const { unmount } = render(<DrillDownPie data={nested} drillDown rememberAs="test.pie" />);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-a'));
        unmount();
        render(<DrillDownPie data={nested} drillDown rememberAs="test.pie" />);
        expect(screen.getByTestId('drilldown-pie-slice-a1')).toBeInTheDocument();
        fireEvent.click(screen.getByText('Reset'));
        expect(screen.getByTestId('drilldown-pie-slice-b')).toBeInTheDocument();
    });

    test('a level that is gone falls back to the top', () => {
        const { unmount } = render(<DrillDownPie data={nested} drillDown rememberAs="test.pie" />);
        fireEvent.click(screen.getByTestId('drilldown-pie-slice-a'));
        unmount();
        render(<DrillDownPie data={[nested[1]]} drillDown rememberAs="test.pie" />);
        expect(screen.getByTestId('drilldown-pie-slice-b')).toBeInTheDocument();
    });

    test('with loadData the kept path is asked again, and an empty one goes back to the top', async () => {
        let children = [{ key: 'a1', name: 'A one', value: 2 }];
        const loadData = async (path) => (path.length ? children : nested.map(({ children: _, ...d }) => d));
        const { unmount } = render(<DrillDownPie loadData={loadData} drillDown rememberAs="test.pie" />);
        fireEvent.click(await screen.findByTestId('drilldown-pie-slice-a'));
        await screen.findByTestId('drilldown-pie-slice-a1');
        unmount();
        const { unmount: leave } = render(<DrillDownPie loadData={loadData} drillDown rememberAs="test.pie" />);
        expect(await screen.findByTestId('drilldown-pie-slice-a1')).toBeInTheDocument();
        leave();
        children = [];
        render(<DrillDownPie loadData={loadData} drillDown rememberAs="test.pie" />);
        expect(await screen.findByTestId('drilldown-pie-slice-b')).toBeInTheDocument();
    });
});
