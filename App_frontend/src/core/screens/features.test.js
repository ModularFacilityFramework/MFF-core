/* eslint-disable testing-library/no-node-access, testing-library/no-container, no-template-curly-in-string */
// The binding features of ui-screens.md §4.1 and §4.2, drawn.
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ScreenHost from './ScreenHost';
import { registerWidget, clearRegistry } from './registry';
import { registerBuiltins } from './builtins';
import { fakeClient } from './fixtures';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }, getBaseURL: () => '/api', getEffectiveToken: () => 't' }));

const flush = async () => { await act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); }); };
const col = (...nodes) => ({ name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: nodes.map((node) => ({ node })) } });
const n = (name, cls, props) => ({ name, class: cls, props });

function mount(root, bindings, answers = {}) {
  const client = fakeClient(answers, { main: { description: { format: 1, screen: 'main', top: 'panel', program: { name: 'crystaleye', version: '1.0.54' }, root }, bindings: { format: 1, ...bindings } } });
  const view = render(<ScreenHost module="m" app="crystaleye" screen="main" client={client} />);
  return { client, ...view };
}

beforeEach(() => { localStorage.clear(); clearRegistry(); registerBuiltins(registerWidget); });

describe('page', () => {
  const pages = ['listPage', 'dropPage'].map((name, i) => ({ title: ['List', 'Drop'][i], node: { name, class: 'QWidget', layout: { kind: 'vbox', items: [{ node: n(`${name}Label`, 'QLabel', { text: `on ${name}` }) }] } } }));

  test('a stacked widget shows the page its expression names, by objectName or by index', async () => {
    mount(col({ name: 'viewStack', class: 'QStackedWidget', pages }, n('go', 'QPushButton', { text: 'Go' }), n('by', 'QPushButton', { text: 'By index' })),
      { vars: { view: { default: null } }, widgets: { viewStack: { page: '$view' }, go: { on: { clicked: [{ set: 'view', value: 'dropPage' }] } }, by: { on: { clicked: [{ set: 'view', value: 0 }] } } } });
    await screen.findByText('on listPage');
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    expect(await screen.findByText('on dropPage')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'By index' }));
    expect(await screen.findByText('on listPage')).toBeInTheDocument();
  });

  test('a tab widget with "page" and "var" follows the user\'s clicks', async () => {
    mount(col({ name: 'tabs', class: 'QTabWidget', pages }, n('shown', 'QLabel')), { vars: { tab: { default: 'listPage', persist: true } }, widgets: { tabs: { page: '$tab', var: 'tab' }, shown: { shows: 'tab is ${$tab}' } } });
    fireEvent.click(await screen.findByRole('tab', { name: 'Drop' }));
    expect(await screen.findByText('on dropPage')).toBeInTheDocument();
    expect(screen.getByText('tab is dropPage')).toBeInTheDocument();
  });
});

describe('none, program and html', () => {
  test('"none" is the empty first entry; a saved choice survives until the list has arrived', async () => {
    const bindings = { vars: { project: { default: null, persist: true } }, reads: { p: { quick: 'p.list', args: {} } },
      widgets: { projectCombo: { items: 'reads.p.items', none: 'All plates', var: 'project' } } };
    const answers = { 'p.list': { ok: true, result: { items: [{ id: 'a', label: 'Alpha' }] } } };
    const first = mount(col(n('projectCombo', 'QComboBox')), bindings, answers);
    await screen.findByRole('option', { name: 'Alpha' });
    expect(screen.getByRole('combobox')).toHaveDisplayValue('All plates');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '1' } });
    expect(screen.getByRole('combobox')).toHaveDisplayValue('Alpha');
    first.unmount();
    mount(col(n('projectCombo', 'QComboBox')), bindings, answers);
    await screen.findByRole('option', { name: 'Alpha' });
    await flush();
    expect(screen.getByRole('combobox')).toHaveDisplayValue('Alpha');
  });

  test('program.version resolves', async () => {
    mount(col(n('v', 'QLabel'), n('t', 'QLabel')), { widgets: { v: { shows: 'program.version' }, t: { shows: 'CrystalEye ${program.version}' } } });
    expect(await screen.findByText('1.0.54')).toBeInTheDocument();
    expect(screen.getByText('CrystalEye 1.0.54')).toBeInTheDocument();
  });

  test('format html is drawn from harmless tags only', async () => {
    const html = '<p><b>Hit</b> 0.9</p><script>window.bad = 1</script><img src="x" onerror="window.bad = 2"><a href="javascript:window.bad=3">link</a>';
    const { container } = mount(col(n('res', 'QTextBrowser')), { reads: { r: { quick: 'r', args: {} } }, widgets: { res: { shows: 'reads.r.html', format: 'html' } } }, { r: { ok: true, result: { html } } });
    expect(await screen.findByText('Hit')).toContainHTML('<b>Hit</b>');
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('script, img, a, [onerror]')).toBeNull();
    expect(window.bad).toBeUndefined();
  });
});
