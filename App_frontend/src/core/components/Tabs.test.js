// coreApi.ui.Tabs: the one tab bar (one font and size at every level, set by --menu-font-size).
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Tabs from './Tabs';

test('draws mff-tab buttons in a tablist; the chosen one is aria-selected; a click says which; hidden ones are left out', () => {
    const seen = [];
    render(<Tabs label="Plates" value="b" onChange={(k) => seen.push(k)}
        tabs={[{ key: 'a', label: 'Raw data' }, { key: 'b', label: 'Register plate', count: 3 }, { key: 'c', label: 'Secret', hidden: true }, { key: 'd', label: 'Off', disabled: true }]} />);
    const bar = screen.getByRole('tablist', { name: 'Plates' });
    expect(bar.className).toBe('mff-tabs');
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Raw data', 'Register plate (3)', 'Off']);
    expect(tabs.every((t) => t.className === 'mff-tab')).toBe(true);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(tabs[0]);
    fireEvent.click(tabs[2]);
    expect(seen).toEqual(['a']);
});

test('subtabs is the same bar with no tinted background', () => {
    render(<Tabs subtabs value="x" tabs={[{ key: 'x', label: 'One' }]} />);
    expect(screen.getByRole('tablist').className).toBe('mff-tabs mff-subtabs');
});
