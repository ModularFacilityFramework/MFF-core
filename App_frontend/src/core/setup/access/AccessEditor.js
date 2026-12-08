import React, { useEffect, useState } from 'react';
import { userOptionLabel, sortUsersByName } from '../../userOptions';
import api from '../../api/client';
import { TYPE_ICON, LOCK_ICON, levelLabel, startingLevel } from './types';

// Who may see/use one module, one page within it, or one Core page (Setup -> Preferences
// -> 🔐 Access). One "Has access" box and one "No access" box - roles, groups and users
// merged into each, tagged by a type icon, instead of three separate Roles/Groups/Users
// picker pairs. Click an item in "No access" to grant it, click one in "Has access" to
// remove it; both also support drag-and-drop between the two boxes. developer/administrator
// (+ SUPERUSER_ROLE) are pinned into "Has access" as locked chips - always granted by the
// backend (moduleAccessService.getLockedRoles()), not removable here.
//
// mode: 'module' | 'modulePage' | 'corePage' - picks the endpoint shape:
//   module     -> GET /modules-management/:moduleId/access, PATCH /modules-management/grants
//   modulePage -> GET /modules-management/:moduleId/pages/:pageKey/access, PATCH /modules-management/grants
//   corePage   -> GET /page-access/:corePageId/access, PATCH /page-access/:corePageId
//                 {allowed_roles, is_enabled} - roles only, no groups/users.
// A module or page save sends only what was changed here, never the whole list: what was changed in the meantime on
// Users & Groups -> Resources (or by someone else) stays. A page also has a level for each one named (change, look
// only where the module knows levels, or none) and one for "everyone else with the module".

// Access administration is developer/administrator tooling, not part of what a previewed ("view as") person sees:
// every request this editor makes - the grants, and the catalog of groups/users it picks from - goes out as the
// real developer, never as the viewed identity (who could not read /users or save anything).
const REAL = { __realToken: true };

const GREEN = '#28a745';
const RED = 'var(--danger)';

const chipStyle = (color) => ({
    display: 'inline-flex', alignItems: 'center', gap: '5px',
    padding: '4px 12px', margin: '3px 4px', borderRadius: '14px',
    backgroundColor: color, color: 'white', fontSize: '12px',
    border: 'none', cursor: 'grab', userSelect: 'none'
});

const lockedChipStyle = {
    display: 'inline-flex', alignItems: 'center', gap: '5px',
    padding: '4px 12px', margin: '3px 4px', borderRadius: '14px',
    backgroundColor: 'var(--line)', color: 'var(--ink-muted)', fontSize: '12px',
    border: 'none', cursor: 'default', userSelect: 'none'
};

function ChipArea({ title, color, items, onDropItem, onClickItem, emptyText, dragKind, lockedChips }) {
    const [over, setOver] = useState(false);
    return (
        <div
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const raw = e.dataTransfer.getData('text/plain');
                const [type, from, id] = raw.split(':');
                if (from && from !== dragKind) onDropItem(type, Number(id));
            }}
            style={{
                flex: 1, minWidth: '240px', minHeight: '44px', padding: '8px',
                border: `1px ${over ? 'solid' : 'dashed'} ${over ? color : 'var(--line)'}`,
                borderRadius: '4px', backgroundColor: over ? '#f3faf5' : 'var(--surface-alt)'
            }}
        >
            <div style={{ fontSize: '12px', fontWeight: 'bold', color: 'var(--ink-muted)', marginBottom: '4px' }}>{title}</div>
            {lockedChips}
            {items.length === 0 && !lockedChips && (
                <div style={{ fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic', padding: '4px' }}>{emptyText}</div>
            )}
            {items.map(item => (
                <span
                    key={`${item.type}:${item.id}`}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', `${item.type}:${dragKind}:${item.id}`)}
                    onClick={() => onClickItem(item.type, item.id)}
                    title={dragKind === 'granted' ? 'Click to remove (or drag to No access)' : 'Click to grant (or drag to Has access)'}
                    style={chipStyle(color)}
                >
                    {dragKind === 'available' ? '+ ' : ''}{TYPE_ICON[item.type]} {item.name}{dragKind === 'granted' ? ' ×' : ''}
                </span>
            ))}
        </div>
    );
}

// What is granted is read afresh each time the editor opens; the parent's list (AccessSummary) gets it back on save.
export default function AccessEditor({ mode, moduleId, moduleLabel, pageKey, pageLabel, openByDefault = false, adminPage = false, corePageId, corePageLabel, lockedRoles: lockedRolesProp, onClose, onSaved }) {
    const loadUrl = mode === 'corePage'
        ? `/page-access/${corePageId}/access`
        : mode === 'modulePage'
            ? `/modules-management/${moduleId}/pages/${pageKey}/access`
            : `/modules-management/${moduleId}/access`;
    const subjectName = mode === 'corePage' ? (corePageLabel || corePageId)
        : mode === 'modulePage' ? (pageLabel || pageKey)
            : (moduleLabel || moduleId);
    const scopeWord = mode === 'module' ? 'module' : 'page';

    const [allRoles, setAllRoles] = useState([]);
    const [allGroups, setAllGroups] = useState([]);
    const [allUsers, setAllUsers] = useState([]);
    const [lockedRoleNames, setLockedRoleNames] = useState([]);
    // who is named: { 'user:5': 'write' | 'read' | 'none', ... } - as it is now on screen, and as loaded
    const [named, setNamed] = useState({});
    const [loaded, setLoaded] = useState({});
    // a page's "everyone else with the module": '' = nothing stored
    const [others, setOthers] = useState('');
    const [loadedOthers, setLoadedOthers] = useState('');
    const [accessLevels, setAccessLevels] = useState(false);
    const [isEnabled, setIsEnabled] = useState(true);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                if (mode === 'corePage') {
                    const res = await api.get(loadUrl, REAL);
                    if (cancelled) return;
                    const data = res.data || {};
                    setAllRoles(data.allRoles || []);
                    setLockedRoleNames(data.lockedRoles || []);
                    setNamed(Object.fromEntries((data.roles || []).map(r => [`role:${Number(r.id)}`, 'write'])));
                    setIsEnabled(data.isEnabled !== false);
                    setAllGroups([]);
                    setAllUsers([]);
                } else {
                    const [access, groups, users] = await Promise.all([
                        api.get(loadUrl, REAL),
                        api.get('/groups', REAL),
                        api.get('/users', REAL)
                    ]);
                    if (cancelled) return;
                    const data = access.data || {};
                    const locked = lockedRolesProp || data.lockedRoles || [];
                    const currentlyGranted = { roles: (data.roles || []).filter(r => !locked.includes(r.name)), groups: data.groups || [], users: data.users || [] };
                    const groupList = Array.isArray(groups.data) ? groups.data : [];
                    const userList = Array.isArray(users.data) ? users.data : (users.data?.users || []);
                    setAllGroups(groupList.filter(g => !g.archived_at).map(g => ({ id: Number(g.id), name: g.group_name })));
                    setAllUsers(sortUsersByName(userList.filter(u => u.status === 'active'))
                        .map(u => ({ id: Number(u.id), name: userOptionLabel(u) })));
                    setAllRoles((data.allRoles || []).map(r => ({ id: Number(r.id), name: r.name })));
                    setLockedRoleNames(locked);
                    const asLoaded = Object.fromEntries(['role', 'group', 'user'].flatMap((type) => (
                        currentlyGranted[`${type}s`].map((item) => [`${type}:${Number(item.id)}`, item.level || 'write'])
                    )));
                    setNamed(asLoaded);
                    setLoaded(asLoaded);
                    const stored = (data.everyone && data.everyone.stored) || '';
                    setOthers(stored);
                    setLoadedOthers(stored);
                    setAccessLevels(!!data.accessLevels);
                }
            } catch (err) {
                if (!cancelled) setError(err.response?.data?.message || err.message || 'Failed to load access settings');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [mode, moduleId, pageKey, corePageId]);

    const everyone = [
        ...allRoles.filter(r => !lockedRoleNames.includes(r.name)).map(r => ({ type: 'role', id: r.id, name: r.name })),
        ...allGroups.map(g => ({ type: 'group', id: g.id, name: g.name })),
        ...allUsers.map(u => ({ type: 'user', id: u.id, name: u.name }))
    ];
    const keyOf = (item) => `${item.type}:${item.id}`;
    // a "none" is a refusal: it is listed under "No access"
    const grantedItems = everyone.filter(item => named[keyOf(item)] && named[keyOf(item)] !== 'none');
    const availableItems = everyone.filter(item => !grantedItems.includes(item));

    const grant = (type, id) => setNamed(prev => {
        const key = `${type}:${id}`;
        if (prev[key] && prev[key] !== 'none') return prev;
        return { ...prev, [key]: loaded[key] && loaded[key] !== 'none' ? loaded[key] : 'write' };
    });
    const revoke = (type, id) => setNamed(prev => {
        const next = { ...prev };
        delete next[`${type}:${id}`];
        return next;
    });
    const setLevel = (key, level) => setNamed(prev => {
        const next = { ...prev };
        if (level) next[key] = level; else delete next[key];
        return next;
    });

    const lockedChips = lockedRoleNames.length > 0 && (
        <div>
            {lockedRoleNames.map(name => (
                <span key={`locked:${name}`} style={lockedChipStyle} title="Always has access - this cannot be changed">
                    {LOCK_ICON} {name}
                </span>
            ))}
        </div>
    );

    const save = async () => {
        setSaving(true);
        setError('');
        try {
            let res;
            if (mode === 'corePage') {
                const roleNames = grantedItems.map(r => r.name);
                res = await api.patch(`/page-access/${corePageId}`, {
                    allowed_roles: roleNames.length ? roleNames.join(',') : null,
                    is_enabled: isEnabled ? 1 : 0
                }, REAL);
            } else {
                const base = { moduleId, ...(mode === 'modulePage' ? { pageKey } : {}) };
                const change = (key, level) => {
                    const [subjectType, id] = key.split(':');
                    return { ...base, subjectType, subjectId: Number(id), level };
                };
                const changes = [
                    ...everyone.map(keyOf).filter((key) => named[key] && named[key] !== loaded[key]).map((key) => change(key, named[key])),
                    ...Object.keys(loaded).filter((key) => !named[key]).map((key) => change(key, null)),
                    ...(others !== loadedOthers ? [{ ...base, subjectType: 'everyone', level: others || null }] : [])
                ];
                res = changes.length
                    ? await api.patch('/modules-management/grants', { changes }, REAL)
                    : { data: { message: 'Nothing to change.' } };
            }
            // Hand the parent back exactly what was just saved - {id,name} objects, same
            // shape as its own summary state - so it can update its list state directly
            // instead of firing a second request to ask the server what it just wrote.
            const saved = (type) => grantedItems.filter(x => x.type === type)
                .map(x => ({ id: x.id, name: x.name, ...(named[keyOf(x)] === 'read' ? { level: 'read' } : {}) }));
            const savedGrant = { roles: saved('role'), groups: saved('group'), users: saved('user') };
            onSaved(res.data?.message || `${scopeWord === 'module' ? 'Module' : 'Page'} access saved.`, savedGrant);
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to save');
            setSaving(false);
        }
    };

    const restricted = Object.keys(named).length > 0;
    // what everyone else with the module gets on this page, as it would be after saving
    const unstored = restricted ? 'none' : startingLevel({ admin: adminPage, openByDefault, accessLevels });
    const rest = mode === 'modulePage' ? others || unstored : null;
    // nothing granted: a module, or a page nobody else gets, is closed to everyone but developer/administrator
    const lockedDefault = !restricted && (mode === 'module' || rest === 'none');
    const warns = restricted || lockedDefault || rest === 'read';

    let summary;
    if (mode === 'modulePage' && rest !== 'none') {
        if (restricted) {
            summary = `What is listed below has what is chosen for it (developer/administrator everything). Everyone else with the module: ${levelLabel(rest, accessLevels)}.`;
        } else if (rest === 'read') {
            summary = 'Everyone with the module can look at this page, not change it: nothing is granted for it specifically.';
        } else {
            summary = 'Open to everyone who already has access to this module: nothing is granted for this page specifically.';
        }
    } else if (restricted) {
        summary = `Restricted: only what's listed below (and developer/administrator) has access. Everyone else ${scopeWord === 'module' ? 'has no menu entry for it' : "can't open it"}.`;
    } else if (mode === 'corePage') {
        summary = 'Open to everyone: no role is listed for this page.';
    } else if (mode === 'module') {
        summary = 'Developer/administrator only: nothing is granted, so only developer/administrator can see this module. Grant roles, groups or users below to open it.';
    } else {
        summary = 'Locked: nothing is granted for this page, so only developer/administrator can open it. Grant a role, group or user below to open it to them.';
    }

    const levelOptions = (
        <>
            <option value="none">None</option>
            {accessLevels && <option value="read">Look only</option>}
            <option value="write">{levelLabel('write', accessLevels)}</option>
        </>
    );

    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '14px', marginTop: '10px', backgroundColor: 'var(--surface)' }}>
            <h4 style={{ marginTop: 0, marginBottom: '8px' }}>Access: {subjectName}</h4>

            {mode === 'corePage' && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px', cursor: 'pointer', fontSize: '13px' }}>
                    <input type="checkbox" checked={isEnabled} onChange={(e) => setIsEnabled(e.target.checked)} />
                    <span style={{ fontWeight: 'bold' }}>Page enabled</span>
                </label>
            )}

            {mode === 'corePage' && !isEnabled ? (
                <div style={{ fontSize: '13px', padding: '8px 10px', marginBottom: '14px', borderRadius: '4px', backgroundColor: '#f8d7da', color: '#842029' }}>
                    Disabled: only developer and administrator can open this page, until it's re-enabled above.
                </div>
            ) : (
                <div style={{
                    fontSize: '13px', padding: '8px 10px', marginBottom: '14px', borderRadius: '4px',
                    backgroundColor: warns ? '#fff3cd' : '#e8f5e9', color: warns ? '#856404' : '#2e7d32'
                }}>
                    {summary}
                </div>
            )}

            {loading ? (
                <div style={{ padding: '12px' }}>Loading...</div>
            ) : (
                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginBottom: '14px' }}>
                    <ChipArea
                        title="Has access" color={RED} dragKind="granted"
                        items={grantedItems} onClickItem={revoke} onDropItem={grant}
                        emptyText="None" lockedChips={lockedChips}
                    />
                    <ChipArea
                        title="No access" color={GREEN} dragKind="available"
                        items={availableItems} onClickItem={grant} onDropItem={revoke}
                        emptyText="Everyone is already granted"
                    />
                </div>
            )}

            {!loading && mode === 'modulePage' && (
                <div style={{ marginBottom: '14px', fontSize: '13px' }}>
                    {everyone.filter(item => named[keyOf(item)]).map(item => (
                        <label key={keyOf(item)} style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '4px' }}>
                            <span style={{ minWidth: '220px' }}>{TYPE_ICON[item.type]} {item.name}</span>
                            <select aria-label={`Level for ${item.name}`} value={named[keyOf(item)]} onChange={(e) => setLevel(keyOf(item), e.target.value)}>
                                {levelOptions}
                            </select>
                        </label>
                    ))}
                    <label style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '8px' }}>
                        <span style={{ minWidth: '220px', fontWeight: 'bold' }}>Everyone else with the module</span>
                        <select aria-label="Everyone else with the module" value={others} onChange={(e) => setOthers(e.target.value)}>
                            <option value="">Not set ({levelLabel(unstored, accessLevels)})</option>
                            {levelOptions}
                        </select>
                    </label>
                </div>
            )}

            {error && <div style={{ color: RED, fontSize: '13px', marginBottom: '10px' }}>{error}</div>}

            <div style={{ display: 'flex', gap: '8px', borderTop: '1px solid var(--line)', paddingTop: '12px' }}>
                <button
                    onClick={save}
                    disabled={loading || saving}
                    style={{ padding: '6px 16px', backgroundColor: 'var(--brand)', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                    {saving ? 'Saving...' : 'Save Changes'}
                </button>
                <button
                    onClick={onClose}
                    disabled={saving}
                    style={{ padding: '6px 16px', backgroundColor: 'var(--surface-alt)', color: 'var(--ink)', border: '1px solid var(--line)', borderRadius: '4px', cursor: 'pointer' }}
                >
                    Cancel
                </button>
            </div>
        </div>
    );
}
