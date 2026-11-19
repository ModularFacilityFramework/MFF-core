import { sortByLabel } from './moduleSlots';

describe('sortByLabel', () => {
    test('alphabetical by displayed label, case-insensitive, leading emoji ignored, input untouched', () => {
        const input = [{ label: 'Users & Groups' }, { label: 'slurm' }, { label: 'Setup' }, { label: '🧪 Crystal' }, { label: 'Support' }, { label: 'ABCFold' }];
        const out = sortByLabel(input).map((e) => e.label);
        expect(out).toEqual(['ABCFold', '🧪 Crystal', 'Setup', 'slurm', 'Support', 'Users & Groups']);
        expect(input[0].label).toBe('Users & Groups');
    });
    test('missing labels do not throw', () => {
        expect(sortByLabel([{ label: 'B' }, {}, { label: 'A' }]).map((e) => e.label)).toEqual([undefined, 'A', 'B']);
    });
});
