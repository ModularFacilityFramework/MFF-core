// User help in the browser: the Markdown drawn without raw HTML, the Help tab (last in the row), the "?" icon, the
// hover tip, the side panel, and that what was open is still open after leaving and reloading.
/* eslint-disable testing-library/no-container, testing-library/no-node-access */
import React from 'react';
import { render, screen, act, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Routes, Route, Outlet } from 'react-router-dom';
import api from '../api/client';
import Markdown, { linkTarget } from './Markdown';
import { HelpIcon, HelpTip } from './HelpIcon';
import HelpPanel from './HelpPanel';
import HelpMarkdown from './HelpMarkdown';
import Dashboard from '../Dashboard';
import { registerDashboardTab } from '../moduleSlots';
import { clearHelpCache } from './helpStore';
import { __resetPageStateForTests, getPageState } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('../context/AuthContext', () => {
    const auth = { isAuthenticated: true, accessToken: 't', userData: { user: { id: 7 } } };
    return { useAuth: () => auth };
});
jest.mock('../setup/PreferencesTab.js', () => () => <div>PREFS</div>);
jest.mock('../setup/UsersGroupsStats', () => () => <div>STATS</div>);

const LAB = {
    module: 'lab',
    pages: [
        { page: 'overview', title: 'The lab', updated: '04/12/2026', anchors: [] },
        { page: 'labtab', title: 'Benches', updated: null, anchors: [{ id: 'booking', title: 'Booking', level: 2 }] }
    ],
    tips: { common: { project: { text: 'The project this belongs to.' } }, labtab: { bench: { text: 'The number on the door.' } } }
};
const PAGES = {
    overview: { module: 'lab', page: 'overview', title: 'The lab', updated: '04/12/2026', markdown: 'Welcome to the lab. See [benches](lab/labtab#booking).' },
    labtab: { module: 'lab', page: 'labtab', title: 'Benches', updated: null, markdown: '## Booking {#booking}\nPick a **bench**.\n\n| Bench | Booked |\n|---|---|\n| 10 | 02/01/2026 |\n| 9 | 01/02/2025 |' }
};
function answer(url) {
    if (url === '/user-help') return Promise.resolve({ data: { modules: ['help', 'lab'] } });
    if (url === '/user-help/lab') return Promise.resolve({ data: LAB });
    const page = /^\/user-help\/lab\/page\/(.+)$/.exec(url);
    if (page && PAGES[page[1]]) return Promise.resolve({ data: PAGES[page[1]] });
    if (url.startsWith('/user-help/lab/search?q=')) return Promise.resolve({ data: { results: [{ page: 'labtab', title: 'Benches', anchor: 'booking', heading: 'Booking', snippet: 'Pick a bench.' }] } });
    return Promise.resolve({ data: {} });
}

registerDashboardTab('lab', { key: 'labtab', label: 'Lab', component: () => <input aria-label="lab draft" /> });
registerDashboardTab('quiet', { key: 'quiettab', label: 'Quiet', component: () => <div>QUIET</div> });

const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

beforeEach(() => {
    localStorage.clear();
    __resetPageStateForTests();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    api.get.mockImplementation(answer);
    api.put.mockResolvedValue({});
    api.delete.mockResolvedValue({});
    clearHelpCache();
});

describe('markdown', () => {
    test('draws what help may use and never raw HTML', () => {
        const go = jest.fn();
        const { container } = render(<Markdown here={{ module: 'lab', page: 'overview' }} go={go} text={[
            '## A heading {#a-heading}', '<img src=x onerror=alert(1)> **bold** *it* `run_log` snake_case_word', '',
            '- one', '  - inner', '- two', '', '1. first', '2. second', '', '```', '<b>code</b>', '```', '',
            '[web](https://example.org) [other](desk/tickets#new) [here](#a-heading) [bad](javascript:alert(1))', '',
            '<!-- staff -->', 'Only the team.', '<!-- /staff -->'
        ].join('\n')} />);
        expect(container.querySelector('img')).toBeNull();
        expect(container).toHaveTextContent('<img src=x onerror=alert(1)>');
        expect(container.querySelector('[data-anchor="a-heading"]')).toHaveTextContent('A heading');
        expect(container.querySelector('strong')).toHaveTextContent('bold');
        expect(container.querySelector('em')).toHaveTextContent('it');
        expect(container).toHaveTextContent('snake_case_word');
        expect(container.querySelectorAll('ul ul li')).toHaveLength(1);
        expect(container.querySelectorAll('ol li')).toHaveLength(2);
        expect(container.querySelector('pre')).toHaveTextContent('<b>code</b>');
        expect(screen.getByRole('link', { name: 'web' })).toHaveAttribute('rel', 'noopener noreferrer');
        expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'bad' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'other' }));
        expect(go).toHaveBeenCalledWith({ module: 'desk', page: 'tickets', anchor: 'new' });
        fireEvent.click(screen.getByRole('button', { name: 'here' }));
        expect(go).toHaveBeenLastCalledWith({ module: 'lab', page: 'overview', anchor: 'a-heading' });
        expect(within(screen.getByLabelText('Staff only')).getByText('Only the team.')).toBeInTheDocument();
    });

    test('links: only web addresses and help pages', () => {
        expect(linkTarget('data:text/html,x')).toBeNull();
        expect(linkTarget('/etc/passwd')).toBeNull();
        expect(linkTarget('lab/faq.md')).toEqual({ help: { module: 'lab', page: 'faq', anchor: '' } });
    });

    test('a table sorts like every other, dates by date', () => {
        const { container } = render(<Markdown here={{ module: 'lab', page: 'labtab' }} go={() => {}} text={PAGES.labtab.markdown} />);
        const first = () => container.querySelector('tbody tr td').textContent;
        fireEvent.click(screen.getByRole('button', { name: 'Sort by Booked, ascending' }));
        expect(first()).toBe('9');
        fireEvent.click(screen.getByRole('button', { name: 'Sort by Bench, descending' }));
        expect(first()).toBe('10');
    });
});

const outlet = { userData: { user: { id: 7 }, roles: [] }, activeModules: [{ id: 'lab', label: 'Lab' }, { id: 'quiet', label: 'Quiet' }], modulesLoaded: true, accessiblePages: {} };
const dashboard = () => (
    <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
            <Route element={<Outlet context={outlet} />}>
                <Route path="/dashboard" element={<Dashboard />} />
            </Route>
        </Routes>
    </MemoryRouter>
);
const tabs = () => within(screen.getByRole('tablist', { name: 'Dashboard' })).getAllByRole('tab').map((t) => t.textContent);

describe('Help tab', () => {
    test('is the last tab for a module with help, keeps the page mounted, and survives a reload', async () => {
        let view = render(dashboard());
        await settle();
        fireEvent.click(screen.getByRole('tab', { name: 'Quiet' }));
        await settle();
        expect(tabs()).not.toContain('?Help');
        fireEvent.click(screen.getByRole('tab', { name: 'Lab' }));
        await settle();
        expect(tabs()[tabs().length - 1]).toBe('?Help');
        fireEvent.change(screen.getByLabelText('lab draft'), { target: { value: 'half typed' } });
        fireEvent.click(screen.getByRole('tab', { name: 'Help' }));
        await settle();
        // the tab's own page opens first
        expect(screen.getByRole('heading', { level: 2, name: 'Benches' })).toBeInTheDocument();
        expect(screen.getByLabelText('lab draft').value).toBe('half typed');
        expect(screen.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
        fireEvent.click(screen.getByRole('button', { name: 'The lab' }));
        await settle();
        expect(screen.getByText(/Welcome to the lab/)).toBeInTheDocument();
        expect(screen.getByText(/updated 04\/12\/2026/)).toBeInTheDocument();

        view.unmount();
        clearHelpCache();
        view = render(dashboard());
        await settle();
        expect(screen.getByText(/Welcome to the lab/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: 'Lab' }));
        await settle();
        expect(screen.queryByTestId('help-viewer')).toBeNull();
    });

    test('search lists matches and opens one', async () => {
        jest.useFakeTimers();
        render(dashboard());
        await settle();
        fireEvent.click(screen.getByRole('tab', { name: 'Lab' }));
        await settle();
        fireEvent.click(screen.getByRole('tab', { name: 'Help' }));
        await settle();
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'bench' } });
        await act(async () => { jest.advanceTimersByTime(300); });
        await settle();
        const results = screen.getByRole('list', { name: 'Search results' });
        expect(results).toHaveTextContent('Benches › Booking');
        expect(getPageState('core.help.search:lab')).toBe('bench');
        jest.useRealTimers();
    });

    const menuPage = (moduleId, label) => (
        <MemoryRouter initialEntries={['/p']}>
            <Routes>
                <Route element={<Outlet context={{ userData: { user: { id: 7 }, roles: [] }, activeModules: [{ id: moduleId, label }], modulesLoaded: true, accessiblePages: {} }} />}>
                    <Route path="/p" element={<Dashboard page={{ moduleId, key: 'main', label, path: '/p', component: () => <div>PAGE BODY</div> }} />} />
                </Route>
            </Routes>
        </MemoryRouter>
    );

    test('a menu page has the tab row, with Help only when there is help', async () => {
        const view = render(menuPage('quiet2', 'My page'));
        await settle();
        expect(screen.getByRole('tab', { name: 'My page' })).toHaveAttribute('aria-selected', 'true');
        expect(screen.queryByRole('tab', { name: 'Help' })).toBeNull();
        view.unmount();
        render(menuPage('lab', 'My page'));
        await settle();
        fireEvent.click(screen.getByRole('tab', { name: 'Help' }));
        await settle();
        expect(screen.getByTestId('help-viewer')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('tab', { name: 'My page' }));
        expect(screen.queryByTestId('help-viewer')).toBeNull();
    });

    test('the help module gets no Help tab of its own, although it has help', async () => {
        render(menuPage('help', 'Help centre'));
        await settle();
        expect(screen.queryByRole('tab', { name: 'Help' })).toBeNull();
        expect(screen.getByText('PAGE BODY')).toBeInTheDocument();
    });
});

describe('HelpIcon, HelpTip and the panel', () => {
    const Page = () => (
        <div>
            <h3>Benches <HelpIcon module="lab" page="labtab" anchor="booking" /></h3>
            <HelpIcon module="lab" page="nothing" />
            <HelpIcon module="quiet" page="overview" />
            <HelpTip module="lab" tab="labtab" tipKey="bench" anchor="booking">Bench</HelpTip>
            <HelpTip module="lab" tab="labtab" tipKey="project">Project</HelpTip>
            <HelpTip module="lab" tab="labtab" tipKey="constructor">No tip</HelpTip>
            <HelpPanel />
        </div>
    );

    test('the "?" opens the panel at the section, which stays open after a reload until closed', async () => {
        let view = render(<Page />);
        await settle();
        const icons = screen.getAllByRole('button', { name: /^Help:/ });
        expect(icons).toHaveLength(1);
        fireEvent.click(icons[0]);
        await settle();
        const panel = screen.getByTestId('help-panel');
        expect(within(panel).getByRole('heading', { level: 2, name: 'Benches' })).toBeInTheDocument();
        expect(getPageState('core.help.panel')).toMatchObject({ open: true, module: 'lab', page: 'labtab', anchor: 'booking' });
        view.unmount();
        view = render(<Page />);
        await settle();
        expect(screen.getByTestId('help-panel')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Close help' }));
        expect(screen.queryByTestId('help-panel')).toBeNull();
        expect(getPageState('core.help.panel').open).toBe(false);
    });

    test('a hover shows the tip, and "More" opens the panel', async () => {
        render(<Page />);
        await settle();
        fireEvent.mouseEnter(screen.getByText('Project'));
        expect(screen.getByRole('tooltip')).toHaveTextContent('The project this belongs to.');
        fireEvent.keyDown(screen.getByText('Project'), { key: 'Escape' });
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.focus(screen.getByText('Bench'));
        fireEvent.click(within(screen.getByRole('tooltip')).getByRole('button', { name: 'More' }));
        await settle();
        expect(screen.getByTestId('help-panel')).toBeInTheDocument();
        expect(screen.getByText('No tip')).not.toHaveAttribute('tabindex');
    });
});

describe('the request button of the help icon', () => {
    test('a page\'s own "?" has "Request a feature or change" just before it; a "?" for one section has not; a click opens the one box', async () => {
        const { onOpenRequest } = require('../components/requestStore');
        const opened = jest.fn();
        const off = onOpenRequest(opened);
        render(<div><h2>Lab<HelpIcon module="lab" page="labtab" /></h2><h3>Booking<HelpIcon module="lab" page="labtab" anchor="booking" /></h3></div>);
        await settle();
        const buttons = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
        expect(buttons).toEqual(['Request a feature or change', 'Help: Benches', 'Help: Booking']);
        fireEvent.click(screen.getByRole('button', { name: 'Request a feature or change' }));
        expect(opened).toHaveBeenCalledTimes(1);
        off();
    });
});

describe('feedback and preview', () => {
    const Panel = () => <div><HelpIcon module="lab" page="labtab" /><HelpPanel /></div>;
    const open = async () => {
        const view = render(<Panel />);
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /^Help:/ }));
        await settle();
        return view;
    };

    test('nothing is asked of the reader when the help module takes no feedback', async () => {
        await open();
        expect(screen.queryByText('Was this useful?')).toBeNull();
    });

    test('yes / no and a problem report are sent; the report being typed survives a reload', async () => {
        api.get.mockImplementation((url) => (url === '/user-help' ? Promise.resolve({ data: { modules: ['lab'], feedback: true } }) : answer(url)));
        api.post.mockResolvedValue({ data: { success: true } });
        let view = await open();
        fireEvent.click(screen.getByRole('button', { name: 'No' }));
        await settle();
        expect(api.post).toHaveBeenLastCalledWith('/user-help/lab/page/labtab/feedback', { useful: false });
        expect(screen.getByText('Thank you.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Report a problem' }));
        fireEvent.change(screen.getByLabelText('What is wrong or missing'), { target: { value: 'The picture is old' } });
        view.unmount();
        clearHelpCache();
        view = render(<Panel />);
        await settle();
        expect(screen.getByLabelText('What is wrong or missing')).toHaveValue('The picture is old');
        api.post.mockRejectedValueOnce({ response: { data: { error: 'Try again later' } } });
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await settle();
        expect(screen.getByRole('alert')).toHaveTextContent('Try again later');
        expect(screen.getByLabelText('What is wrong or missing')).toHaveValue('The picture is old');
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
        await settle();
        expect(api.post).toHaveBeenLastCalledWith('/user-help/lab/page/labtab/feedback', { problem: 'The picture is old' });
        expect(screen.queryByLabelText('What is wrong or missing')).toBeNull();
    });

    test('HelpMarkdown draws like the viewer, with staff blocks marked and other comments left out', () => {
        const { container } = render(<HelpMarkdown text={'**Bold** <b>raw</b>\n<!-- note -->\n<!-- staff -->\nFor staff\n<!-- /staff -->'} />);
        expect(container.querySelector('strong').textContent).toBe('Bold');
        expect(container.querySelector('b')).toBeNull();
        expect(container.textContent).not.toMatch(/note/);
        expect(screen.getByLabelText('Staff only')).toHaveTextContent('For staff');
    });
});
