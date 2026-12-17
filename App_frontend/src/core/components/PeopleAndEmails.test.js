/* eslint-disable testing-library/no-unnecessary-act, testing-library/no-wait-for-side-effects */
/* eslint-disable testing-library/no-node-access */
// ui.PeopleAndEmails (people with an account + typed e-mail addresses) and the ShareDialog options a module uses to
// share from its own page: candidateFilter, showGroups, inline and the message of an Error a module throws.
import React, { useState } from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import api from '../api/client';
import PeopleAndEmails, { readAddresses, isEmailAddress } from './PeopleAndEmails';
import ShareDialog from './ShareDialog';
import { names, clickChip } from './boxTesting';
import { __resetPageStateForTests } from '../pageState';
import { USER_DATA_KEY } from '../config/storageKeys';

jest.mock('../api/client', () => ({
    __esModule: true,
    default: { get: jest.fn(), put: jest.fn(), post: jest.fn(), delete: jest.fn() },
    getBaseURL: () => '/api', buildFileUrl: (p) => p, buildPublicAssetUrl: (p) => p
}));

const U = (id, first, last) => ({ id, username: `${first[0].toLowerCase()}${last.toLowerCase()}`, first_name: first, last_name: last, account_type: 'standard', label: `${first} ${last} (${first[0].toLowerCase()}${last.toLowerCase()})` });
const PEOPLE = [U(1, 'Ann', 'Adams'), U(2, 'Bob', 'Brown'), U(3, 'Cy', 'Clark')];
beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    localStorage.setItem(USER_DATA_KEY, JSON.stringify({ user: { id: 7 }, roles: [] }));
    __resetPageStateForTests();
    api.get.mockImplementation(async (url, { params = {} } = {}) => {
        if (url === '/page-state') return { data: { state: {} } };
        if (url === '/directory' && params.ids) return { data: { users: PEOPLE.filter((p) => String(params.ids).split(',').map(Number).includes(p.id)) } };
        if (url === '/directory') return { data: { users: PEOPLE, groups: [{ id: 2, label: 'Smith lab' }] } };
        return { data: [] };
    });
});

describe('address rules', () => {
    test('the same rule as the server: something@something.something', () => {
        for (const ok of ['a@b.org', 'first.last@uni.ac.uk', 'x+y@d.co']) expect(isEmailAddress(ok)).toBe(true);
        for (const bad of ['a', 'a@b', '@b.org', 'a b@c.org', 'a@b.org,', '<a@b.org>', '', null]) expect(isEmailAddress(bad)).toBe(false);
        expect(isEmailAddress(`${'a'.repeat(250)}@b.org`)).toBe(false);
    });
    test('a list is split on spaces, commas and semicolons; duplicates once; capitals ignored', () => {
        expect(readAddresses('a@b.org, c@d.org; A@B.org  nope x@y.io', ['x@Y.io'])).toEqual({ valid: ['a@b.org', 'c@d.org'], invalid: ['nope'] });
    });
});

describe('PeopleAndEmails', () => {
    function Host({ start = { userIds: [], emails: [] }, spy }) {
        const [value, setValue] = useState(start);
        return <PeopleAndEmails value={value} onChange={(v) => { spy(v); setValue(v); }} />;
    }

    test('people from the picker and typed addresses make one value { userIds, emails }', async () => {
        const spy = jest.fn();
        render(<Host spy={spy} />);
        await waitFor(() => clickChip('Not chosen', 'Bob Brown (bbrown)'));
        await waitFor(() => expect(spy).toHaveBeenLastCalledWith({ userIds: [2], emails: [] }));
        const box = screen.getByLabelText(/E-mail addresses/);
        fireEvent.change(box, { target: { value: 'guest@lab.org' } });
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(spy).toHaveBeenLastCalledWith({ userIds: [2], emails: ['guest@lab.org'] });
        expect(screen.getByLabelText('Remove guest@lab.org')).toBeInTheDocument();
        expect(box).toHaveValue('');
    });

    test('a text that is not an address stays in the box with a message and is not added', () => {
        const spy = jest.fn();
        render(<Host spy={spy} />);
        const box = screen.getByLabelText(/E-mail addresses/);
        fireEvent.change(box, { target: { value: 'not-an-address' } });
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(screen.getByRole('alert')).toHaveTextContent('"not-an-address" is not an e-mail address.');
        expect(box).toHaveValue('not-an-address');
        expect(spy).not.toHaveBeenCalled();
    });

    test('leaving the box adds what is typed; a pasted list adds each address; the same address is kept once', () => {
        const spy = jest.fn();
        render(<Host spy={spy} />);
        const box = screen.getByLabelText(/E-mail addresses/);
        fireEvent.change(box, { target: { value: 'a@b.org' } });
        fireEvent.blur(box);
        expect(spy).toHaveBeenLastCalledWith({ userIds: [], emails: ['a@b.org'] });
        fireEvent.paste(box, { clipboardData: { getData: () => 'c@d.org, A@B.org; e@f.org' } });
        expect(spy).toHaveBeenLastCalledWith({ userIds: [], emails: ['a@b.org', 'c@d.org', 'e@f.org'] });
    });

    test('an address is removed with its ×, and a person with theirs', async () => {
        const spy = jest.fn();
        render(<Host spy={spy} start={{ userIds: [1], emails: ['a@b.org', 'c@d.org'] }} />);
        fireEvent.click(screen.getByLabelText('Remove a@b.org'));
        expect(spy).toHaveBeenLastCalledWith({ userIds: [1], emails: ['c@d.org'] });
        await waitFor(() => clickChip('People with an account', 'Ann Adams (aadams)'));
        expect(spy).toHaveBeenLastCalledWith({ userIds: [], emails: ['c@d.org'] });
    });

    test('at most 20 addresses', () => {
        const spy = jest.fn();
        const many = Array.from({ length: 20 }, (_, i) => `p${i}@x.org`);
        render(<Host spy={spy} start={{ userIds: [], emails: many }} />);
        expect(screen.getByLabelText(/E-mail addresses/)).toBeDisabled();
    });

    test('without value it keeps its own choice, and remembers it per user with rememberAs', () => {
        const { unmount } = render(<PeopleAndEmails rememberAs="mod.page.told" />);
        const box = screen.getByLabelText(/E-mail addresses/);
        fireEvent.change(box, { target: { value: 'a@b.org' } });
        fireEvent.keyDown(box, { key: ',' });
        expect(screen.getByLabelText('Remove a@b.org')).toBeInTheDocument();
        unmount();
        render(<PeopleAndEmails rememberAs="mod.page.told" />);
        expect(screen.getByLabelText('Remove a@b.org')).toBeInTheDocument();
    });
});

describe('ShareDialog for a module\'s own page', () => {
    const grants = [{ type: 'user', id: 9, label: 'Existing Person (eperson)', level: 'read' }];
    const base = { loadGrants: async () => grants, onRevoke: jest.fn(), onClose: () => {} };

    const offered = () => names('Not shared with');
    const ready = () => waitFor(() => expect(offered().length).toBeGreaterThan(0));

    test('candidateFilter limits who is offered; people already shared with stay listed', async () => {
        render(<ShareDialog {...base} onGrant={jest.fn()} candidateFilter={(type, c) => type === 'user' && c.id === 2} />);
        await ready();
        expect(offered()).toEqual(['Bob Brown (bbrown)']);
        expect(names('Read')).toEqual(['Existing Person (eperson)']);                 // the first level is the big box
        expect(names('Write')).toEqual([]);
    });

    test('showGroups={false} offers no groups', async () => {
        render(<ShareDialog {...base} onGrant={jest.fn()} showGroups={false} />);
        await ready();
        expect(offered()).toContain('Ann Adams (aadams)');
        expect(offered()).not.toContain('Smith lab');
    });

    test('inline is a panel in the page: no overlay dialog, no close button', async () => {
        render(<ShareDialog {...base} onGrant={jest.fn()} inline title="Share P-1" />);
        await ready();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByLabelText('Close')).toBeNull();
        expect(screen.getByRole('group', { name: 'Share P-1' })).toBeInTheDocument();
    });

    test('the message of an Error the module throws is shown, a failed request shows the server\'s, anything else the fallback', async () => {
        const onGrant = jest.fn().mockRejectedValueOnce(new Error('cryoSPARC has no account for this person')).mockRejectedValueOnce({ response: { data: { error: 'Server said no' } } }).mockRejectedValueOnce({});
        render(<ShareDialog {...base} onGrant={onGrant} />);
        const add = async () => { await ready(); await act(async () => {}); clickChip('Not shared with', 'Ann Adams'); };
        await add();
        expect(await screen.findByRole('alert')).toHaveTextContent('cryoSPARC has no account for this person');
        await add();
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Server said no'));
        await add();
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The change was not saved.'));
    });

    test('the people are picked for e-mail: the directory is asked for every account with an address (no-login contacts too)', async () => {
        render(<PeopleAndEmails value={{ userIds: [], emails: [] }} onChange={() => {}} />);
        await waitFor(() => expect(names('Not chosen').length).toBeGreaterThan(0));
        expect(api.get).toHaveBeenCalledWith('/directory', { params: expect.objectContaining({ forMail: 1, type: 'users' }) });
    });
});
