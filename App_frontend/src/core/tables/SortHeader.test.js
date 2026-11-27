/* eslint-disable testing-library/no-node-access */
// The two sort buttons and the remembered sort: leaving the page, reloading, hidden columns, and a guard that every
// table in core uses them.
import React, { useState } from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import SortHeader from './SortHeader';
import { useSortedRows } from './useSortedRows';
import { __resetPageStateForTests, getPageState, setPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(() => Promise.resolve({ data: { state: {} } })), put: jest.fn(() => Promise.resolve({})), delete: jest.fn(() => Promise.resolve({})) } }));

const ROWS = [{ n: '20', who: 'b' }, { n: '1', who: null }, { n: '3', who: 'a' }];

function Table({ rememberAs = 'test.page.table', defaultSort = null, withWho = true }) {
    const [rows] = useState(ROWS);
    const columns = { n: (r) => r.n, ...(withWho ? { who: (r) => r.who } : {}) };
    const table = useSortedRows(rows, columns, { rememberAs, defaultSort });
    return (
        <table>
            <thead><tr>
                <SortHeader table={table} column="n">Number</SortHeader>
                {withWho && <SortHeader table={table} column="who" label="Person"><b>Who</b></SortHeader>}
                <SortHeader table={table} column="actions">Actions</SortHeader>
            </tr></thead>
            <tbody>{table.rows.map((r) => <tr key={r.n}><td>{r.n}</td></tr>)}</tbody>
        </table>
    );
}

const order = () => Array.from(document.querySelectorAll('tbody td')).map((td) => td.textContent);
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));
const header = (text) => screen.getByText(text).closest('th');
const reload = (view, ui) => { view.unmount(); __resetPageStateForTests(); return render(ui); };

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
});

test('each sortable column has an ascending and a descending button; a column without data has none', () => {
    render(<Table />);
    expect(order()).toEqual(['20', '1', '3']);
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(
        ['Sort by Number, ascending', 'Sort by Number, descending', 'Sort by Person, ascending', 'Sort by Person, descending']);
    expect(header('Actions').querySelector('button')).toBeNull();
});

test('ascending, descending, and the active button again goes back to the usual order', () => {
    render(<Table />);
    click('Sort by Number, ascending');
    expect(order()).toEqual(['1', '3', '20']);
    expect(header('Number')).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getByRole('button', { name: 'Sort by Number, ascending' })).toHaveAttribute('aria-pressed', 'true');
    click('Sort by Number, descending');
    expect(order()).toEqual(['20', '3', '1']);
    expect(header('Number')).toHaveAttribute('aria-sort', 'descending');
    click('Sort by Number, descending');
    expect(order()).toEqual(['20', '1', '3']);
    expect(header('Number')).toHaveAttribute('aria-sort', 'none');
    expect(getPageState('test.page.table.sort')).toBeUndefined();
});

test('the column and direction survive leaving the page and a browser reload', () => {
    let view = render(<Table />);
    click('Sort by Person, descending');
    expect(order()).toEqual(['20', '3', '1']);   // b, a, then the empty one
    view.unmount();
    view = render(<Table />);
    expect(order()).toEqual(['20', '3', '1']);
    view = reload(view, <Table />);
    expect(order()).toEqual(['20', '3', '1']);
    expect(header('Who')).toHaveAttribute('aria-sort', 'descending');
    expect(getPageState('test.page.table.sort')).toEqual({ column: 'who', direction: 'desc' });
});

test('two tables keep their own sort; another user starts unsorted', () => {
    let view = render(<Table rememberAs="test.one" />);
    click('Sort by Number, ascending');
    view.unmount();
    view = render(<Table rememberAs="test.two" />);
    expect(order()).toEqual(['20', '1', '3']);
    view.unmount();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 8 }, roles: [] }));
    __resetPageStateForTests();
    render(<Table rememberAs="test.one" />);
    expect(order()).toEqual(['20', '1', '3']);
});

test('a remembered column that is hidden falls back quietly and comes back with the column', () => {
    let view = render(<Table />);
    click('Sort by Person, ascending');
    view = reload(view, <Table withWho={false} />);
    expect(order()).toEqual(['20', '1', '3']);
    view = reload(view, <Table />);
    expect(order()).toEqual(['3', '20', '1']);
});

test('a damaged saved value is ignored without an error', () => {
    for (const junk of ['junk', 42, { column: 'n', direction: 'sideways' }, { column: 'constructor', direction: 'asc' }, []]) {
        __resetPageStateForTests();
        setPageState('test.page.table.sort', junk);
        const view = render(<Table />);
        expect(order()).toEqual(['20', '1', '3']);
        click('Sort by Number, ascending');
        expect(order()).toEqual(['1', '3', '20']);
        view.unmount();
    }
});

test('a default sort applies, and clicking the chosen button again returns to it', () => {
    render(<Table rememberAs="test.defaulted" defaultSort={{ column: 'n', direction: 'desc' }} />);
    expect(order()).toEqual(['20', '3', '1']);
    click('Sort by Number, ascending');
    expect(order()).toEqual(['1', '3', '20']);
    click('Sort by Number, ascending');
    expect(order()).toEqual(['20', '3', '1']);
});

test('without rememberAs the sort works but is not saved', () => {
    const view = render(<Table rememberAs={null} />);
    click('Sort by Number, ascending');
    expect(order()).toEqual(['1', '3', '20']);
    expect(Object.keys(localStorage)).toEqual([USER_DATA_KEY]);
    view.unmount();
    render(<Table rememberAs={null} />);
    expect(order()).toEqual(['20', '1', '3']);
});

// A new table in core must use the shared sort header. Only columns with no data may be a plain <th>.
test('every column header in core is a SortHeader, except Actions and blank columns', () => {
    const root = path.join(__dirname, '..');
    const files = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (full !== __dirname) walk(full); }
        else if (/\.jsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push(full);
    });
    walk(root);
    const offenders = [];
    let tables = 0;
    for (const file of files) {
        const source = fs.readFileSync(file, 'utf8');
        tables += (source.match(/<table\b/g) || []).length;
        const plain = source.match(/<th\b[\s\S]*?<\/th>/g) || [];
        for (const cell of plain) {
            const label = cell.slice(cell.lastIndexOf('>', cell.length - 6) + 1, -5).trim();
            if (label !== '' && label !== 'Actions') offenders.push(`${path.relative(root, file)}: ${label}`);
        }
        if (/<table\b/.test(source) && !/SortHeader/.test(source)) offenders.push(`${path.relative(root, file)}: a table without SortHeader`);
    }
    expect(tables).toBeGreaterThanOrEqual(12);
    expect(offenders).toEqual([]);
});
