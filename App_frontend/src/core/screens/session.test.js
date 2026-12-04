import { ScreenSession, valueOfAnswer } from './session';

const flush = () => new Promise((r) => setTimeout(r, 0));

const BINDINGS = {
  vars: { plate: { default: null, persist: true }, drop: { default: null }, well: { default: 'A1' } },
  reads: {
    plates: { quick: 'plates.list', args: {}, refresh: { events: ['plates.changed'] } },
    wells: { quick: 'plate.wells', args: { plate_id: '$plate' }, when: '$plate != null' }
  }
};

function make({ answers = {}, saved, bindings = BINDINGS, confirm } = {}) {
  const calls = [];
  const client = {
    getScreen: async (m, a, name) => ({ ok: true, description: { screen: name, format: 1 }, bindings, hash: 'h' }),
    quick: jest.fn(async (m, a, req) => {
      calls.push(req);
      const given = answers[req.name];
      return typeof given === 'function' ? given(req) : (given || { ok: true, result: {} });
    })
  };
  let kept = saved;
  const store = { get: () => kept, set: (v) => { kept = v; } };
  const session = new ScreenSession({ module: 'm', app: 'a', top: 'main', client, store, confirm });
  return { session, client, calls, kept: () => kept };
}

describe('ScreenSession', () => {
  test('variables start from their default, or from what the user kept', async () => {
    const { session } = make({ saved: { v: { plate: 7 } } });
    await session.loadScreen('main');
    expect(session.getSnapshot().vars).toEqual({ plate: 7, drop: null, well: 'A1' });
  });

  test('a persisted variable is saved per user; one without persist is not', async () => {
    const { session, kept } = make();
    await session.loadScreen('main');
    session.setVar('plate', 3);
    session.setVar('drop', 9);
    expect(kept().v).toEqual({ plate: 3 });
  });

  test('a read runs when it can, waits for its "when", and runs again when its arguments change', async () => {
    const { session, calls } = make({ answers: { 'plates.list': { ok: true, result: { plates: [{ id: 1 }] } }, 'plate.wells': (r) => ({ ok: true, result: { wells: [r.args.plate_id] } }) } });
    await session.loadScreen('main');
    await flush(); await flush();
    expect(calls.map((c) => c.name)).toEqual(['plates.list']);
    expect(session.readValues('main').plates).toEqual({ plates: [{ id: 1 }] });
    session.setVar('plate', 4);
    await flush(); await flush();
    expect(calls.at(-1)).toMatchObject({ name: 'plate.wells', args: { plate_id: 4 } });
    expect(session.readValues('main').wells).toEqual({ wells: [4] });
    session.setVar('plate', 5);
    await flush(); await flush();
    expect(session.readValues('main').wells).toEqual({ wells: [5] });
    session.setVar('plate', null);   // when is false again: cleared, not asked
    await flush();
    expect(session.readValues('main').wells).toBeUndefined();
    expect(calls.filter((c) => c.name === 'plate.wells')).toHaveLength(2);
  });

  test('an older answer that arrives after a newer request is dropped', async () => {
    const waiting = {};
    const answers = { 'plate.wells': (r) => new Promise((resolve) => { waiting[r.args.plate_id] = () => resolve({ ok: true, result: { wells: [r.args.plate_id] } }); }) };
    const { session } = make({ answers });
    await session.loadScreen('main');
    session.setVar('plate', 1); await flush(); await flush();
    session.setVar('plate', 2); await flush(); await flush();
    waiting[2](); await flush();
    waiting[1](); await flush();   // the old one arrives last
    expect(session.readValues('main').wells).toEqual({ wells: [2] });
  });

  test('an event names the reads to ask again', async () => {
    const { session, calls } = make();
    await session.loadScreen('main'); await flush(); await flush();
    const before = calls.length;
    session.handleEvents(['something.else']); await flush(); await flush();
    expect(calls).toHaveLength(before);
    session.handleEvents(['plates.changed']); await flush(); await flush();
    expect(calls.slice(before).map((c) => c.name)).toEqual(['plates.list']);
  });

  test('steps run in order; set, step and refresh', async () => {
    const wells = [{ id: 'A1' }, { id: 'B2' }, { id: 'C3' }];
    const { session } = make({ answers: { 'plates.list': { ok: true, result: { wells } } } });
    await session.loadScreen('main'); await flush(); await flush();
    await session.runSteps('main', [{ set: 'drop', value: 9 }, { set: 'well', value: 'A1' }]);
    expect(session.getSnapshot().vars).toMatchObject({ drop: 9, well: 'A1' });
    await session.runSteps('main', [{ step: 'well', by: 1, in: 'reads.plates.wells', key: 'id' }]);
    expect(session.getSnapshot().vars.well).toBe('B2');
    await session.runSteps('main', [{ step: 'well', by: 1, in: 'reads.plates.wells', key: 'id' }, { step: 'well', by: 1, in: 'reads.plates.wells', key: 'id' }]);
    expect(session.getSnapshot().vars.well).toBe('C3');                       // stops at the end
    await session.runSteps('main', [{ step: 'well', by: 1, in: 'reads.plates.wells', key: 'id', wrap: true }]);
    expect(session.getSnapshot().vars.well).toBe('A1');                       // wraps
    await session.runSteps('main', [{ step: 'well', by: -1, in: 'reads.plates.wells', key: 'id' }]);
    expect(session.getSnapshot().vars.well).toBe('A1');                       // stops at the start
  });

  test('a quick step: arguments from variables, the answer\'s result into a variable, its events refresh', async () => {
    const { session, calls } = make({ answers: { 'score.add': { ok: true, message: 'saved', result: { next: 12 }, events: ['plates.changed'] } } });
    await session.loadScreen('main'); await flush(); await flush();
    session.setVar('drop', 11);
    const before = calls.length;
    const outcome = await session.runSteps('main', [{ quick: 'score.add', args: { well_drop_id: '$drop', level: 3 }, writes: true }, { set: 'drop', from: 'result.next' }]);
    expect(outcome.ok).toBe(true);
    expect(calls[before]).toMatchObject({ name: 'score.add', args: { well_drop_id: 11, level: 3 } });
    expect(session.getSnapshot().vars.drop).toBe(12);
    expect(session.getSnapshot().message).toMatchObject({ text: 'saved', kind: 'info' });
    await flush(); await flush();
    expect(calls.some((c, i) => i > before && c.name === 'plates.list')).toBe(true);
  });

  test('a refused answer stops the list, shows its message and puts each error at its widget', async () => {
    const { session } = make({ answers: { 'score.add': { ok: false, message: 'already scored', errors: { score3: 'already' } } } });
    await session.loadScreen('main');
    const outcome = await session.runSteps('main', [{ quick: 'score.add', args: {}, writes: true }, { set: 'drop', value: 99 }]);
    expect(outcome.ok).toBe(false);
    expect(session.getSnapshot().vars.drop).toBeNull();
    expect(session.getSnapshot().message).toMatchObject({ text: 'already scored', kind: 'error' });
    expect(session.getSnapshot().errors.main).toEqual({ score3: 'already' });
    session.setWidget('main', 'score3', true);
    expect(session.getSnapshot().errors.main.score3).toBeUndefined();
  });

  test('writing lists run one at a time, in click order', async () => {
    const order = [];
    let release;
    const answers = { 'score.add': (r) => new Promise((resolve) => { order.push(`start ${r.args.n}`); if (r.args.n === 1) release = () => { order.push('end 1'); resolve({ ok: true, result: {} }); }; else { order.push('end 2'); resolve({ ok: true, result: {} }); } }) };
    const { session } = make({ answers });
    await session.loadScreen('main');
    const a = session.runSteps('main', [{ quick: 'score.add', args: { n: 1 }, writes: true }]);
    const b = session.runSteps('main', [{ quick: 'score.add', args: { n: 2 }, writes: true }]);
    await flush(); await flush();
    expect(order).toEqual(['start 1']);
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
  });

  test('confirm: cancelling stops the list', async () => {
    const confirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { session } = make({ confirm });
    await session.loadScreen('main');
    expect((await session.runSteps('main', [{ confirm: 'Sure?' }, { set: 'drop', value: 1 }])).ok).toBe(false);
    expect(session.getSnapshot().vars.drop).toBeNull();
    expect((await session.runSteps('main', [{ confirm: 'Sure?' }, { set: 'drop', value: 1 }])).ok).toBe(true);
    expect(session.getSnapshot().vars.drop).toBe(1);
  });

  test('a job or an instrument command is not run in this version', async () => {
    const { session } = make();
    await session.loadScreen('main');
    expect((await session.runSteps('main', [{ submit: 'x', params: {} }])).ok).toBe(false);
    expect(session.getSnapshot().message.text).toMatch(/not available/);
  });

  test('a screen outside the formats is not drawn and registers no reads', async () => {
    const calls = [];
    const client = { getScreen: async () => ({ ok: true, description: {}, bindings: BINDINGS, notice: { format: 2, min: 1, max: 1 } }), quick: async (...a) => { calls.push(a); return { ok: true }; } };
    const session = new ScreenSession({ module: 'm', app: 'a', top: 'main', client });
    const entry = await session.loadScreen('main');
    await flush();
    expect(entry.status).toBe('unsupported');
    expect(calls).toHaveLength(0);
  });

  test('a screen that cannot be loaded says why', async () => {
    const client = { getScreen: async () => ({ ok: false, message: 'Nope', status: 403 }), quick: jest.fn() };
    const session = new ScreenSession({ module: 'm', app: 'a', top: 'main', client });
    expect(await session.loadScreen('main')).toMatchObject({ status: 'error', message: 'Nope', httpStatus: 403 });
  });

  test('a read that uses another read is asked when that answer arrives', async () => {
    const bindings = { reads: { one: { quick: 'one', args: {} }, two: { quick: 'two', args: { id: 'reads.one.id' }, when: 'reads.one.id != null' } } };
    const { session, calls } = make({ bindings, answers: { one: { ok: true, result: { id: 5 } } } });
    await session.loadScreen('main');
    for (let i = 0; i < 4; i += 1) await flush();
    expect(calls.map((c) => [c.name, c.args])).toEqual([['one', {}], ['two', { id: 5 }]]);
  });

  test('every argument the binding names is sent: one that does not resolve is null', async () => {
    const bindings = { vars: { a: null }, reads: { r: { quick: 'r', args: { a: '$a', b: '$nothere', c: '$a.id' } } } };
    const { session, calls } = make({ bindings });
    await session.loadScreen('main'); await flush();
    expect(JSON.parse(JSON.stringify(calls[0].args))).toEqual({ a: null, b: null, c: null });
  });

  test('valueOfAnswer: the result of the answer, nothing else', () => {
    expect(valueOfAnswer({ ok: true, result: { a: 1 } })).toEqual({ a: 1 });
    expect(valueOfAnswer({ ok: true, plates: [1], events: [] })).toBeUndefined();
  });

  test('a read that fails says so, and the message goes when the same read works again', async () => {
    let fail = true;
    const { session } = make({ answers: { 'plates.list': () => (fail ? { ok: false, message: 'No database' } : { ok: true, result: { plates: [] } }) } });
    await session.loadScreen('main'); await flush(); await flush();
    expect(session.getSnapshot().message).toMatchObject({ text: 'No database', kind: 'error' });
    fail = false;
    session.refresh('main', 'plates'); await flush(); await flush();
    expect(session.getSnapshot().message).toBeNull();
  });
});
