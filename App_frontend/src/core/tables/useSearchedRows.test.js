/* eslint-disable testing-library/no-node-access */
// The search box above a list: filters as you type, every word must match, dates are found as shown, and the text is
// still there after leaving the page or reloading.
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import SearchBox from '../components/SearchBox';
import { useSearchedRows, filterRows } from './useSearchedRows';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(() => Promise.resolve({ data: { state: {} } })), put: jest.fn(() => Promise.resolve({})), delete: jest.fn(() => Promise.resolve({})) } }));

const ROWS = [
    { id: 1, name: 'Émile Zola', saved: '2026-12-18T09:30:00', note: 'alpha' },
    { id: 2, name: 'Ada Lovelace', saved: '2026-01-05', note: 'beta' },
    { id: 3, name: 'Grace Hopper', saved: null, note: 'alpha beta' }
];

function List({ options }) {
    const search = useSearchedRows(ROWS, { rememberAs: 'test.page.list', ...options });
    return (
        <div>
            <SearchBox search={search} placeholder="Search people" />
            <ul>{search.rows.map((r) => <li key={r.id}>{r.name}</li>)}</ul>
        </div>
    );
}
const names = () => Array.from(document.querySelectorAll('li')).map((li) => li.textContent);
const type = (text) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search people' }), { target: { value: text } });

beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 } }));
    __resetPageStateForTests();
});

test('all rows with nothing typed; filters as you type; says how many are left', () => {
    render(<List />);
    expect(names()).toHaveLength(3);
    type('ada');
    expect(names()).toEqual(['Ada Lovelace']);
    expect(screen.getByRole('status')).toHaveTextContent('1 of 3');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(names()).toHaveLength(3);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
});

test('every word must be found, in any order; capitals and accents do not matter', () => {
    render(<List />);
    type('BETA alpha');
    expect(names()).toEqual(['Grace Hopper']);
    type('emile');
    expect(names()).toEqual(['Émile Zola']);
    type('zzz');
    expect(names()).toEqual([]);
});

test('a date is found as it is shown, day month year', () => {
    render(<List />);
    type('18/12/2026');
    expect(names()).toEqual(['Émile Zola']);
    type('05/01/2026');
    expect(names()).toEqual(['Ada Lovelace']);
});

test('fields and text choose what is searched', () => {
    const view = render(<List options={{ fields: ['note'] }} />);
    type('lovelace');
    expect(names()).toEqual([]);
    type('beta');
    expect(names()).toEqual(['Ada Lovelace', 'Grace Hopper']);
    view.unmount();
    render(<List options={{ text: (r) => r.name.toUpperCase() }} />);
    expect(screen.getByRole('searchbox')).toHaveValue('beta');
    type('hopper');
    expect(names()).toEqual(['Grace Hopper']);
});

test('the text is still there after reloading the page', () => {
    const view = render(<List />);
    type('grace');
    view.unmount();
    __resetPageStateForTests();
    render(<List />);
    expect(screen.getByRole('searchbox')).toHaveValue('grace');
    expect(names()).toEqual(['Grace Hopper']);
});

test('SearchBox on its own, and filterRows for a list kept elsewhere', () => {
    const seen = [];
    render(<SearchBox value="ab" onChange={(t) => seen.push(t)} count={1} total={4} />);
    expect(screen.getByRole('status')).toHaveTextContent('1 of 4');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'abc' } });
    expect(seen).toEqual(['abc']);
    expect(filterRows(ROWS, 'lovelace beta')).toHaveLength(1);
    expect(filterRows(ROWS, '  ')).toBe(ROWS);
});
