// A link to a module's page opened while signed out (an old address redirected here) must still be the page shown
// after signing in: the login page is given the whole address, even before the module list has arrived.
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import App from './App';

jest.mock('./LoginPage.js', () => () => {
    const { useLocation } = require('react-router-dom');
    const { state } = useLocation();
    return <div data-testid="from">{state?.from ? `${state.from.pathname}${state.from.search}${state.from.hash}` : 'nothing'}</div>;
});
jest.mock('./moduleLoader', () => ({ loadModules: () => {} }));
jest.mock('./config/appConfig', () => ({ getConfig: async () => ({}), getConfigSync: () => ({}) }));
jest.mock('./config/modules', () => ({
    getModules: () => new Promise(() => {}),   // not arrived yet: the module's route does not exist
    getModulesSync: () => [], getModulesStatus: () => ({ unreachable: false }), resetModules: () => {},
    onModulesChanged: () => () => {}, onModulesReset: () => () => {}, onModulesStatusChanged: () => () => {}
}));
jest.mock('./components/UpdateNotice', () => () => null);

beforeEach(() => localStorage.clear());

test.each(['/help?wiki=SLURM#queues', '/dashboard?tab=users'])('signed out at %s: login is told to come back there', async (address) => {
    window.history.pushState({}, '', address);
    render(<App />);
    expect(await screen.findByTestId('from')).toHaveTextContent(address);
});
