import { evalExpr, evalCondition, evalValue, interpolate, checkExpression } from './expressions';

const scope = {
  vars: { plate: 5, drop: null, scope: 'mine', picture: 2 },
  reads: { plates: { plates: [{ id: 1, barcode: 'P1' }, { id: 5, barcode: 'P5' }] }, wells: { wells: [{ id: 'A1' }, { id: 'B2' }, { id: 'C3' }] }, records: { summary: 'ok', count: 0 } },
  state: { temp: 21.5 }, lease: { mine: true },
  widgets: { notesEdit: 'hello' },
  names: { level: { level: 3, label: 'Three' } },
  it: { picture: 2, id: 9 }
};

describe('expressions', () => {
  test.each([
    ['$plate != null', true], ['$drop != null', false], ['$drop == null', true], ['$missing == null', true],
    ['$plate == 5', true], ['$plate == "5"', true], ['$plate > 3 and $plate <= 5', true], ['$plate < 3 or $scope == "mine"', true],
    ['not ($plate == 5)', false], ['not $drop', true], ['$scope in ["mine", "all"]', true], ['$scope in ["x"]', false],
    ['lease.mine', true], ['state.temp > 20', true], ['reads.records.count', 0],
    ['reads.plates.plates[1].barcode', 'P5'], ['reads.nope.x.y', undefined], ['reads.plates.plates[9].id', undefined],
    ['$level.level', 3], ['$it.picture == $picture', true], ['$it.id', 9], ['$notesEdit', 'hello'],
    ['count(reads.plates.plates)', 2], ['len("abc")', 3], ['isEmpty(reads.nope)', true], ['isEmpty(reads.plates.plates)', false],
    ['first(reads.wells.wells)', { id: 'A1' }], ['last(reads.wells.wells).id', undefined],
    ['true and false', false], ["'single' == \"single\"", true], ['(1 < 2) and (2 < 3)', true], ['-3 < 0', true]
  ])('%s', (text, expected) => expect(evalExpr(text, scope)).toEqual(expected));

  test('first and last as tests of a list position, by a key field', () => {
    const at = (well, text) => evalExpr(text, { ...scope, vars: { ...scope.vars, well } });
    expect(at('A1', 'first($well, reads.wells.wells, "id")')).toBe(true);
    expect(at('B2', 'first($well, reads.wells.wells, "id")')).toBe(false);
    expect(at('C3', 'last($well, reads.wells.wells, "id")')).toBe(true);
    expect(evalExpr('first($well, reads.nope, "id")', scope)).toBe(false);
  });

  test('an unresolved path is false as a condition and equal to null', () => {
    expect(evalCondition('reads.nope.x', scope)).toBe(false);
    expect(evalCondition('reads.nope.x == null', scope)).toBe(true);
    expect(evalCondition(undefined, scope)).toBe(true);
    expect(evalCondition(undefined, scope, false)).toBe(false);
    expect(evalCondition('$plate != null', scope)).toBe(true);
  });

  test('no JavaScript: anything that is not the grammar does not run', () => {
    for (const bad of ['alert(1)', 'constructor', '$a.constructor.constructor("x")()', 'window.location', '1 + 1', 'reads[0', '$', '"open']) {
      expect(evalExpr(bad, scope)).toBeUndefined();
      expect(checkExpression(bad)).not.toBeNull();
    }
    expect(evalExpr('$a.__proto__', { vars: { a: {} } })).toBeUndefined();
  });

  test('evalValue: an expression, a literal, text with ${}, and objects member by member', () => {
    expect(evalValue('$plate', scope)).toBe(5);
    expect(evalValue('reads.records.summary', scope)).toBe('ok');
    expect(evalValue('barcode', scope)).toBe('barcode');
    expect(evalValue(3, scope)).toBe(3);
    expect(evalValue(null, scope)).toBeNull();
    expect(evalValue('P${$plate}-${$drop}', scope)).toBe('P5-');
    expect(evalValue({ plate_id: '$plate', level: 3, list: ['$scope', 'x'] }, scope)).toEqual({ plate_id: 5, level: 3, list: ['mine', 'x'] });
    expect(interpolate('${$level.label}!', scope)).toBe('Three!');
  });
});
