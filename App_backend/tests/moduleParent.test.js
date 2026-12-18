// A module that installs INTO another one (core's list in services/moduleParent.js; a manifest's "parent" decides nothing).
const { MODULE_PLACES, parentOf, manifestParentLine, parentProblem, withParent } = require('../src/core/services/moduleParent');
const { registerModule, getModules } = require('../src/core/services/moduleRegistry');

describe('where a module sits (core\'s one list)', () => {
    test('the places modules have, and the two added on 18/12/2026', () => {
        for (const id of ['scouteum', 'guidamx', 'crystaleye', 'ccp4i2', 'xchem', 'ccp4cloud']) expect(parentOf(id)).toBe('mx');
        for (const id of ['cremp', 'temcontrol', 'cryosparc']) expect(parentOf(id)).toBe('cryoem');
    });
    test('a module not in the list is on its own (also names like "toString")', () => {
        for (const id of ['slurm', 'mx', 'cryoem', 'toString', '__proto__']) expect(parentOf(id)).toBeNull();
    });
    test('one level only: no parent is itself a part, and no module is its own parent', () => {
        for (const [id, parent] of Object.entries(MODULE_PLACES)) {
            expect(parent).not.toBe(id);
            expect(parentOf(parent)).toBeNull();
        }
    });
    test('a manifest\'s own "parent" line decides nothing; it is only reported', () => {
        expect(manifestParentLine({})).toBeNull();
        expect(manifestParentLine({ parent: '' })).toBeNull();
        expect(manifestParentLine({ parent: 'science' })).toBe('science');
        expect(parentOf('slurm')).toBeNull();     // whatever slurm's manifest says
    });
    test('the registry carries it, null for a module on its own', () => {
        registerModule({ id: 'mx' });
        registerModule({ id: 'crystaleye', parent: parentOf('crystaleye') });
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
