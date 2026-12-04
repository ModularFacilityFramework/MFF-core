/* eslint-disable testing-library/no-node-access */
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import ScreenHost from './ScreenHost';
import { setPageState } from '../pageState';
import { registerWidget, clearRegistry } from './registry';
import { registerBuiltins } from './builtins';
import { fakeClient, DEFAULT_ANSWERS, SCREENS, MAIN_BINDINGS } from './fixtures';

jest.mock('../api/client', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), delete: jest.fn() }, getBaseURL: () => '/api', getEffectiveToken: () => 't' }));

function PlateMapView({ props, setValue }) {
  const wells = props.wells || [];
  return <div data-testid="platemap">{wells.map((w) => <button key={w.name} type="button" onClick={() => setValue(w.drop)}>{`map ${w.name}`}</button>)}</div>;
}

const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

function mount(answers = DEFAULT_ANSWERS, screens = SCREENS) {
  const client = fakeClient(answers, screens);
  const view = render(<ScreenHost module="crystaleye" app="crystaleye" screen="main" client={client} />);
  return { client, ...view };
}

beforeEach(() => {
  localStorage.clear();
  clearRegistry();
  registerBuiltins(registerWidget);
  registerWidget('crystaleye', 'PlateMapView', PlateMapView);
});

describe('ScreenHost: a choice set while its list is still the old one', () => {
  test('a combo keeps the value a step gave it until the new list has arrived', async () => {
    const description = { format: 1, screen: 'main', top: 'panel', root: { name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: [
      { node: { name: 'inspCombo', class: 'QComboBox' } },
      { node: { name: 'pickButton', class: 'QPushButton', props: { text: 'Pick' } } }
    ] } } };
    const bindings = { format: 1, vars: { plate: { default: 1 }, insp: { default: null } },
      reads: { list: { quick: 'insp.list', args: { plate: '$plate' } } },
      widgets: { inspCombo: { items: 'reads.list.items', var: 'insp' },
        pickButton: { on: { clicked: [{ set: 'plate', value: 2 }, { quick: 'insp.latest' }, { set: 'insp', from: 'result.id' }] } } } };
    let arrive;
    const answers = {
      'insp.list': (r) => (r.args.plate === 1 ? { ok: true, result: { items: [{ id: 11, label: 'old' }] } }
        : new Promise((resolve) => { arrive = () => resolve({ ok: true, result: { items: [{ id: 22, label: 'newer' }, { id: 21, label: 'wanted' }] } }); })),
      'insp.latest': { ok: true, result: { id: 21 } }
    };
    mount(answers, { main: { description, bindings } });
    await screen.findByRole('option', { name: 'old' });
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }));
    await flush(); await flush(); await flush();
    await act(async () => { arrive(); });
    await flush(); await flush();
    expect(screen.getByRole('combobox')).toHaveDisplayValue('wanted');
  });
});

describe('ScreenHost: what a step can name', () => {
  test('$item is the row of a table; $event is a custom widget\'s data', async () => {
    registerWidget('crystaleye', 'Poker', ({ emit }) => <button type="button" onClick={() => emit('selected', { well: 'B2' })}>poke</button>);
    const description = { format: 1, screen: 'main', top: 'panel', root: { name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: [
      { node: { name: 'rows', class: 'QTableWidget' } }, { node: { name: 'poker', class: 'Poker' } },
      { node: { name: 'item', class: 'QLabel' } }, { node: { name: 'event', class: 'QLabel' } }
    ] } } };
    const bindings = { format: 1, vars: { a: { default: null }, b: { default: null } }, reads: { r: { quick: 'r', args: {} } },
      widgets: { rows: { rows: 'reads.r.rows', columns: ['name'], on: { selected: [{ set: 'a', value: '$item.name' }] } },
        poker: { on: { selected: [{ set: 'b', value: '$event.well' }] } }, item: { shows: 'item ${$a}' }, event: { shows: 'event ${$b}' } } };
    mount({ r: { ok: true, result: { rows: [{ id: 1, name: 'first row' }] } } }, { main: { description, bindings } });
    fireEvent.click(await screen.findByRole('cell', { name: 'first row' }));
    fireEvent.click(screen.getByRole('button', { name: 'poke' }));
    expect(await screen.findByText('item first row')).toBeInTheDocument();
    expect(await screen.findByText('event B2')).toBeInTheDocument();
  });
});

describe('ScreenHost: texts from data', () => {
  test('a ${…} "shows" and "tooltip" are filled per repeated item; an ISO date in them is shown day month year', async () => {
    const main = SCREENS.main;
    const widgets = { ...MAIN_BINDINGS.widgets, scoreButtonTemplate: { ...MAIN_BINDINGS.widgets.scoreButtonTemplate, shows: 'Drop ${$level.level}', tooltip: 'Score ${$level.level} since ${$level.since}' } };
    const answers = { ...DEFAULT_ANSWERS, 'levels.list': { ok: true, result: { levels: [{ level: 3, since: '2026-12-04' }] } } };
    const { container } = mount(answers, { ...SCREENS, main: { ...main, bindings: { ...main.bindings, widgets } } });
    const button = await screen.findByRole('button', { name: 'Drop 3' });
    expect(button).toHaveAttribute('title', 'Score 3 since 04/12/2026');
    expect(container.querySelector('[data-object-name="scoreButtonTemplate"]')).toHaveAttribute('title', 'Score 3 since 04/12/2026');
  });
});

describe('ScreenHost: drawing a screen', () => {
  test('draws the window in the order of the .ui: menu strip, top row (label, combo, button), then the rest, then the status bar', async () => {
    const { container } = mount();
    await screen.findByText('Plate:');
    const names = [...container.querySelectorAll('[data-object-name]')].map((n) => n.getAttribute('data-object-name'));
    expect(names.indexOf('plateLabel')).toBeLessThan(names.indexOf('plateCombo'));
    expect(names.indexOf('plateCombo')).toBeLessThan(names.indexOf('refreshButton'));
    expect(names.indexOf('refreshButton')).toBeLessThan(names.indexOf('wellTable'));
    expect(names.indexOf('wellTable')).toBeLessThan(names.indexOf('scoreGroup'));
    expect(names.indexOf('scoreGroup')).toBeLessThan(names.indexOf('plateMap'));
    expect(names).toContain('statusbar');
    expect(screen.getByRole('menubar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tools' })).toBeInTheDocument();     // "&Tools": the marker is not shown
  });

  test('a hidden template widget is not drawn where it stands, only by its repeat', async () => {
    const { container } = mount();
    await screen.findByText('Plate:');
    await waitFor(() => expect(container.querySelectorAll('[data-object-name="scoreButtonTemplate"]')).toHaveLength(2));
    const buttons = [...container.querySelectorAll('[data-object-name="scoreButtonTemplate"] button')].map((b) => b.textContent);
    expect(buttons).toEqual(['0', '3']);
  });

  test('a class nobody draws is a labelled box, not a blank; a promoted class nobody registered too', async () => {
    mount();
    expect(await screen.findByText('oddWidget (QMysteryWidget)')).toBeInTheDocument();
    clearRegistry(); registerBuiltins(registerWidget);
    const { container } = mount();
    await waitFor(() => expect(within(container).getByText('plateMap (PlateMapView)')).toBeInTheDocument());
  });

  test('an included screen is drawn in place and shares the page variables', async () => {
    const { container } = mount();
    const check = await screen.findByLabelText('Only mine');
    expect(container.querySelector('[data-object-name="leftPanel"] [data-object-name="scopeCheck"]')).not.toBeNull();
    fireEvent.click(check);
    expect(check).toBeChecked();
  });

  test('a screen outside the formats shows a notice instead of a broken page', async () => {
    const client = { ...fakeClient(), getScreen: async () => ({ ok: true, description: { screen: 'main' }, bindings: {}, notice: { format: 2, min: 1, max: 1 } }) };
    render(<ScreenHost module="crystaleye" app="crystaleye" screen="main" client={client} />);
    expect(await screen.findByText(/needs a different MFF version/)).toBeInTheDocument();
  });

  test('a user without the page sees why', async () => {
    const client = { ...fakeClient(), getScreen: async () => ({ ok: false, status: 403, message: 'You do not have access to this program\'s page.' }) };
    render(<ScreenHost module="crystaleye" app="crystaleye" screen="main" client={client} />);
    expect(await screen.findByText(/do not have access/)).toBeInTheDocument();
  });
});

describe('ScreenHost: bindings at work', () => {
  test('the combo is filled from a read, chooses the first plate, and the dependent read runs with it', async () => {
    const { client } = mount();
    const combo = await screen.findByTitle('Plate');
    await waitFor(() => expect(within(combo).getByText('P1')).toBeInTheDocument());
    await waitFor(() => expect(client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 1)).toBe(true));
    expect(await screen.findByText('A1')).toBeInTheDocument();
    fireEvent.change(combo, { target: { value: '1' } });
    await waitFor(() => expect(client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 2)).toBe(true));
  });

  test('the choice of plate is kept per user: still there after the page is drawn again', async () => {
    const first = mount();
    const combo = await screen.findByTitle('Plate');
    await waitFor(() => expect(within(combo).getByText('P2')).toBeInTheDocument());
    fireEvent.change(combo, { target: { value: '1' } });
    await waitFor(() => expect(first.client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 2)).toBe(true));
    first.unmount();
    const second = mount();
    await waitFor(() => expect(second.client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 2)).toBe(true));
    expect(second.client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 1)).toBe(false);
  });

  test('a saved plate that is not in the list is kept, never replaced by another one', async () => {
    setPageState('screens.crystaleye.main', { v: { plate: 99 }, w: {} });
    const { client } = mount();
    const combo = await screen.findByTitle('Plate');
    await waitFor(() => expect(within(combo).getByText('P1')).toBeInTheDocument());
    await flush();
    expect(combo).toHaveDisplayValue('');
    expect(client.asked.some((r) => r.name === 'plate.wells' && r.args.plate_id === 1)).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a table row click sets its variable and runs its steps; buttons wait for a drop (enabled expression)', async () => {
    mount();
    const buttons = async () => within(document.querySelector('[data-object-name="scoreButtons"]')).getAllByRole('button');
    await waitFor(async () => expect(await buttons()).toHaveLength(2));
    expect((await buttons())[0]).toBeDisabled();
    fireEvent.click(await screen.findByText('A1'));
    await waitFor(async () => expect((await buttons())[0]).toBeEnabled());
  });

  test('a score button sends the request the binding names, with its arguments, then refreshes the wells', async () => {
    const { client } = mount();
    fireEvent.click(await screen.findByText('B2'));
    const three = await waitFor(() => { const b = within(document.querySelector('[data-object-name="scoreButtons"]')).getByText('3'); expect(b).toBeEnabled(); return b; });
    const before = client.asked.filter((r) => r.name === 'plate.wells').length;
    fireEvent.click(three);
    await waitFor(() => expect(client.asked.some((r) => r.name === 'score.add' && r.args.well_drop_id === 12 && r.args.level === 3)).toBe(true));
    await waitFor(() => expect(client.asked.filter((r) => r.name === 'plate.wells').length).toBeGreaterThan(before));
    expect(await screen.findByText('Scored')).toBeInTheDocument();
  });

  test('a keyboard key runs the same steps; keys are ignored while a text field has focus', async () => {
    const { client } = mount();
    fireEvent.click(await screen.findByText('A1'));
    await waitFor(() => expect(within(document.querySelector('[data-object-name="scoreButtons"]')).getByText('3')).toBeEnabled());
    fireEvent.keyDown(window, { key: '3' });
    await waitFor(() => expect(client.asked.some((r) => r.name === 'score.add' && r.args.level === 3)).toBe(true));
    const count = client.asked.filter((r) => r.name === 'score.add').length;
    const input = document.createElement('input'); document.body.appendChild(input); input.focus();
    fireEvent.keyDown(input, { key: '0' });
    await flush();
    expect(client.asked.filter((r) => r.name === 'score.add')).toHaveLength(count);
    input.remove();
  });

  test('a refused step shows the program\'s message and keeps the page', async () => {
    mount({ ...DEFAULT_ANSWERS, 'score.add': { ok: false, message: 'This drop is already scored by you.', errors: {} } });
    fireEvent.click(await screen.findByText('A1'));
    const zero = await waitFor(() => { const b = within(document.querySelector('[data-object-name="scoreButtons"]')).getByText('0'); expect(b).toBeEnabled(); return b; });
    fireEvent.click(zero);
    expect(await screen.findByText('This drop is already scored by you.')).toBeInTheDocument();
  });

  test('a role comes from an expression: the label is red only while failures exist; dates are dd/MM/yyyy', async () => {
    mount();
    const summary = await screen.findByText('2 plates');
    expect(summary.className).toMatch(/role_danger/);
    expect(await screen.findByText('03/12/2026')).toBeInTheDocument();
    expect(screen.getByText('30/11/2026')).toBeInTheDocument();
  });

  test('the status bar shows a bound value', async () => {
    const { container } = mount();
    await waitFor(() => expect(container.querySelector('[data-object-name="statusbar"]').textContent).toContain('Ready'));
  });

  test('a promoted widget gets its props evaluated and can set the variable it is bound to', async () => {
    mount();
    const map = await screen.findByTestId('platemap');
    fireEvent.click(await within(map).findByText('map B2'));
    await waitFor(() => expect(within(document.querySelector('[data-object-name="scoreButtons"]')).getByText('3')).toBeEnabled());
  });

  test('a menu action with a shortcut runs from the key and from the menu', async () => {
    const { client } = mount();
    await screen.findByText('Plate:');
    await waitFor(() => expect(client.asked.some((r) => r.name === 'plates.list')).toBe(true));
    const before = client.asked.filter((r) => r.name === 'plates.list').length;
    fireEvent.keyDown(window, { key: 'F5' });
    await waitFor(() => expect(client.asked.filter((r) => r.name === 'plates.list').length).toBeGreaterThan(before));
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(screen.getByRole('menuitem', { name: /Refresh/ })).toBeInTheDocument();
  });

  test('openScreen as a dialog draws the other screen over this one, and closing it goes back', async () => {
    mount();
    await screen.findByText('Plate:');
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Setup/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Host')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('an event from the program asks the read again', async () => {
    let push;
    const client = { ...fakeClient(DEFAULT_ANSWERS), openEvents: (m, a, s, cb) => { push = cb; return () => {}; } };
    render(<ScreenHost module="crystaleye" app="crystaleye" screen="main" client={client} />);
    await screen.findByText('Plate:');
    await waitFor(() => expect(push).toBeDefined());
    const before = client.asked.filter((r) => r.name === 'plates.list').length;
    act(() => { push({ type: 'events', events: ['plates.changed'] }); });
    await waitFor(() => expect(client.asked.filter((r) => r.name === 'plates.list').length).toBeGreaterThan(before));
  });

  test('every binding in the fixture refers to a widget the description has', () => {
    const names = new Set();
    const walk = (n) => { names.add(n.name); [...((n.layout && n.layout.items) || []).map((i) => i.node), ...((n.split && n.split.children) || [])].filter(Boolean).forEach(walk); };
    walk(SCREENS.main.description.root);
    Object.keys(MAIN_BINDINGS.widgets).filter((k) => k !== 'statusbar').forEach((k) => expect(names.has(k)).toBe(true));
  });
});
