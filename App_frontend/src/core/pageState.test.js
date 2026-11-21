/* eslint-disable testing-library/render-result-naming-convention */
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { setPageStateUser, flushPageState, __resetPageStateForTests, getPageState } from './pageState';
import { USER_DATA_KEY } from './config/storageKeys';

jest.mock('./api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api'
}));

// a tiny page: a tab chosen from a list + a free-text filter
function Page({ tabs = ['open', 'paid', 'all'], k = 'test.page' }) {
    const [tab, setTab] = usePageState(`${k}.tab`, 'open', { validate: tabs });
    const [filter, setFilter, resetFilter] = usePageState(`${k}.filter`, '');
    const [draft, setDraft] = usePageState(`${k}.draft`, { a: '', b: 0 });
    return (
        <div>
            <span data-testid="tab">{tab}</span>
            {tabs.map((t) => <button key={t} onClick={() => setTab(t)}>{t}</button>)}
            <input aria-label="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <button onClick={resetFilter}>clear</button>
            <button onClick={() => setDraft((d) => ({ ...d, b: d.b + 1 }))}>inc</button>
            <span data-testid="draft">{JSON.stringify(draft)}</span>
        </div>
    );
}
let server;   // what the fake server holds, per user
const login = async (id) => { localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id }, roles: [] })); await act(async () => { setPageStateUser(id); }); };
const wait = (ms) => act(async () => { jest.advanceTimersByTime(ms); });

beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear(); __resetPageStateForTests(); jest.clearAllMocks();
    server = { 1: {}, 2: {} };
    let current = 1;
    api.get.mockImplementation(async () => ({ data: { state: { ...server[current] } } }));
    api.put.mockImplementation(async (url, body) => { server[current][decodeURIComponent(url.split('/page-state/')[1])] = body.value; return { data: { success: true } }; });
    api.delete.mockImplementation(async (url) => { delete server[current][decodeURIComponent(url.split('/page-state/')[1])]; return { data: { success: true } }; });
    api.__setServerUser = (n) => { current = n; };
});
afterEach(() => { jest.useRealTimers(); });

test('shows the default, then keeps the choice when the page is left and opened again', async () => {
    await login(1);
    const first = render(<Page />);
    expect(screen.getByTestId('tab')).toHaveTextContent('open');
    fireEvent.click(screen.getByText('paid'));
    fireEvent.change(screen.getByLabelText('filter'), { target: { value: 'abc' } });
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
    first.unmount();                       // leave the page
    render(<Page />);                      // come back
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
    expect(screen.getByLabelText('filter')).toHaveValue('abc');
});

test('survives a browser reload (state rebuilt from the browser copy, before the server answers)', async () => {
    await login(1);
    const first = render(<Page />);
    fireEvent.click(screen.getByText('all'));
    first.unmount();
    __resetPageStateForTests();            // a reload: all memory is gone, localStorage stays
    api.get.mockImplementation(() => new Promise(() => {}));   // server not answered yet
    render(<Page />);
    expect(screen.getByTestId('tab')).toHaveTextContent('all');
});

test('is saved to the server shortly after a change (one write, the last value), and in full when flushed', async () => {
    await login(1);
    render(<Page />);
    fireEvent.change(screen.getByLabelText('filter'), { target: { value: 'a' } });
    fireEvent.change(screen.getByLabelText('filter'), { target: { value: 'ab' } });
    fireEvent.change(screen.getByLabelText('filter'), { target: { value: 'abc' } });
    expect(api.put).not.toHaveBeenCalled();
    await wait(600);
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put.mock.calls[0][0]).toBe('/page-state/test.page.filter');
    expect(api.put.mock.calls[0][1]).toEqual({ value: 'abc' });
    expect(api.put.mock.calls[0][2]).toEqual({ __realToken: true });   // never the previewed user's token
    fireEvent.click(screen.getByText('paid'));
    await act(async () => { await flushPageState(); });                // e.g. just before logout
    expect(server[1]['test.page.tab']).toBe('paid');
});

test('survives logout: after logging in again the server copy is back, even with the browser copy gone', async () => {
    await login(1);
    const first = render(<Page />);
    fireEvent.click(screen.getByText('paid'));
    await act(async () => { await flushPageState(); });
    first.unmount();
    await act(async () => { setPageStateUser(null); localStorage.clear(); });   // logout (+ another browser: nothing local)
    await login(1);
    render(<Page />);
    await wait(10);
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
});

test('is per user: another user on the same browser gets his own, the first one finds hers again', async () => {
    await login(1);
    let r = render(<Page />);
    fireEvent.click(screen.getByText('paid'));
    await act(async () => { await flushPageState(); });
    r.unmount();
    api.__setServerUser(2);
    await login(2);
    r = render(<Page />);
    expect(screen.getByTestId('tab')).toHaveTextContent('open');   // default for user 2
    fireEvent.click(screen.getByText('all'));
    await act(async () => { await flushPageState(); });
    r.unmount();
    api.__setServerUser(1);
    await login(1);
    render(<Page />);
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
});

test('a saved value that is no longer valid falls back to the default without an error or a write', async () => {
    await login(1);
    const first = render(<Page />);
    fireEvent.click(screen.getByText('all'));
    await act(async () => { await flushPageState(); });
    first.unmount();
    api.put.mockClear();
    render(<Page tabs={['open', 'paid']} />);   // the "all" tab was removed
    expect(screen.getByTestId('tab')).toHaveTextContent('open');
    await wait(600);
    expect(api.put).not.toHaveBeenCalled();
    expect(getPageState('test.page.tab')).toBe('all');   // nothing deleted until the user picks something else
});

test('validate can be a function (e.g. "the year still exists")', async () => {
    await login(1);
    function Year({ years }) {
        const [y, setY] = usePageState('test.year', 2024, { validate: (v) => years.includes(v) });
        return <button onClick={() => setY(2020)}>{`year ${y}`}</button>;
    }
    const a = render(<Year years={[2020, 2024]} />);
    fireEvent.click(screen.getByText('year 2024'));
    a.unmount();
    render(<Year years={[2024, 2025]} />);
    expect(screen.getByText('year 2024')).toBeInTheDocument();
});

test('the server copy fills in what this browser does not have, but never overwrites what was just changed here', async () => {
    server[1] = { 'test.page.tab': 'all', 'test.page.filter': 'from server' };
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 1 }, roles: [] }));
    let release;
    api.get.mockImplementation(() => new Promise((r) => { release = () => r({ data: { state: { ...server[1] } } }); }));
    await act(async () => { setPageStateUser(1); });
    render(<Page />);
    fireEvent.click(screen.getByText('paid'));          // changed here before the server answered
    await act(async () => { release(); });
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');             // local change wins
    expect(screen.getByLabelText('filter')).toHaveValue('from server');       // untouched key comes from the server
});

test('reset forgets the saved value and deletes it on the server', async () => {
    await login(1);
    render(<Page />);
    fireEvent.change(screen.getByLabelText('filter'), { target: { value: 'abc' } });
    await wait(600);
    expect(server[1]['test.page.filter']).toBe('abc');
    fireEvent.click(screen.getByText('clear'));
    expect(screen.getByLabelText('filter')).toHaveValue('');
    await wait(600);
    expect(api.delete).toHaveBeenCalledWith('/page-state/test.page.filter', { __realToken: true });
    expect(server[1]['test.page.filter']).toBeUndefined();
});

test('object drafts with functional updates; two components using one key stay in step', async () => {
    await login(1);
    render(<><Page /><Page /></>);
    fireEvent.click(screen.getAllByText('inc')[0]);
    fireEvent.click(screen.getAllByText('inc')[1]);
    expect(screen.getAllByTestId('draft').map((n) => n.textContent)).toEqual(['{"a":"","b":2}', '{"a":"","b":2}']);
});

test('a failing server never shows an error and the browser copy still works', async () => {
    api.put.mockRejectedValue(new Error('offline'));
    api.get.mockRejectedValue(new Error('offline'));
    await login(1);
    const r = render(<Page />);
    fireEvent.click(screen.getByText('paid'));
    await wait(600);
    r.unmount();
    render(<Page />);
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
});

test('before anyone is logged in it still works in memory but nothing is saved anywhere', async () => {
    render(<Page />);
    fireEvent.click(screen.getByText('paid'));
    expect(screen.getByTestId('tab')).toHaveTextContent('paid');
    await wait(600);
    expect(api.put).not.toHaveBeenCalled();
    expect(Object.keys(localStorage)).toHaveLength(0);
});

test('the third argument may be the validate array or function itself (as modules call it)', async () => {
    await login(1);
    function Direct() {
        const [a, setA] = usePageState('test.direct.a', 'x', ['x', 'y']);
        const [b, setB] = usePageState('test.direct.b', 1, (v) => v < 5);
        return <><button onClick={() => { setA('z'); setB(9); }}>go</button><span data-testid="ab">{`${a}-${b}`}</span></>;
    }
    const r = render(<Direct />);
    fireEvent.click(screen.getByText('go'));
    r.unmount();
    render(<Direct />);
    expect(screen.getByTestId('ab')).toHaveTextContent('x-1');   // both saved values invalid -> defaults
});
