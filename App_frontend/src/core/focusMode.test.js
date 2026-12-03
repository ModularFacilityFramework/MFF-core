// Focus mode's pure rules (focusMode.js): which key does what, and which page is the open one.
import { focusKeyAction, isTypingTarget, currentPageOptions } from './focusMode';

const key = (k, over = {}) => ({ key: k, target: document.body, defaultPrevented: false, ...over });

describe('keys', () => {
    test('F toggles on a page that offers Focus, when nobody is typing', () => {
        expect(focusKeyAction(key('f'), { focusable: true, focused: false })).toBe('toggle');
        expect(focusKeyAction(key('F'), { focusable: true, focused: true })).toBe('toggle');
    });
    test('F does nothing on a page without Focus', () => {
        expect(focusKeyAction(key('f'), { focusable: false, focused: false })).toBeNull();
    });
    test('F does nothing while a field has the focus, or with a modifier key', () => {
        for (const tag of ['input', 'textarea', 'select']) {
            expect(focusKeyAction(key('f', { target: document.createElement(tag) }), { focusable: true, focused: false })).toBeNull();
        }
        const editable = document.createElement('div');
        editable.setAttribute('contenteditable', 'true');
        expect(isTypingTarget(editable)).toBe(true);
        expect(focusKeyAction(key('f', { ctrlKey: true }), { focusable: true, focused: false })).toBeNull();
        expect(focusKeyAction(key('f', { metaKey: true }), { focusable: true, focused: false })).toBeNull();
        expect(focusKeyAction(key('f', { altKey: true }), { focusable: true, focused: false })).toBeNull();
    });
    test('Esc leaves Focus mode, also from a field, and does nothing when it is off', () => {
        expect(focusKeyAction(key('Escape'), { focusable: true, focused: true })).toBe('exit');
        expect(focusKeyAction(key('Escape', { target: document.createElement('input') }), { focusable: true, focused: true })).toBe('exit');
        expect(focusKeyAction(key('Escape'), { focusable: true, focused: false })).toBeNull();
    });
    test('a key another handler already used is left alone', () => {
        expect(focusKeyAction(key('f', { defaultPrevented: true }), { focusable: true, focused: false })).toBeNull();
    });
});

describe('the open page', () => {
    const dashboardTabs = [
        { moduleId: 'moorhen', key: 'moorhen', label: 'Moorhen tab', viewer: true },
        { moduleId: 'cryoem', key: 'cryoem', label: 'cryoEM tab', focus: true },
        { moduleId: 'plain', key: 'plain', label: 'Plain' }
    ];
    const menuPages = [{ moduleId: 'ccp4i2', path: '/ccp4i2', label: 'CCP4i2 page', viewer: true }];
    const activeModules = [{ id: 'moorhen', label: 'Moorhen' }, { id: 'cryoem', label: 'cryoEM' }];
    const at = (pathname, tabKey) => currentPageOptions({ pathname, tabKey, dashboardTabs, menuPages, activeModules });

    test('a viewer tab: Focus and viewer, named by its module', () => {
        expect(at('/dashboard', 'moorhen')).toEqual({ moduleId: 'moorhen', label: 'Moorhen', focus: true, viewer: true });
    });
    test('focus: true alone is not a viewer', () => {
        expect(at('/dashboard', 'cryoem')).toMatchObject({ focus: true, viewer: false });
    });
    test('a tab that asks for nothing is not focusable', () => {
        expect(at('/dashboard', 'plain')).toMatchObject({ focus: false, viewer: false });
    });
    test('a menu page is found by its path; a core page or an unknown tab is no module page', () => {
        expect(at('/ccp4i2')).toMatchObject({ moduleId: 'ccp4i2', focus: true, viewer: true, label: 'ccp4i2' });
        expect(at('/search')).toBeNull();
        expect(at('/dashboard', 'setup')).toBeNull();
    });
});
