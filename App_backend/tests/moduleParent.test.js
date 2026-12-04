// A module that installs INTO another one (module.manifest.json "parent"): services/moduleParent.js.
const { normalizeParent, parentProblem, withParent } = require('../src/core/services/moduleParent');
const { registerModule, getModules } = require('../src/core/services/moduleRegistry');

describe('manifest "parent"', () => {
    test('none, or a module id', () => {
        expect(normalizeParent({}, 'crystaleye')).toBeNull();
        expect(normalizeParent({ parent: '' }, 'crystaleye')).toBeNull();
        expect(normalizeParent({ parent: null }, 'crystaleye')).toBeNull();
        expect(normalizeParent({ parent: 'mx' }, 'crystaleye')).toBe('mx');
    });
    test('anything else is refused, and so is a module naming itself', () => {
        for (const parent of [['mx'], 5, 'Mx', '../mx', 'a b']) expect(() => normalizeParent({ parent }, 'crystaleye')).toThrow(/"parent"/);
        expect(() => normalizeParent({ parent: 'mx' }, 'mx')).toThrow(/itself/);
    });
    test('the registry carries it, null for a module on its own', () => {
        registerModule({ id: 'mx' });
        registerModule({ id: 'crystaleye', parent: 'mx' });
        expect(getModules().map((m) => [m.id, m.parent])).toEqual([['mx', null], ['crystaleye', 'mx']]);
    });
});

describe('installing a part', () => {
    test('is refused by name while its parent is not installed', () => {
        expect(parentProblem('crystaleye', 'mx', [{ id: 'slurm' }])).toBe("'crystaleye' installs into the module 'mx', which is not installed. Install 'mx' first, then retry.");
        expect(parentProblem('crystaleye', 'mx', [{ id: 'mx', parent: null }])).toBeNull();
        expect(parentProblem('slurm', null, [])).toBeNull();
    });
    test('one level only: no part of a part, and a module with parts cannot become one', () => {
        expect(parentProblem('c', 'b', [{ id: 'a' }, { id: 'b', parent: 'a' }])).toMatch(/itself a part of 'a'/);
        expect(parentProblem('mx', 'science', [{ id: 'science' }, { id: 'crystaleye', parent: 'mx' }])).toMatch(/crystaleye.*are parts of it/);
    });
    test('the parent counts among what must be there first (install gate, order of Update all)', () => {
        expect(withParent(['slurm'], 'mx')).toEqual(['slurm', 'mx']);
        expect(withParent(['mx'], 'mx')).toEqual(['mx']);
        expect(withParent(undefined, null)).toEqual([]);
    });
});
