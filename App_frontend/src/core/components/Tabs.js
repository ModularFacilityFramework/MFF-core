import React from 'react';

// THE tab bar of MFF (coreApi.ui.Tabs): one font and size for every menu and tab at every level (the theme's --menu-font-size);
// the levels differ by the underline and the background only. The page's tabs, sub-tabs and inner tabs are all this.
//   <coreApi.ui.Tabs tabs={[{ key: 'raw', label: 'Raw data' }, { key: 'plates', label: 'Register plate', count: 3 }]}
//                    value={tab} onChange={setTab} />
//   <coreApi.ui.Tabs subtabs ... />                 a bar with no tinted background (a level below the page's tabs)
// tabs      [{ key, label, count?, title?, disabled?, hidden? }]  (hidden: left out, for a tab this person may not open)
// value     the key of the tab shown;  onChange(key)
// label     names the bar for screen readers (aria-label);  className: extra classes (spacing only)
// A tab is a button with role="tab" and aria-selected, in a role="tablist". Draw no tabs of your own and write no font size for
// one: a module that has its own tab CSS removes it and uses this.
export default function Tabs({ tabs, value, onChange, subtabs = false, label, className }) {
    return (
        <div className={['mff-tabs', subtabs ? 'mff-subtabs' : '', className].filter(Boolean).join(' ')} role="tablist" aria-label={label}>
            {(tabs || []).filter((t) => t && !t.hidden).map((t) => (
                <button key={t.key} type="button" role="tab" className="mff-tab" aria-selected={t.key === value}
                    disabled={t.disabled} title={t.title} onClick={() => onChange && onChange(t.key)}>
                    {t.label}{t.count !== undefined && t.count !== null ? ` (${t.count})` : ''}
                </button>
            ))}
        </div>
    );
}
