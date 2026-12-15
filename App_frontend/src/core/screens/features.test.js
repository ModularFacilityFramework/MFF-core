/* eslint-disable testing-library/no-node-access, testing-library/no-container, no-template-curly-in-string */
// The binding features of ui-screens.md §4.1 and §4.2, drawn.
import React from 'react';
import '@testing-library/jest-dom';
import { render, screen, fireEvent, act } from '@testing-library/react';
import ScreenHost from './ScreenHost';
import { registerWidget, clearRegistry } from './registry';
import { registerBuiltins } from './builtins';
import { fakeClient } from './fixtures';
import { getPageState } from '../pageState';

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

const ok = (result) => ({ ok: true, result });
const asked = (client, name) => client.asked.filter((a) => a.name === name);

describe('tick lists, colours and pictures', () => {
  const models = [{ id: 'a', label: 'Alpha', available: true }, { id: 'b', label: 'Beta', available: true }, { id: 'c', label: 'Gamma', available: false }];
  const root = col({ name: 'box', class: 'QWidget', layout: { kind: 'vbox', items: [] } }, n('modelCheckTemplate', 'QCheckBox'), n('shown', 'QLabel'));
  const bindings = {
    vars: { ticked: { default: null, persist: true } }, reads: { heat: { quick: 'heat', args: { models: '$ticked' } } },
    widgets: {
      box: { repeat: { items: 'reads.heat.models', as: 'model', template: 'modelCheckTemplate' } },
      modelCheckTemplate: { shows: '$model.label', var: 'ticked', var_key: '$model.id', default_item: true, enabled: '$model.available' },
      shown: { shows: 'count($ticked) = ${count($ticked)}' }
    }
  };

  test('a repeated check box keeps the list of ticked keys; new items start ticked, once', async () => {
    const answers = { heat: ok({ models }) };
    const first = mount(root, bindings, answers);
    await screen.findByRole('checkbox', { name: 'Alpha' });
    await flush();
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Gamma' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Beta' }));
    await flush();
    expect(asked(first.client, 'heat').pop().args).toEqual({ models: ['a'] });
    first.unmount();
    mount(root, bindings, answers);
    await screen.findByRole('checkbox', { name: 'Alpha' });
    await flush();
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Beta' })).not.toBeChecked();
  });

  test('colour_swatch and colour take only a colour, never other CSS', async () => {
    const { container } = mount(col(n('a', 'QPushButton', { text: 'One' }), n('b', 'QPushButton', { text: 'Two' }), n('c', 'QPushButton', { text: 'Three' })),
      { widgets: { a: { colour_swatch: '#ff0000' }, b: { colour: '#ffffff' }, c: { colour: 'url(x)', colour_swatch: '' } } });
    await screen.findByRole('button', { name: 'One' });
    expect(container.querySelector('[data-colour]')).toHaveAttribute('data-colour', '#ff0000');
    expect(container.querySelectorAll('[data-colour]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Two' })).toHaveStyle({ background: '#ffffff', color: '#000' });
    expect(screen.getByRole('button', { name: 'Three' })).not.toHaveAttribute('style');
  });

  test('a list takes its colour from the named field; a button shows the picture of its path', async () => {
    const { container, client } = mount(col(n('historyList', 'QListWidget'), n('first', 'QPushButton', { text: 'First' })), {
      roots: ['wellimages'], reads: { r: { quick: 'r', args: {} } },
      widgets: {
        historyList: { items: 'reads.r.history', label: 'label', value: 'id', colour: 'colour' },
        first: { shows: 'reads.r.first.label', image: { root: 'wellimages', path: 'reads.r.first.path' } }
      }
    }, { r: ok({ history: [{ id: 1, label: 'Day 1', colour: '#00ff00' }, { id: 2, label: 'Day 2', colour: '' }], first: { label: 'First: day 1', path: 'p/1.jpg' } }) });
    await screen.findByText('Day 1');
    expect(container.querySelectorAll('[data-colour]')).toHaveLength(1);
    const picture = screen.getByRole('img');
    expect(picture.getAttribute('src')).toContain('wellimages');
    expect(picture.getAttribute('src')).toContain('p/1.jpg');
    expect(screen.getByRole('button', { name: /First: day 1/ })).toBeInTheDocument();
    expect(client).toBeTruthy();
  });
  test('a picture whose path has not arrived is not asked for', async () => {
    mount(col({ name: 'wholePicture', class: 'ImageView' }), {
      roots: ['wellimages'], reads: { composite: { quick: 'r', args: {} } },
      widgets: { wholePicture: { custom: 'ImageView', props: { image: { root: 'wellimages', path: 'reads.composite.path' } } } }
    }, { r: ok({ message: 'No composite yet' }) });
    await flush();
    expect(screen.getByText('No picture')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });
});

describe('a table with no var', () => {
  const bindings = {
    reads: { r: { quick: 'r', args: {} } },
    widgets: {
      marksTable: { rows: 'reads.r.rows', value: 'uid', columns: [{ key: 'name', title: 'Name' }] },
      removeButton: { enabled: '$marksTable != null' }
    }
  };
  const root = col(n('marksTable', 'QTableWidget'), n('removeButton', 'QPushButton', { text: 'Remove' }));

  test('$objectName gives the chosen row; it is kept, and dropped when the row has gone', async () => {
    const rows = { r: ok({ rows: [{ uid: 'a', name: 'First' }, { uid: 'b', name: 'Second' }] }) };
    const one = mount(root, bindings, rows);
    await screen.findByText('First');
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    fireEvent.click(screen.getByText('Second'));
    await flush();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
    one.unmount();
    const two = mount(root, bindings, rows);
    await screen.findByText('Second');
    await flush();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
    two.unmount();
    mount(root, bindings, { r: ok({ rows: [{ uid: 'a', name: 'First' }] }) });
    await screen.findByText('First');
    await flush();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
  });
});

describe('splitter', () => {
  const pane = (name, size) => ({ name, class: 'QWidget', size, layout: { kind: 'vbox', items: [{ node: n(`${name}Label`, 'QLabel', { text: name }) }] } });

  test('with no sizes in the form, the child with a stretch gets the room and the other keeps its minimum', async () => {
    const { container } = mount({ name: 'splitter', class: 'QSplitter', split: { orientation: 'horizontal', children: [pane('side', { min: [300, 0] }), pane('main', { stretch: [1, 0] })] } }, {});
    await screen.findByText('side');
    const flexOf = (name) => container.querySelector(`[data-object-name="${name}"]`).parentElement.style;
    expect(flexOf('side').flexGrow).toBe('0');
    expect(flexOf('side').flexBasis).toBe('300px');
    expect(flexOf('main').flexGrow).toBe('1');
  });
});

describe('tables: editors, filter and drafts', () => {
  const rows = [{ uid: 'u1', sample_name: 'lyso', level: 1, on: false, colour: '#112233' }, { uid: 'u2', sample_name: 'insulin', level: -1, on: true, colour: '#445566' }];
  // a new copy at every asking, as a real answer is
  const answers = { list: () => ok({ rows: rows.map((r) => ({ ...r })), choices: [{ label: 'Low', level: 1 }, { label: 'High', level: 2 }] }), save: ok({}) };
  const reads = { r: { quick: 'list', args: {} } };

  test('a text cell commits on Enter and runs its steps with $row and $value; a click in it does not lose it', async () => {
    const { client } = mount(col(n('t', 'QTableWidget')), { reads, widgets: { t: { rows: 'reads.r.rows', value: 'uid',
      columns: [{ key: 'sample_name', title: 'Sample', editor: { kind: 'text', on: { changed: [{ quick: 'save', writes: true, args: { uid: '$row.uid', sample_name: '$value' } }, { refresh: 'r' }] } } }] } } }, answers);
    const cell = (await screen.findAllByRole('textbox', { name: 'Sample' })).find((e) => e.value === 'lyso');
    fireEvent.change(cell, { target: { value: 'lysozyme' } });
    expect(asked(client, 'save')).toHaveLength(0);
    fireEvent.keyDown(cell, { key: 'Enter' });
    fireEvent.blur(cell);
    await flush();
    expect(asked(client, 'save').map((a) => a.args)).toEqual([{ uid: 'u1', sample_name: 'lysozyme' }]);
    expect(asked(client, 'list').length).toBeGreaterThan(1);
  });

  test('a filter box narrows the rows as it is typed in', async () => {
    mount(col(n('filterEdit', 'QLineEdit'), n('plateTable', 'QTableView')), { reads, widgets: { filterEdit: { local: true }, plateTable: { rows: 'reads.r.rows', filter: '$filterEdit', value: 'uid', columns: [{ key: 'sample_name', title: 'Sample' }] } } }, answers);
    await screen.findByText('insulin');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'LYS' } });
    await flush();
    expect(screen.queryByText('insulin')).toBeNull();
    expect(screen.getByText('lyso')).toBeInTheDocument();
  });

  const editing = {
    vars: { levelRows: { default: null, persist: true } }, reads,
    widgets: {
      t: { rows: 'reads.r.rows', value: 'uid', edit_var: 'levelRows', columns: [
        { key: 'sample_name', title: 'Name', editor: { kind: 'text' } },
        { key: 'level', title: 'Level', editor: { kind: 'choice', items: 'reads.r.choices', label: 'label', value: 'level', enabled: '$row.level != -1' } },
        { key: 'on', title: 'On', editor: { kind: 'check' } },
        { key: 'colour', title: 'Colour', editor: { kind: 'colour' } }] },
      save: { on: { clicked: [{ quick: 'save', writes: true, args: { document: { levels: '$levelRows' } } }, { refresh: 'r' }] } },
      discard: { on: { clicked: [{ set: 'levelRows', value: null }] } }
    }
  };
  const editRoot = col(n('t', 'QTableWidget'), n('save', 'QPushButton', { text: 'Save' }), n('discard', 'QPushButton', { text: 'Discard' }), n('again', 'QPushButton', { text: 'x' }));

  test('edit_var keeps unsaved edits over a reload, sends them whole, and can throw them away', async () => {
    const first = mount(editRoot, editing, answers);
    await screen.findAllByRole('textbox', { name: 'Name' });
    const [choice1, choice2] = screen.getAllByRole('combobox', { name: 'Level' });
    expect(choice2).toBeDisabled();
    fireEvent.change(choice1, { target: { value: '1' } });
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'On' })[0]);
    fireEvent.change(screen.getAllByLabelText('Colour')[0], { target: { value: '#aabbcc' } });
    await flush();
    first.unmount();
    const second = mount(editRoot, editing, answers);
    await screen.findAllByRole('textbox', { name: 'Name' });
    await flush();
    expect(screen.getAllByRole('checkbox', { name: 'On' })[0]).toBeChecked();
    expect(screen.getAllByLabelText('Colour')[0]).toHaveValue('#aabbcc');
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await flush();
    expect(screen.getAllByRole('checkbox', { name: 'On' })[0]).not.toBeChecked();
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'On' })[0]);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await flush();
    expect(asked(second.client, 'save').pop().args.document.levels[0]).toMatchObject({ uid: 'u1', on: true });
    // saved: the program's rows are copied in again
    expect(screen.getAllByRole('checkbox', { name: 'On' })[0]).not.toBeChecked();
  });
});

describe('toggle, play and stop', () => {
  test('play steps through the list while "running" is true; a second click stops it', async () => {
    jest.useFakeTimers();
    const tick = async (ms) => { await act(async () => { jest.advanceTimersByTime(ms); for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); };
    mount(col(n('playButton', 'QPushButton', { text: 'Play' }), n('at', 'QLabel')), {
      vars: { playing: { default: false }, inspection: { default: 1 } }, reads: { h: { quick: 'h', args: {} } },
      widgets: {
        playButton: { checked: '$playing', on: { clicked: [{ toggle: 'playing' }, { client: 'play', step: 'inspection', in: 'reads.h.history', key: 'inspection', every_ms: 800, running: 'playing' }] } },
        at: { shows: 'at ${$inspection} ${$playing}' }
      }
    }, { h: ok({ history: [{ inspection: 1 }, { inspection: 2 }, { inspection: 3 }] }) });
    await tick(0); await tick(0);
    const play = () => screen.getByRole('button', { name: 'Play' });
    fireEvent.click(play()); await tick(0);
    await tick(800);
    expect(screen.getByText('at 2 true')).toBeInTheDocument();
    fireEvent.click(play()); await tick(0);
    await tick(2000);
    expect(screen.getByText('at 2 false')).toBeInTheDocument();
    fireEvent.click(play()); await tick(0);
    await tick(800); await tick(800);
    expect(screen.getByText('at 3 false')).toBeInTheDocument();
    jest.useRealTimers();
  });
});

describe('tables: tree, several rows, sort_var', () => {
  const folders = [{ id: 1, parent_id: null, name: 'Projects' }, { id: 2, parent_id: 1, name: 'Lysozyme' }, { id: 3, parent_id: 2, name: 'Batch 2' }, { id: 4, parent_id: null, name: 'Archive' }];
  const names = () => screen.queryAllByRole('row').slice(1).map((r) => r.textContent.replace(/[▸▾]/g, ''));

  test('a tree shows branches that open and close, kept per user; a filter shows the way to a match', async () => {
    const bindings = {
      vars: { link_folder: { default: null, persist: true } }, reads: { r: { quick: 'r', args: {} } },
      widgets: { folder_search: { local: true }, folderTree: { tree: { key: 'id', parent: 'parent_id' }, rows: 'reads.r.folders', filter: '$folder_search', var: 'link_folder', value: 'id', columns: [{ key: 'name', title: 'Folder' }] } }
    };
    const root = col(n('folder_search', 'QLineEdit'), n('folderTree', 'QTreeWidget'));
    const answers = { r: ok({ folders }) };
    const first = mount(root, bindings, answers);
    await screen.findByText('Projects');
    expect(names()).toEqual(['Projects', 'Archive']);
    fireEvent.click(screen.getByRole('button', { name: 'Open branch' }));
    await flush();
    expect(names()).toEqual(['Projects', 'Lysozyme', 'Archive']);
    first.unmount();
    mount(root, bindings, answers);
    await screen.findByText('Lysozyme');
    expect(names()).toEqual(['Projects', 'Lysozyme', 'Archive']);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'batch' } });
    await flush();
    expect(names()).toEqual(['Projects', 'Lysozyme', 'Batch 2']);
  });

  test('multi keeps a list of values; sort_var keeps the sort in a var', async () => {
    const plates = [{ plate_id: 10, barcode: 'P10' }, { plate_id: 2, barcode: 'P2' }, { plate_id: 3, barcode: 'P3' }];
    const bindings = {
      vars: { link_plates: { default: [] }, plate_sort: { default: null, persist: true } }, reads: { r: { quick: 'r', args: {} } },
      widgets: {
        plateTable: { rows: 'reads.r.plates', multi: true, var: 'link_plates', value: 'plate_id', sort_var: 'plate_sort', columns: [{ key: 'barcode', title: 'Barcode', sort: 'text' }] },
        picked: { shows: 'picked ${count($link_plates)}' }
      }
    };
    const root = col(n('plateTable', 'QTableView'), n('picked', 'QLabel'));
    const first = mount(root, bindings, { r: ok({ plates }) });
    fireEvent.click(await screen.findByText('P10'));
    fireEvent.click(screen.getByText('P2'), { ctrlKey: true });
    expect(screen.getByText('picked 2')).toBeInTheDocument();
    fireEvent.click(screen.getByText('P2'), { ctrlKey: true });
    expect(screen.getByText('picked 1')).toBeInTheDocument();
    fireEvent.click(screen.getByText('P3'), { shiftKey: true });
    expect(screen.getByText('picked 2')).toBeInTheDocument();          // from P2, the last one ctrl-clicked
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Barcode, ascending' }));
    expect(names()).toEqual(['P2', 'P3', 'P10']);
    first.unmount();
    mount(root, bindings, { r: ok({ plates }) });
    await screen.findByText('P10');
    expect(names()).toEqual(['P2', 'P3', 'P10']);
  });
});

describe('included screens', () => {
  test('every request of an included screen names the window', async () => {
    const part = (screenName, root, bindings) => ({ description: { format: 1, screen: screenName, top: 'panel', root }, bindings: { format: 1, ...bindings } });
    const client = fakeClient({}, {
      main: part('main', col({ name: 'panel', class: 'Panel', include: 'panel' }), {}),
      panel: part('panel', col(n('go', 'QPushButton', { text: 'Go' }), { name: 'inner', class: 'Inner', include: 'inner' }), { reads: { r: { quick: 'panel.read', args: {} } }, widgets: { go: { on: { clicked: [{ quick: 'panel.go', args: {} }] } } } }),
      inner: part('inner', col(n('x', 'QLabel', { text: 'inside' })), { reads: { r: { quick: 'inner.read', args: {} } } })
    });
    const tops = [];
    const getScreen = client.getScreen;
    client.getScreen = (m, a, name, top) => { tops.push([name, top]); return getScreen(m, a, name); };
    render(<ScreenHost module="m" app="crystaleye" screen="main" client={client} />);
    await screen.findByText('inside');
    fireEvent.click(screen.getByRole('button', { name: 'Go' }));
    await flush();
    expect(tops).toEqual([['main', undefined], ['panel', 'main'], ['inner', 'main']]);
    expect(client.asked.map((q) => [q.name, q.screen, q.top]).sort()).toEqual([['inner.read', 'inner', 'main'], ['panel.go', 'panel', 'main'], ['panel.read', 'panel', 'main']]);
  });
});

describe('layouts inside layouts', () => {
  test('a row nested in a column keeps its height; one holding a table may give way', async () => {
    const row = (...nodes) => ({ layout: { kind: 'hbox', items: nodes.map((node) => ({ node })) } });
    const root = { name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: [row(n('sortButton', 'QPushButton', { text: 'Sort' })), row(n('bigTable', 'QTableWidget')), { node: n('rowList', 'QListWidget') }] } };
    const { container } = mount(root, {});
    await screen.findByText('Sort');
    const boxOf = (name) => container.querySelector(`[data-object-name="${name}"]`).parentElement;
    expect(boxOf('sortButton').style.flexShrink).toBe('0');
    expect(boxOf('bigTable').style.flexShrink).toBe('1');
    expect(boxOf('bigTable').style.flexGrow).toBe('1');                                              // a table expands by itself in Qt
    expect(container.querySelector('[data-object-name="rowList"]').style.minHeight).toBe('62px');
    expect(container.querySelector('[data-object-name="rowList"]').style.flexGrow).toBe('1');
  });
  test('a layout nested in a layout is drawn, and a repeat finds its template there', async () => {
    const root = { name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: [
      { layout: { kind: 'hbox', items: [{ node: n('a', 'QLabel', { text: 'left' }) }, { spacer: { name: 's', orientation: 'horizontal' } }, { layout: { kind: 'vbox', items: [{ node: n('tpl', 'QPushButton', { text: 'T' }) }] } }] } },
      { node: { name: 'row', class: 'QWidget', layout: { kind: 'hbox', items: [] } } }
    ] } };
    mount(root, { reads: { r: { quick: 'r', args: {} } }, widgets: { row: { repeat: { items: 'reads.r.levels', template: 'tpl', as: 'level' } }, tpl: { shows: 'level ${$level.n}' } } }, { r: ok({ levels: [{ n: 1 }, { n: 2 }] }) });
    expect(await screen.findByRole('button', { name: 'level 2' })).toBeInTheDocument();
    expect(screen.getByText('left')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'T' })).toBeNull();
  });
});

describe('as CrystalEye\'s served screens use them', () => {
  test('a widget that repeats itself is drawn once per item where it stands; hidden in the .ui or not', async () => {
    const root = { name: 'root', class: 'QWidget', layout: { kind: 'vbox', items: [{ layout: { kind: 'hbox', items: [{ node: n('scoreButtonTemplate', 'QPushButton', { text: 'T', visible: false }) }] } }, { node: n('modelCheck', 'QCheckBox') }] } };
    mount(root, { reads: { r: { quick: 'r', args: {} } }, widgets: {
      scoreButtonTemplate: { repeat: { items: 'reads.r.levels', as: 'level', template: 'scoreButtonTemplate' }, shows: 'score ${$level.level}', enabled: '$level.level > 0' },
      modelCheck: { repeat: { items: 'reads.r.models', as: 'model', template: 'modelCheck' }, shows: '$model.label', var: 'ticked', var_key: '$model.id', default_item: true }
    }, vars: { ticked: { default: null } } }, { r: ok({ levels: [{ level: 0 }, { level: 9 }], models: [{ id: 'a', label: 'Alpha' }] }) });
    expect(await screen.findByRole('button', { name: 'score 9' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'score 0' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Alpha' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'T' })).toBeNull();
  });

  test('a check box runs its "clicked" steps (CrystalEye\'s view switches)', async () => {
    mount(col(n('viewDropCheck', 'QCheckBox', { text: 'Drop' }), n('shown', 'QLabel')), {
      vars: { view: { default: 'map' } },
      widgets: { viewDropCheck: { checked: "$view == 'drop'", on: { clicked: [{ set: 'view', value: 'drop' }] } }, shown: { shows: 'view ${$view}' } }
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Drop' }));
    expect(await screen.findByText('view drop')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Drop' })).toBeChecked();
  });
});

describe('a picker never takes a substitute', () => {
  const bindings = {
    vars: { plate: { default: null, persist: true }, other: { default: 'gone' } }, reads: { p: { quick: 'p', args: {} } },
    widgets: {
      plateCombo: { items: 'reads.p.items', var: 'plate' }, otherCombo: { items: 'reads.p.items', var: 'other' },
      shown: { shows: 'plate=${$plate} other=${$other}' }
    }
  };
  test('it picks the first item only while the var is null; a value that is not listed is kept and shown empty', async () => {
    mount(col(n('plateCombo', 'QComboBox'), n('otherCombo', 'QComboBox'), n('shown', 'QLabel')), bindings, { p: ok({ items: [{ id: 'a', label: 'Alpha' }] }) });
    await screen.findAllByRole('option', { name: 'Alpha' });
    await flush();
    const [plate, other] = screen.getAllByRole('combobox');
    expect(plate).toHaveDisplayValue('Alpha');
    expect(other).toHaveDisplayValue('');
    expect(screen.getByText('plate=a other=gone')).toBeInTheDocument();
  });
});

describe('"clear_missing": a value the answered list no longer has is cleared', () => {
  // The list depends on the viewer: viewer "b" has no project 17.
  const bindings = (extra = {}) => ({
    vars: { viewer: { default: 'a' }, project: { default: null, persist: true }, plain: { default: 17 } },
    reads: { projects: { quick: 'projects.list', args: { viewer: '$viewer' } } },
    widgets: {
      projectCombo: { items: 'reads.projects.items', none: 'All plates', var: 'project', clear_missing: true, ...extra },
      plainCombo: { items: 'reads.projects.items', none: 'All plates', var: 'plain' },
      other: { on: { clicked: [{ set: 'viewer', value: 'b' }] } },
      shown: { shows: 'project=${$project}' }
    }
  });
  const answers = (fail) => ({ 'projects.list': (r) => (fail && r.args.viewer === 'b' ? { ok: false, message: 'down' }
    : { ok: true, result: { items: r.args.viewer === 'a' ? [{ id: 17, label: 'P17' }, { id: 18, label: 'P18' }] : [{ id: 18, label: 'P18' }] } }) });
  const root = col(n('projectCombo', 'QComboBox'), n('plainCombo', 'QComboBox'), n('other', 'QPushButton', { text: 'Other' }), n('shown', 'QLabel'));

  test('the list shrinks: the box shows "none", the var and the saved value are null, nothing else is picked', async () => {
    const { client } = mount(root, bindings(), answers(false));
    await screen.findAllByRole('option', { name: 'P17' });
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    expect(await screen.findByText('project=17')).toBeInTheDocument();
    expect(getPageState('screens.crystaleye.main').v.project).toBe(17);
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    expect(await screen.findByText('project=')).toBeInTheDocument();
    await flush();
    const [project, plain] = screen.getAllByRole('combobox');
    expect(project).toHaveDisplayValue('All plates');
    expect(getPageState('screens.crystaleye.main').v.project).toBeNull();
    expect(client.asked.filter((r) => r.name === 'projects.list').length).toBeGreaterThan(1);
    expect(plain).toHaveDisplayValue('');       // the other combo has no flag: it keeps its value (17), shown empty
  });

  test('without the flag a missing value is kept', async () => {
    mount(root, { ...bindings(), widgets: { ...bindings().widgets, projectCombo: { items: 'reads.projects.items', none: 'All plates', var: 'project' } } }, answers(false));
    await screen.findAllByRole('option', { name: 'P17' });
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    expect(await screen.findByText('project=17')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    await flush();
    expect(screen.getByText('project=17')).toBeInTheDocument();
  });

  test('a list that is still loading or whose read failed does not clear the value', async () => {
    mount(root, bindings(), answers(true));
    await screen.findAllByRole('option', { name: 'P17' });
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '1' } });
    expect(await screen.findByText('project=17')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Other' }));
    await flush();
    expect(screen.getByText('project=17')).toBeInTheDocument();
    expect(getPageState('screens.crystaleye.main').v.project).toBe(17);
  });
});
