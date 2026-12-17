import React from 'react';
import { TYPE_ICON, LOCK_ICON } from './types';

// Always-visible, read-only "who has access" strip - no click needed to see the current
// state (unlike the old per-page/per-module text summaries that only appeared once you
// opened the editor). Used in all four places access is referenced: Modules tab, Access
// tab's module panel, its Pages table, and Core's own page table.
//
// `granted` is the same {roles, groups, users} shape getGranted()/getGrantedPage() (or
// Core's own GET /:id/access) return - arrays of {id?, name}. Any of the three may be
// omitted (Core pages have no groups/users).

const chipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '4px',
    padding: '2px 8px', margin: '2px 3px 2px 0', borderRadius: '10px',
    backgroundColor: 'var(--surface-alt)', color: 'var(--ink-muted)', fontSize: '12px'
};

const lockedChipStyle = { ...chipStyle, backgroundColor: 'var(--line)', color: 'var(--ink-muted)' };

export default function AccessSummary({ granted, lockedRoles = [], emptyLabel = '🌐 Open to everyone' }) {
    // a page grant of level "none" gives nothing; "read" is said, "write" is what a plain grant means
    const has = (list) => (list || []).filter((item) => item.level !== 'none')
        .map((item) => (item.level === 'read' ? { ...item, name: `${item.name} (read only)` } : item));
    const roles = has((granted?.roles || []).filter((r) => !lockedRoles.includes(r.name)));
    const groups = has(granted?.groups);
    const users = has(granted?.users);
    const hasGrants = roles.length > 0 || groups.length > 0 || users.length > 0;

    return (
        <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center' }}>
            {lockedRoles.map((name) => (
                <span key={`locked:${name}`} style={lockedChipStyle} title="Always has access - this cannot be changed">
                    {LOCK_ICON} {name}
                </span>
            ))}
            {!hasGrants && <span style={{ fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic' }}>{emptyLabel}</span>}
            {roles.map((r) => (
                <span key={`role:${r.name}`} style={chipStyle}>{TYPE_ICON.role} {r.name}</span>
            ))}
            {groups.map((g) => (
                <span key={`group:${g.id ?? g.name}`} style={chipStyle}>{TYPE_ICON.group} {g.name}</span>
            ))}
            {[...users].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base', numeric: true })).map((u) => (
                <span key={`user:${u.id ?? u.name}`} style={chipStyle}>{TYPE_ICON.user} {u.name}</span>
            ))}
        </span>
    );
}

const noteStyle = { fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic' };
const NOBODY_ELSE = {
    write: '🌐 Everyone with module access',
    read: '👁 Everyone with module access can look',
    none: '🔒 Developer/administrator only - grant a role to open it'
};
const AND_THE_REST = { write: 'and everyone else with the module', read: 'and everyone else with the module can look' };

// One page of a module: who is named on it, and what everyone else with the module has (`everyone`: none/read/write).
export function PageAccessSummary({ granted, lockedRoles = [], everyone = 'none' }) {
    const named = ['roles', 'groups', 'users'].some((kind) => (granted?.[kind] || [])
        .some((item) => item.level !== 'none' && !lockedRoles.includes(item.name)));
    return (
        <>
            <AccessSummary granted={granted} lockedRoles={lockedRoles} emptyLabel={NOBODY_ELSE[everyone]} />
            {named && AND_THE_REST[everyone] && <span style={{ ...noteStyle, marginLeft: '6px' }}>{AND_THE_REST[everyone]}</span>}
        </>
    );
}
