// Help pages that come as html parts (from the wiki): only plain text elements are drawn, links and tables work as in
// any other help page, and a "?" shows its section.
/* eslint-disable testing-library/no-node-access, testing-library/no-container */
import React from 'react';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import HelpContent from './HelpContent';
import { sectionParts } from './HelpSection';
import { getModules } from '../config/modules';
import { registerMenuPage } from '../moduleSlots';
import { __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(async () => ({ data: {} })), put: jest.fn(async () => ({})), post: jest.fn(), delete: jest.fn(async () => ({})) },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));
jest.mock('../config/modules', () => ({ getModules: jest.fn(), onModulesChanged: () => () => {}, onModulesReset: () => () => {} }));

const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
beforeEach(() => { localStorage.clear(); __resetPageStateForTests(); getModules.mockResolvedValue([]); });

const draw = async (html, props = {}) => {
    const view = render(<MemoryRouter><HelpContent module="lab" page="benches" data={{ parts: [{ anchor: 'a', level: 2, html }] }} {...props} /></MemoryRouter>);
    await settle();
    return view;
};

test('scripts, forms, styles, handlers and addresses that run something are never drawn', async () => {
    window.__ran = false;
    const { container } = await draw(
        '<h2><span class="mw-headline">Booking</span><span class="mw-editsection">[edit]</span></h2>'
        + '<script>window.__ran = true</script><style>body{display:none}</style><iframe src="https://x.example"></iframe>'
        + '<form action="/x"><input name="p"><button>Send</button></form><svg onload="window.__ran=true"><a href="#x">in svg</a></svg>'
        + '<p onclick="window.__ran=true" style="position:fixed" id="root" class="x">Pick a <b>bench</b>.</p>'
        + '<a href="javascript:window.__ran=true">run</a> <a href="//x.example/a">odd</a> <a href="data:text/html,x">data</a>'
        + '<img src="x" onerror="window.__ran=true" alt="broken"><img src="//x.example/p.png" alt="other site"><img src="data:image/svg+xml;base64,AAAA" alt="svg">'
        + '<img src="data:image/png;base64,iVBOR" alt="ok"><marquee>moving text</marquee>'
    );
    expect(container.querySelector('script, style, iframe, form, input, button, svg, marquee, [onclick], [onerror], [style="position:fixed"], #root, .x')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(Array.from(container.querySelectorAll('img')).map((i) => i.alt)).toEqual(['ok']);
    expect(container).toHaveTextContent('Pick a bench.');
    expect(container).toHaveTextContent('run odd data');
    expect(container).toHaveTextContent('moving text');
    expect(container).not.toHaveTextContent('[edit]');
    expect(screen.getByRole('heading', { level: 3, name: 'Booking' })).toBeInTheDocument();
    expect(window.__ran).toBe(false);
});

test('help links go to onLink, wiki links to onWikiLink, web links open in a new tab', async () => {
    const follow = jest.fn();
    const wiki = jest.fn();
    await draw('<a href="help:core/overview#start">Start</a> <a href="#keys">Keys</a> <a href="wiki:Linux%20CLI#ssh">CLI</a> <a href="https://x.example/">Web</a>', { onLink: follow, onWikiLink: wiki });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keys' }));
    fireEvent.click(screen.getByRole('button', { name: 'CLI' }));
    expect(follow.mock.calls).toEqual([['core', 'overview', 'start'], ['lab', 'benches', 'keys']]);
    expect(wiki.mock.calls).toEqual([['Linux CLI', 'ssh']]);
    expect(screen.getByRole('link', { name: 'Web' })).toHaveAttribute('target', '_blank');
});

test('without onWikiLink a wiki link leads to the documentation page, or is plain text without that page', async () => {
    const html = '<p><a href="wiki:Linux%20CLI#ssh">CLI</a></p>';
    const plain = await draw(html);
    expect(plain.container).toHaveTextContent('CLI');
    expect(screen.queryByRole('link')).toBeNull();
    plain.unmount();
    registerMenuPage('help', { key: 'helppage', label: 'Help & documentation', path: '/help', component: () => null });
    getModules.mockResolvedValue([{ id: 'help', label: 'Help' }]);
    await draw(html);
    expect(screen.getByRole('link', { name: 'CLI' })).toHaveAttribute('href', '/help?wiki=Linux%20CLI#ssh');
});

test('a table with headings sorts; one with joined cells is drawn as written', async () => {
    const { container } = await draw('<table>\n<tbody>\n<tr><th>Bench</th></tr>\n<tr><td>20</td></tr>\n<tr><td>3</td></tr>\n</tbody></table>'
        + '<table><tr><th colspan="2">Both</th></tr><tr><td>a</td><td>b</td></tr></table>');
    const [sortable, joined] = container.querySelectorAll('table');
    const values = () => Array.from(sortable.querySelectorAll('tbody td')).map((c) => c.textContent);
    expect(values()).toEqual(['20', '3']);
    fireEvent.click(within(sortable).getByRole('button', { name: /ascending/i }));
    expect(values()).toEqual(['3', '20']);
    expect(within(joined).queryByRole('button')).toBeNull();
    expect(joined.querySelector('th')).toHaveAttribute('colspan', '2');
});

test('staff parts are boxed; a section is its part and what belongs to it', async () => {
    const parts = [
        { anchor: '', level: 0, html: '<p>Intro</p>' }, { anchor: 'booking', level: 2, html: '<p>Book</p>' }, { anchor: '', level: 0, html: '<p>Code</p>', staff: true },
        { anchor: 'twice', level: 3, html: '<p>Twice</p>' }, { anchor: 'after', level: 2, html: '<p>After</p>' }
    ];
    expect(sectionParts(parts, 'booking').map((p) => p.html)).toEqual(['<p>Book</p>', '<p>Code</p>', '<p>Twice</p>']);
    expect(sectionParts(parts, 'twice')).toHaveLength(1);
    expect(sectionParts(parts, 'gone')).toBeNull();
    expect(sectionParts(parts, '')).toBeNull();
    render(<MemoryRouter><HelpContent module="lab" page="benches" data={{ parts }} /></MemoryRouter>);
    await settle();
    expect(within(screen.getByRole('complementary', { name: 'Staff only' })).getByText('Code')).toBeInTheDocument();
});
