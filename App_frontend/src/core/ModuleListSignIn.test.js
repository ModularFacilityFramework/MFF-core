// A page reloaded after the access token expired showed every module (the signed-out list) until the next reload.
// The server now answers such a request 401; here the real API client and the real module list renew the token and
// ask again, and nothing that holds the list may show another user's (or the signed-out) list in the meantime.
import React from 'react';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import axios from 'axios';
import api from './api/client';
import { ACCESS_TOKEN_KEY, REFRESH_TOKEN_KEY } from './config/storageKeys';
import { getModules, getModulesSync, resetModules, onModulesReset, onModulesChanged } from './config/modules';
import { useModuleAccess } from './hooks/useModuleAccess';
import Layout from './components/Layout';

jest.mock('./config/appConfig', () => ({ getConfig: async () => ({ appName: 'App', bannerTitle: 'App' }), getConfigSync: () => ({}) }));
jest.mock('./context/AuthContext', () => ({
    useAuth: () => ({ realUserData: null, viewAs: null, viewAsReady: false, startViewAs: () => {}, stopViewAs: () => {} })
}));
jest.mock('./components/Sidebar.js', () => ({ activeModules }) => <div data-testid="sidebar">{(activeModules || []).map((m) => m.id).join(',')}</div>);
jest.mock('./components/AnnouncementBanner', () => () => null);

const ALL = [{ id: 'mine', pages: null }, { id: 'secret', pages: null }];   // what a request with no token gets
const MINE = [{ id: 'mine', pages: ['run'] }];

let asked;       // the Authorization header of every /modules request
let hold;        // while set, a signed-in /modules request waits for it
const originalAdapter = api.defaults.adapter;
const answer = (config, status, data) => {
    if (status === 200) return { data, status, statusText: 'OK', headers: {}, config };
    const err = new Error(`status ${status}`);
    err.config = config;
    err.response = { status, data, config, headers: {} };
    throw err;
};
beforeEach(() => {
    asked = [];
    hold = null;
    localStorage.clear();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    api.defaults.adapter = async (config) => {
        if (config.url !== '/modules') return answer(config, 200, config.url === '/page-access' ? { success: true, pages: [] } : []);
        const auth = config.headers.Authorization;
        asked.push(auth || 'none');
        if (!auth) return answer(config, 200, ALL);
        if (hold) await hold;
        return auth === 'Bearer NEW' ? answer(config, 200, MINE) : answer(config, 401, { error: 'Invalid or expired token' });
    };
    act(() => resetModules());
});
afterEach(() => {
    act(() => resetModules());
    api.defaults.adapter = originalAdapter;
    localStorage.clear();
    jest.restoreAllMocks();
});

const expiredSession = () => {
    localStorage.setItem(ACCESS_TOKEN_KEY, 'EXPIRED');
    localStorage.setItem(REFRESH_TOKEN_KEY, 'RT');
};

describe('reload with an expired access token', () => {
    test('the token is renewed first and the user\'s own list is returned', async () => {
        expiredSession();
        const refresh = jest.spyOn(axios, 'post').mockResolvedValue({ data: { accessToken: 'NEW', refreshToken: 'RT2' } });
        expect(await getModules()).toEqual(MINE);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(asked).toEqual(['Bearer EXPIRED', 'Bearer NEW']);
        expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe('NEW');
        expect(getModulesSync()).toEqual(MINE);
    });

    test('the token cannot be renewed: no list at all, the session is cleared', async () => {
        expiredSession();
        jest.spyOn(axios, 'post').mockRejectedValue(new Error('refresh refused'));
        const cleared = jest.fn();
        window.addEventListener('app:auth:cleared', cleared);
        await expect(getModules()).rejects.toThrow('refresh refused');
        window.removeEventListener('app:auth:cleared', cleared);
        expect(getModulesSync()).toEqual([]);
        expect(cleared).toHaveBeenCalled();
        expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
    });
});

describe('who is signed in changes', () => {
    test('a signed-out answer that arrives after sign-in is not handed to the page that asked for it', async () => {
        let release;
        const gate = new Promise((r) => { release = r; });
        const adapter = api.defaults.adapter;
        api.defaults.adapter = async (config) => {
            if (config.url === '/modules' && !config.headers.Authorization) await gate;
            return adapter(config);
        };
        const askedSignedOut = getModules();
        await act(async () => { await Promise.resolve(); });
        localStorage.setItem(ACCESS_TOKEN_KEY, 'NEW');
        act(() => resetModules());
        const askedSignedIn = getModules();
        release();
        expect(await askedSignedIn).toEqual(MINE);
        expect(await askedSignedOut).toEqual(MINE);
        expect(getModulesSync()).toEqual(MINE);
    });

    test('holders are told to drop their list before they are told to read the new one; a server coming back does not', () => {
        const events = [];
        const offReset = onModulesReset(() => events.push('reset'));
        const offChanged = onModulesChanged(() => events.push('changed'));
        act(() => resetModules());
        expect(events).toEqual(['reset', 'changed']);
        offReset();
        offChanged();
    });

    test('the app shell drops the signed-out list at sign-in, before the new list has arrived', async () => {
        render(<MemoryRouter><Layout userData={{ user: { id: 2 }, roles: [] }} onLogout={() => {}} /></MemoryRouter>);
        await waitFor(() => expect(screen.getByTestId('sidebar')).toHaveTextContent('mine,secret'));

        let release;
        hold = new Promise((r) => { release = r; });
        localStorage.setItem(ACCESS_TOKEN_KEY, 'NEW');
        act(() => resetModules());
        expect(screen.getByTestId('sidebar')).toBeEmptyDOMElement();

        await act(async () => { release(); });
        await waitFor(() => expect(screen.getByTestId('sidebar').textContent).toBe('mine'));
    });

    test('useModuleAccess goes back to "loading" at sign-in instead of keeping the old answer', async () => {
        function Probe() {
            const { loading, visible } = useModuleAccess('secret');
            return <div data-testid="probe">{`loading=${loading} visible=${visible}`}</div>;
        }
        render(<Probe />);
        await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('loading=false visible=true'));

        let release;
        hold = new Promise((r) => { release = r; });
        localStorage.setItem(ACCESS_TOKEN_KEY, 'NEW');
        act(() => resetModules());
        expect(screen.getByTestId('probe')).toHaveTextContent('loading=true visible=false');

        await act(async () => { release(); });
        await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('loading=false visible=false'));
    });
});
