// Setup -> Preferences: everything that is edited opens in a dialog over the page (Escape, the x and Cancel close it without
// saving, Save closes it, it is still open after a reload), and every long list has the search box above it.
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PreferencesTab from './PreferencesTab';
import { setPageState, __resetPageStateForTests } from '../pageState';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
    buildFileUrl: (p) => `/files/${p}`,
    buildPublicAssetUrl: (p) => `/public/${p}`,
    errorMessage: (e) => String(e)
}));
let mockMode = 'standard';
jest.mock('../config/appConfig', () => ({ getConfigSync: () => ({ apiBasePath: '/api', deploymentMode: mockMode }), getConfig: async () => ({}) }));
jest.mock('../config/modules', () => ({ getModules: async () => [], onModulesChanged: () => () => {}, onModulesReset: () => () => {}, getModulesSync: () => [], getModulesStatus: () => ({ unreachable: false }), onModulesStatusChanged: () => () => {} }));
jest.mock('../userHelp/HelpIcon', () => ({ HelpIcon: () => null, HelpTip: ({ children }) => children }));

const admin = { user: { id: 1 }, roles: [{ role: 'administrator' }] };
const LOCKED = ['developer', 'administrator'];
const page = (id, name, extra) => ({ id, page_key: name.toLowerCase(), page_name: name, parent_key: null, page_order: id, allowed_roles: null, is_enabled: 1, ...extra });
const PAGES = [page(1, 'Setup'), page(2, 'Tickets', { parent_key: 'setup' }), page(3, 'Reports'), page(4, 'Billing', { parent_key: 'reports' })];
const MODULES = [
    { id: 'desk', label: 'Desk', version: '1.0.0', requires: [], declaredPages: [{ key: 'inbox', label: 'Inbox' }, { key: 'archive', label: 'Archive' }] },
    { id: 'lab', label: 'Lab', version: '2.1.0', requires: ['desk'], declaredPages: [] }
];
const AVAILABLE = [
    { id: 'fleet', label: 'Fleet', repo: 'MFF-Module-FLEET', alreadyCloned: false, requires: [] },
    { id: 'slurm', label: 'SLURM', repo: 'MFF-Module-SLURM', alreadyCloned: false, requires: [] }
];

let mfa;
beforeEach(() => {
    jest.clearAllMocks(); localStorage.clear(); __resetPageStateForTests();
    mockMode = 'standard';
    mfa = { success: true, totp_enabled: false, recovery_codes_remaining: 0 };
    api.get.mockImplementation(async (url) => {
        if (url === '/page-access') return { data: { success: true, pages: PAGES, lockedRoles: LOCKED } };
        if (url === '/page-access/1/access') return { data: { allRoles: [{ id: 1, name: 'member' }], roles: [], lockedRoles: LOCKED, isEnabled: true } };
        if (url === '/modules-management/installed') return { data: { success: true, modules: MODULES } };
        if (url === '/modules-management/available') return { data: { available: AVAILABLE, skippedRepos: [] } };
        if (url === '/modules-management/access-summary') return { data: { success: true, summary: { lab: { roles: [{ id: 1, name: 'member' }] } }, lockedRoles: LOCKED } };
        if (url === '/modules-management/health') return { data: { modules: [] } };
        if (url === '/modules-management/job') return { data: { job: null } };
        if (url === '/modules-management/desk/pages') return { data: { success: true, pages: MODULES[0].declaredPages, summary: {}, everyone: {}, lockedRoles: LOCKED } };
        if (url === '/modules-management/desk/access') return { data: { allRoles: [], roles: [], groups: [], users: [], lockedRoles: LOCKED } };
        if (url === '/modules-management/desk/pages/inbox/access') return { data: { allRoles: [], roles: [], groups: [], users: [], lockedRoles: LOCKED } };
        if (url === '/auth/mfa/setup/status') return { data: mfa };
        if (url === '/groups') return { data: [] };
        if (url === '/users') return { data: { users: [] } };
        if (url === '/files') return { data: [] };
        return { data: {} };
    });
    api.patch.mockResolvedValue({ data: { success: true, message: 'Saved.' } });
});

const show = (tab, extra = {}) => {
    setPageState('core.preferences.tab', tab);
    Object.entries(extra).forEach(([k, v]) => setPageState(k, v));
    return render(<PreferencesTab userData={admin} accessiblePages={{}} />);
};

describe('Access tab, Core pages', () => {
    test('"Edit access" opens a dialog over the page; Cancel, x and Escape close it without saving', async () => {
        show('pageAccess');
        fireEvent.click(await screen.findByRole('button', { name: 'Edit access of Setup' }));
        let dialog = await screen.findByRole('dialog', { name: 'Edit access of Setup' });
        expect(await within(dialog).findByText('Access: Setup')).toBeInTheDocument();
        expect(screen.getAllByRole('row').length - within(dialog).queryAllByRole('row').length).toBe(1 + PAGES.length);   // nothing was added to the list
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Edit access of Setup' }));
        dialog = await screen.findByRole('dialog', { name: 'Edit access of Setup' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
        expect(screen.queryByRole('dialog')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Edit access of Setup' }));
        dialog = await screen.findByRole('dialog', { name: 'Edit access of Setup' });
        await within(dialog).findByText('Access: Setup');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(api.patch).not.toHaveBeenCalled();
    });

    test('Save changes sends the page and closes the dialog; the dialog is still open after a reload', async () => {
        const view = show('pageAccess');
        fireEvent.click(await screen.findByRole('button', { name: 'Edit access of Setup' }));
        await screen.findByRole('dialog', { name: 'Edit access of Setup' });
        view.unmount();
        render(<PreferencesTab userData={admin} accessiblePages={{}} />);
        const dialog = await screen.findByRole('dialog', { name: 'Edit access of Setup' });
        await within(dialog).findByText('Access: Setup');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/page-access/1', { allowed_roles: null, is_enabled: 1 }, expect.anything()));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    test('a page that is gone does not leave a dialog open', async () => {
        show('pageAccess', { 'core.preferences.corePageEditing': 99 });
        await screen.findByText('Setup', { selector: 'strong' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    test('the search box finds a page with the pages above and under it, says when nothing matches, and keeps its text', async () => {
        const view = show('pageAccess');
        const box = await screen.findByRole('searchbox', { name: 'Search pages' });
        fireEvent.change(box, { target: { value: 'billing' } });
        expect(screen.getByText('Billing', { selector: 'strong' })).toBeInTheDocument();
        expect(screen.getByText('Reports', { selector: 'strong' })).toBeInTheDocument();       // its parent stays, so it is in its place
        expect(screen.queryByText('Setup', { selector: 'strong' })).toBeNull();
        fireEvent.change(box, { target: { value: 'zzz' } });
        expect(screen.getByText('No page matches.')).toBeInTheDocument();
        view.unmount();
        render(<PreferencesTab userData={admin} accessiblePages={{}} />);
        expect((await screen.findByRole('searchbox', { name: 'Search pages' })).value).toBe('zzz');
    });
});

describe('Modules tab', () => {
    test('the installed modules and the modules to install each have a search box', async () => {
        show('modules');
        await screen.findByText('Fleet');
        const installed = screen.getByRole('searchbox', { name: 'Search installed modules' });
        fireEvent.change(installed, { target: { value: 'lab' } });
        expect(screen.getByText('2.1.0')).toBeInTheDocument();
        expect(screen.queryByText('1.0.0')).toBeNull();
        fireEvent.change(installed, { target: { value: 'member' } });                        // who has access is searched too
        expect(screen.getByText('2.1.0')).toBeInTheDocument();
        fireEvent.change(installed, { target: { value: 'zzz' } });
        expect(screen.getByText('No installed module matches.')).toBeInTheDocument();

        const toInstall = screen.getByRole('searchbox', { name: 'Search modules to install' });
        fireEvent.change(toInstall, { target: { value: 'slurm' } });
        expect(screen.getByText('SLURM')).toBeInTheDocument();
        expect(screen.queryByText('Fleet')).toBeNull();
        fireEvent.change(toInstall, { target: { value: 'zzz' } });
        expect(screen.getByText('No module to install matches.')).toBeInTheDocument();
    });

    test('a module\'s "Edit access" is a dialog: Escape closes it, Save changes sends and closes it', async () => {
        show('modules');
        fireEvent.click(await screen.findByRole('button', { name: 'Edit access of Desk' }));
        let dialog = await screen.findByRole('dialog', { name: 'Edit access of Desk' });
        await within(dialog).findByText('Access: Desk');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(api.patch).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Edit access of Desk' }));
        dialog = await screen.findByRole('dialog', { name: 'Edit access of Desk' });
        await within(dialog).findByText('Access: Desk');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
});

describe('Access tab, one module', () => {
    test('the module and each of its pages are edited in dialogs, and the pages have a search box', async () => {
        show('pageAccess', { 'core.preferences.accessModuleTab': 'desk' });
        fireEvent.click(await screen.findByRole('button', { name: 'Edit access of Desk' }));
        let dialog = await screen.findByRole('dialog', { name: 'Edit access of Desk' });
        await within(dialog).findByText('Access: Desk');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();

        await screen.findByText('Inbox', { selector: 'strong' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit access of Inbox' }));
        dialog = await screen.findByRole('dialog', { name: 'Edit access of Inbox' });
        await within(dialog).findByText('Access: Inbox');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();

        const box = screen.getByRole('searchbox', { name: 'Search pages' });
        fireEvent.change(box, { target: { value: 'arch' } });
        expect(screen.queryByText('Inbox', { selector: 'strong' })).toBeNull();
        expect(screen.getByText('Archive', { selector: 'strong' })).toBeInTheDocument();
        fireEvent.change(box, { target: { value: 'zzz' } });
        expect(screen.getByText('No page matches.')).toBeInTheDocument();
    });
});

describe('Testers tab (predetermined mode)', () => {
    test('"Add testers" opens a dialog: what is typed is kept, Cancel drops it, Generate sends it and closes it', async () => {
        mockMode = 'predetermined';
        api.get.mockImplementation(async (url) => (url === '/predetermined-testers/logins-status' ? { data: { enabled: true } } : { data: {} }));
        api.post.mockResolvedValue({ data: new Blob(['x']) });
        window.URL.createObjectURL = jest.fn(() => 'blob:x');
        window.URL.revokeObjectURL = jest.fn();
        const view = show('testers');
        fireEvent.click(await screen.findByRole('button', { name: 'Add testers' }));
        let dialog = screen.getByRole('dialog', { name: 'Add testers' });
        fireEvent.change(within(dialog).getByLabelText('Number of testers'), { target: { value: '25' } });
        view.unmount();
        render(<PreferencesTab userData={admin} accessiblePages={{}} />);
        dialog = await screen.findByRole('dialog', { name: 'Add testers' });
        expect(within(dialog).getByLabelText('Number of testers').value).toBe('25');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(api.post).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Add testers' }));
        dialog = screen.getByRole('dialog', { name: 'Add testers' });
        expect(within(dialog).getByLabelText('Number of testers').value).toBe('10');                 // the draft was dropped
        fireEvent.change(within(dialog).getByLabelText('Number of testers'), { target: { value: '0' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Generate & Download Excel' }));
        expect(within(dialog).getByRole('alert')).toHaveTextContent('Count must be a positive number.');
        fireEvent.change(within(dialog).getByLabelText('Number of testers'), { target: { value: '3' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Generate & Download Excel' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/predetermined-testers/generate', { count: 3, role: 'facility_user' }, { responseType: 'blob' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });
});

describe('Security tab', () => {
    test('setting up two-factor sign-in is a dialog: Cancel and Escape close it and keep nothing; the recovery codes are shown in one, closed with Done', async () => {
        api.post.mockImplementation(async (url) => {
            if (url === '/auth/mfa/setup/init') return { data: { success: true, qr: 'data:image/png;base64,AAA', secret: 'SECRET1' } };
            if (url === '/auth/mfa/setup/confirm') return { data: { success: true, recoveryCodes: ['aaaa-1111', 'bbbb-2222'] } };
            return { data: {} };
        });
        show('security');
        fireEvent.click(await screen.findByRole('button', { name: 'Set up MFA' }));
        let dialog = await screen.findByRole('dialog', { name: 'Scan QR Code' });
        fireEvent.change(within(dialog).getByLabelText('6-digit code'), { target: { value: '123' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.getByRole('button', { name: 'Set up MFA' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Set up MFA' }));
        dialog = await screen.findByRole('dialog', { name: 'Scan QR Code' });
        expect(within(dialog).getByLabelText('6-digit code').value).toBe('');
        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog')).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Set up MFA' }));
        dialog = await screen.findByRole('dialog', { name: 'Scan QR Code' });
        fireEvent.change(within(dialog).getByLabelText('6-digit code'), { target: { value: '654321' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Enable MFA' }));
        await waitFor(() => expect(api.post).toHaveBeenCalledWith('/auth/mfa/setup/confirm', { code: '654321' }));
        const codes = await screen.findByRole('dialog', { name: 'Save your recovery codes' });
        expect(within(codes).getByText('aaaa-1111')).toBeInTheDocument();
        expect(within(codes).queryByRole('button', { name: 'Close' })).toBeNull();                 // shown once: closed with Done
        fireEvent.click(within(codes).getByRole('button', { name: /Done/ }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});

describe('Appearance tab', () => {
    test('the pictures stay small beside their text', async () => {
        api.get.mockImplementation(async (url) => {
            if (url === '/user-preferences') return { data: {} };
            if (url === '/app-branding') return { data: { loginLogoPath: 'p/l.png', login_logo_file_id: 1 } };
            if (url === '/files') return { data: [] };
            return { data: {} };
        });
        show('appearance');
        const logo = await screen.findByAltText('Login Logo Preview');
        expect(logo.style.maxHeight).toBe('60px');
    });
});
