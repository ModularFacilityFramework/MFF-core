import { isNavEntryActive, effectiveDashboardTab, setActiveDashboardTab, getActiveDashboardTab } from './dashboardTabState';

const dash = { key: 'dashboard', path: '/dashboard' };
const abc = { key: 'dashboard-tab-abcfold', tabKey: 'abcfold', path: '/dashboard' };
const slurm = { key: 'dashboard-tab-slurm', tabKey: 'slurm', path: '/dashboard' };
const bookings = { key: 'bookings', path: '/bookings' };
const shortcuts = ['abcfold', 'slurm'];

describe('isNavEntryActive', () => {
    test('only the shortcut whose own tab is shown is active, not every sidebarEntry module', () => {
        expect(isNavEntryActive(abc, '/dashboard', 'abcfold', shortcuts)).toBe(true);
        expect(isNavEntryActive(slurm, '/dashboard', 'abcfold', shortcuts)).toBe(false);
    });
    test('Dashboard is active only when no shortcut tab is the selected one', () => {
        expect(isNavEntryActive(dash, '/dashboard', 'abcfold', shortcuts)).toBe(false);
        expect(isNavEntryActive(dash, '/dashboard', 'setup', shortcuts)).toBe(true);
        expect(isNavEntryActive(dash, '/dashboard', null, shortcuts)).toBe(true);
        // a module tab without a sidebar button: Dashboard stays the one highlighted
        expect(isNavEntryActive(dash, '/dashboard', 'othermodule', shortcuts)).toBe(true);
    });
    test('off the dashboard nothing on it is active; a standalone page is active on its own path', () => {
        expect(isNavEntryActive(dash, '/bookings', 'abcfold', shortcuts)).toBe(false);
        expect(isNavEntryActive(abc, '/bookings', 'abcfold', shortcuts)).toBe(false);
        expect(isNavEntryActive(bookings, '/bookings', 'abcfold', shortcuts)).toBe(true);
        expect(isNavEntryActive(bookings, '/dashboard', 'abcfold', shortcuts)).toBe(false);
    });
    test('exactly one entry is blue for every state', () => {
        const entries = [dash, abc, slurm, bookings];
        for (const [path, tab] of [['/dashboard', 'abcfold'], ['/dashboard', 'slurm'], ['/dashboard', 'setup'], ['/bookings', 'abcfold']]) {
            expect(entries.filter((e) => isNavEntryActive(e, path, tab, shortcuts))).toHaveLength(1);
        }
    });
});

describe('effectiveDashboardTab', () => {
    test('a pending ?tab= wins over the tab currently shown', () => {
        expect(effectiveDashboardTab('?tab=slurm', 'abcfold')).toBe('slurm');
        expect(effectiveDashboardTab('', 'abcfold')).toBe('abcfold');
        expect(effectiveDashboardTab(undefined, null)).toBe(null);
    });
});

describe('shared state', () => {
    test('set/get', () => {
        setActiveDashboardTab('slurm');
        expect(getActiveDashboardTab()).toBe('slurm');
    });
});
