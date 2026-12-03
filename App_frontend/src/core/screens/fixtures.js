// A CrystalEye-like screen for the tests (hand-written; the real ones come from nucleo's converter).
const label = (name, text, extra = {}) => ({ name, class: 'QLabel', props: { text }, ...extra });

export const MAIN = {
  format: 1, kind: 'screen', app: 'crystaleye', screen: 'main', title: 'CrystalEye', top: 'window',
  program: { name: 'crystaleye', version: '1.0.48' },
  menubar: [{ name: 'menuTools', title: '&Tools', items: ['actionRefresh', '-', 'actionSetup'] }],
  toolbars: [],
  statusbar: { name: 'statusbar' },
  actions: { actionRefresh: { text: '&Refresh', shortcut: 'F5' }, actionSetup: { text: 'Setup…' } },
  root: {
    name: 'centralwidget', class: 'QWidget',
    layout: {
      kind: 'vbox', margins: [6, 6, 6, 6], spacing: 6,
      items: [
        { node: { name: 'topRow', class: 'QWidget', layout: { kind: 'hbox', spacing: 6, items: [
          { node: label('plateLabel', '&Plate:') },
          { node: { name: 'plateCombo', class: 'QComboBox', props: { toolTip: 'Plate' }, size: { policy: ['Expanding', 'Fixed'] } } },
          { spacer: { orientation: 'horizontal', policy: 'Expanding', size: [40, 20] } },
          { node: { name: 'refreshButton', class: 'QPushButton', props: { text: 'Refresh' } } }
        ] } } },
        { node: { name: 'splitter', class: 'QSplitter', split: { orientation: 'horizontal', sizes: [300, 700], children: [
          { name: 'wellTable', class: 'QTableWidget', props: { headers: ['Well', 'Added'] } },
          { name: 'scoreGroup', class: 'QGroupBox', props: { title: 'Score' }, layout: { kind: 'hbox', spacing: 4, items: [
            { node: { name: 'scoreButtons', class: 'QWidget' } },
            { node: { name: 'scoreButtonTemplate', class: 'QPushButton', props: { text: '0', visible: false } } }
          ] } }
        ] } }, stretch: 1 },
        { node: { name: 'plateMap', class: 'PlateMapView', size: { min: [200, 100] } } },
        { node: { name: 'leftPanel', class: 'LeftPanel', include: 'leftpanel' } },
        { node: { name: 'oddWidget', class: 'QMysteryWidget' } },
        { node: label('summaryLabel', 'summary') }
      ]
    }
  }
};

export const MAIN_BINDINGS = {
  format: 1, kind: 'bindings', app: 'crystaleye', screen: 'main', roots: ['wellimages'],
  vars: { plate: { default: null, persist: true }, drop: { default: null }, well: { default: null } },
  reads: {
    plates: { quick: 'plates.list', args: {}, refresh: { events: ['plates.changed'] } },
    wells: { quick: 'plate.wells', args: { plate_id: '$plate' }, when: '$plate != null' },
    levels: { quick: 'levels.list', args: {} }
  },
  widgets: {
    plateCombo: { items: 'reads.plates.plates', label: 'barcode', value: 'id', var: 'plate' },
    refreshButton: { on: { clicked: [{ refresh: '*' }] }, key: 'F6' },
    wellTable: { rows: 'reads.wells.wells', columns: [{ key: 'name', title: 'Well' }, { key: 'added', title: 'Added', format: 'date' }], var: 'well', value: 'name', on: { selected: [{ set: 'drop', value: '$row.drop' }] } },
    scoreButtons: { repeat: { items: 'reads.levels.levels', template: 'scoreButtonTemplate', as: 'level', flow: 'wrap' } },
    scoreButtonTemplate: {
      shows: '$level.label', key: '$level.level', enabled: '$drop != null',
      on: { clicked: [{ quick: 'score.add', args: { well_drop_id: '$drop', level: '$level.level' }, writes: true }, { refresh: 'wells' }] }
    },
    plateMap: { custom: 'PlateMapView', props: { wells: 'reads.wells.wells', selected: '$drop' }, var: 'drop' },
    leftPanel: {},
    summaryLabel: { shows: 'reads.plates.summary', role: { danger: 'reads.plates.failed > 0' } },
    statusbar: { shows: 'reads.plates.status' }
  },
  actions: {
    actionRefresh: { on: { triggered: [{ refresh: '*' }] } },
    actionSetup: { on: { triggered: [{ client: 'openScreen', screen: 'setup', as: 'dialog' }] } }
  }
};

export const LEFT = {
  format: 1, kind: 'screen', app: 'crystaleye', screen: 'leftpanel', top: 'panel',
  root: { name: 'leftRoot', class: 'QWidget', layout: { kind: 'vbox', items: [{ node: { name: 'scopeCheck', class: 'QCheckBox', props: { text: 'Only mine' } } }] } }
};
export const LEFT_BINDINGS = { format: 1, kind: 'bindings', screen: 'leftpanel', vars: { mine: { default: false, persist: true } }, reads: {}, widgets: { scopeCheck: { var: 'mine' } } };

export const SETUP = {
  format: 1, kind: 'screen', app: 'crystaleye', screen: 'setup', title: 'Setup', top: 'dialog',
  root: { name: 'setupRoot', class: 'QWidget', layout: { kind: 'form', items: [
    { node: label('hostLabel', 'Host'), role: 'label' }, { node: { name: 'hostEdit', class: 'QLineEdit', props: { text: '' } }, role: 'field' }
  ] } }
};
export const SETUP_BINDINGS = { format: 1, kind: 'bindings', screen: 'setup', vars: {}, reads: {}, widgets: { hostEdit: { local: true }, hostLabel: {} } };

export const SCREENS = {
  main: { description: MAIN, bindings: MAIN_BINDINGS },
  leftpanel: { description: LEFT, bindings: LEFT_BINDINGS },
  setup: { description: SETUP, bindings: SETUP_BINDINGS }
};

/** A fake client with answers per request name. */
export function fakeClient(answers = {}, screens = SCREENS) {
  const asked = [];
  return {
    asked,
    getScreen: async (m, a, name) => (screens[name] ? { ok: true, ...screens[name], hash: `h-${name}`, formats: { min: 1, max: 1 } } : { ok: false, message: 'No such screen', status: 404 }),
    quick: async (m, a, req) => {
      asked.push(req);
      const given = answers[req.name];
      return typeof given === 'function' ? given(req) : (given || { ok: true, result: {} });
    },
    fileUrl: (m, a, { root, path }) => `/files/${root}/${path}`,
    openEvents: () => () => {}
  };
}

export const DEFAULT_ANSWERS = {
  'plates.list': { ok: true, result: { plates: [{ id: 1, barcode: 'P1' }, { id: 2, barcode: 'P2' }], summary: '2 plates', failed: 3, status: 'Ready' } },
  'plate.wells': (r) => ({ ok: true, result: { wells: [{ name: 'A1', drop: 11, added: '2026-12-03' }, { name: 'B2', drop: 12, added: '2026-11-30' }].map((w) => ({ ...w, plate: r.args.plate_id })) } }),
  'levels.list': { ok: true, result: { levels: [{ level: 0, label: '0' }, { level: 3, label: '3' }] } },
  'score.add': { ok: true, result: {}, message: 'Scored' }
};
