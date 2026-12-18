/* eslint-disable testing-library/no-unnecessary-act */
// Daily reports: the list, a report as it was sent, search, who receives it, "Make today's report now", and what is kept.
import React from 'react';
import { render, screen, fireEvent, waitFor, within  } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import DailyReports from './DailyReports';
import { names, clickChip } from './components/boxTesting';
import api from './api/client';
import { __resetPageStateForTests } from './pageState';

jest.mock('./api/client', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('./userHelp/HelpIcon', () => ({ HelpIcon: () => null }));

const report = {
    id: 2, test: false, date: '04/03/2030', when: 'Monday 04/03/2030, 00:00 to 24:00', problems: 1, watch: 0, fileName: 'MFF-daily-report-2030-03-04.pdf',
    needs: [{ module: 'Jobs', light: 'problem', text: '3 jobs failed.', link: { label: 'Open', path: '/dashboard?tab=jobs' } }],
    areas: [{ key: 'computing', label: 'Computing', modules: [{ label: 'Jobs', light: 'problem', sentence: '3 jobs failed overnight.', figures: [{ label: 'Failed', value: '3' }], needs: [],
        graph: { title: 'Jobs per day', svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>', key: [{ name: 'failed', color: '#f47230' }] }, links: [{ label: 'Jobs', path: '/dashboard?tab=jobs' }] }] }],
    quiet: ['Idle'], sends: [{ name: 'Ann Person', sent: false, note: 'The e-mail was not sent: no mail server.', at: '05/03/2030 00:01' }]
};
const list = [
    { id: 2, day: '2030-03-04', date: '04/03/2030', test: false, problems: 1, watch: 0, email: 'failed', madeAt: '05/03/2030 00:01' },
    { id: 1, day: '2030-03-03', date: '03/03/2030', test: true, problems: 2, watch: 1, email: 'sent', madeAt: '03/03/2030 09:00' }
];
let page;

beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    __resetPageStateForTests();
    page = { reports: list, recipients: [{ id: 3, name: 'Ann Person', username: 'ann', email: 'ann@example.org', active: true }], mayManage: true, making: false };
    api.get.mockImplementation((url) => {
        if (url === '/daily-reports') return Promise.resolve({ data: page });
        if (url === '/users') return Promise.resolve({ data: [{ id: 3, username: 'ann', first_name: 'Ann', last_name: 'Person', email: 'ann@example.org', status: 'active' }, { id: 4, username: 'bob', first_name: 'Bob', last_name: 'Person', email: 'bob@example.org', status: 'active' }] });
        if (url === '/daily-reports/2') return Promise.resolve({ data: { report } });
        if (url === '/daily-reports/2/pdf') return Promise.reject({ response: { data: { text: () => Promise.resolve('{"message":"The PDF could not be made: no Chrome."}') } } });
        return Promise.reject({ response: { status: 404, data: { message: 'That report does not exist.' } } });
    });
    api.put.mockResolvedValue({ data: { success: true } });
    api.delete.mockResolvedValue({ data: { success: true } });
});

const show = (at = '/dashboard') => render(<MemoryRouter initialEntries={[at]}><DailyReports /></MemoryRouter>);
const dates = () => screen.getAllByRole('button', { name: /^\d\d\/\d\d\/\d{4}$/ }).map((b) => b.textContent);

test('lists the reports with whether the e-mail went out, and sorts them', async () => {
    show();
    expect(await screen.findByRole('row', { name: /04\/03\/2030.*Not sent/ })).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /03\/03\/2030 test, made 03\/03\/2030 09:00.*Sent/ })).toBeInTheDocument();
    expect(dates()).toEqual(['04/03/2030', '03/03/2030']);
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Date, ascending' }));
    expect(dates()).toEqual(['03/03/2030', '04/03/2030']);
});

test('opens a report as it was sent, with its links, graph and e-mail result, and keeps it open', async () => {
    const view = show();
    fireEvent.click(await screen.findByRole('button', { name: '04/03/2030' }));
    const region = await screen.findByRole('region', { name: 'Report of 04/03/2030' });
    expect(within(region).getByRole('link', { name: 'Open' })).toHaveAttribute('href', '/dashboard?tab=jobs');
    expect(within(region).getByRole('img', { name: 'Jobs per day' }).getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(region).toHaveTextContent('Nothing to report: Idle.');
    expect(region).toHaveTextContent('The e-mail was not sent: no mail server.');
    fireEvent.click(within(region).getByRole('button', { name: 'Download PDF' }));
    expect(await within(region).findByRole('alert')).toHaveTextContent('The PDF could not be made: no Chrome.');
    view.unmount();
    show();
    expect(await screen.findByRole('region', { name: 'Report of 04/03/2030' })).toBeInTheDocument();
});

test('the e-mail\'s link opens its report; a report that is gone just shows the list', async () => {
    const view = show('/dashboard?report=2');
    expect(await screen.findByRole('region', { name: 'Report of 04/03/2030' })).toBeInTheDocument();
    view.unmount();
    show('/dashboard?report=99');
    await screen.findByRole('button', { name: '04/03/2030' });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/daily-reports/99'));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Report of/ })).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('search is sent to the server and remembered', async () => {
    const view = show();
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'stock' } });
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/daily-reports', { params: { search: 'stock' } }));
    view.unmount();
    show();
    expect(await screen.findByRole('searchbox')).toHaveValue('stock');
});

test('the search box is core\'s, above the list, and says when nothing matches', async () => {
    const view = show();
    const box = await screen.findByRole('searchbox', { name: 'Search reports: date, module or words' });
    page = { ...page, reports: [] };
    fireEvent.change(box, { target: { value: 'nothing like it' } });
    expect(await screen.findByText('No report matches.')).toBeInTheDocument();
    view.unmount();
});

test('recipients are added and removed at once; others only see who they are', async () => {
    const view = show();
    const region = await screen.findByRole('region', { name: 'Who receives it' });
    await waitFor(() => expect(names('Does not receive it', within(region))).toContain('Bob Person (bob)'));
    expect(names('Does not receive it', within(region))).not.toContain('Ann Person (ann)');
    clickChip('Does not receive it', 'Bob Person (bob)', within(region));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith('/daily-reports/recipients/4', {}));
    // the boxes take nothing while a change is on its way: click until the earlier one is through
    await waitFor(() => { if (!api.delete.mock.calls.length) clickChip('Receives it', 'Ann Person (ann)', within(region)); expect(api.delete).toHaveBeenCalledWith('/daily-reports/recipients/3'); });
    view.unmount();
    page = { ...page, mayManage: false };
    show();
    const again = await screen.findByRole('region', { name: 'Who receives it' });
    expect(again).toHaveTextContent('Ann Person (ann)');
    expect(within(again).queryByRole('button')).not.toBeInTheDocument();
    expect(within(again).queryByRole('group', { name: 'Does not receive it' })).not.toBeInTheDocument();
});

test('"Make today\'s report now" sends it to the person who clicks and opens it; a slow one is looked for', async () => {
    api.post.mockResolvedValueOnce({ data: { report: { id: 2, sent: true, note: null } } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: "Make today's report now" }));
    expect(await screen.findByRole('status')).toHaveTextContent('The report was e-mailed to you.');
    expect(api.post).toHaveBeenCalledWith('/daily-reports/now', {});
    expect(await screen.findByRole('region', { name: 'Report of 04/03/2030' })).toBeInTheDocument();

    api.post.mockResolvedValueOnce({ data: { report: null } });
    page = { ...page, making: true };
    fireEvent.click(await screen.findByRole('button', { name: "Make today's report now" }));
    expect(await screen.findByRole('status')).toHaveTextContent('The report is being made.');
    expect(await screen.findByRole('button', { name: 'Making the report…' })).toBeDisabled();
});
