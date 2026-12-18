// A module that installs INTO another one (core's list in services/moduleParent.js; a manifest's "parent" decides nothing).
const { MODULE_PLACES, parentOf, manifestParentLine } = require('../src/core/services/moduleParent');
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

describe('a place in the menu is never a dependency', () => {
    test('moduleParent no longer offers an install gate, a removal rule or an ordering', () => {
        const mod = require('../src/core/services/moduleParent');
        expect(Object.keys(mod).sort()).toEqual(['MODULE_PLACES', 'manifestParentLine', 'parentOf']);
    });
    test('the requirements of a manifest say nothing of its place', () => {
        const { requirementsFrom } = require('../src/core/services/moduleManifestFetcher');
        expect(requirementsFrom({ requires: ['slurm'] }, 'crystaleye')).toEqual({ requires: ['slurm'], error: null });
        expect(requirementsFrom({}, 'ccp4cloud')).toEqual({ requires: [], error: null });
    });
});
