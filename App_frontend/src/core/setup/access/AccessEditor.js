import React, { useEffect, useState } from 'react';
import { userOptionLabel, sortUsersByName } from '../../userOptions';
import api from '../../api/client';
import { TYPE_ICON, LOCK_ICON } from './types';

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
// A module or page save sends only what was added and taken away here, never the whole list: what was changed in the
// meantime on Users & Groups -> Resources (or by someone else) stays.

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
export default function AccessEditor({ mode, moduleId, moduleLabel, pageKey, pageLabel, openByDefault = false, corePageId, corePageLabel, lockedRoles: lockedRolesProp, onClose, onSaved }) {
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
    const [roleIds, setRoleIds] = useState([]);
    const [groupIds, setGroupIds] = useState([]);
    const [userIds, setUserIds] = useState([]);
    // as loaded: { 'user:5': 'write' | 'read', ... }
    const [loaded, setLoaded] = useState({});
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
                    setRoleIds((data.roles || []).map(r => Number(r.id)));
                    setIsEnabled(data.isEnabled !== false);
                    setAllGroups([]);
                    setAllUsers([]);
                    setGroupIds([]);
                    setUserIds([]);
                } else {
                    const [access, groups, users] = await Promise.all([
                        api.get(loadUrl, REAL),
                        api.get('/groups', REAL),
                        api.get('/users', REAL)
                    ]);
                    if (cancelled) return;
                    const data = access.data || {};
                    const locked = lockedRolesProp || data.lockedRoles || [];
                    // a page grant of level "none" is a refusal: it is listed under "No access"
                    const has = (list) => (list || []).filter((item) => item.level !== 'none');
                    const currentlyGranted = { roles: has(data.roles).filter(r => !locked.includes(r.name)), groups: has(data.groups), users: has(data.users) };
                    const groupList = Array.isArray(groups.data) ? groups.data : [];
                    const userList = Array.isArray(users.data) ? users.data : (users.data?.users || []);
                    setAllGroups(groupList.filter(g => !g.archived_at).map(g => ({ id: Number(g.id), name: g.group_name })));
                    setAllUsers(sortUsersByName(userList.filter(u => u.status === 'active'))
                        .map(u => ({ id: Number(u.id), name: userOptionLabel(u) })));
                    setAllRoles((data.allRoles || []).map(r => ({ id: Number(r.id), name: r.name })));
                    setLockedRoleNames(locked);
                    setRoleIds(currentlyGranted.roles.map(r => Number(r.id)));
                    setGroupIds(currentlyGranted.groups.map(g => Number(g.id)));
                    setUserIds(currentlyGranted.users.map(u => Number(u.id)));
                    setLoaded(Object.fromEntries(['role', 'group', 'user'].flatMap((type) => (
                        currentlyGranted[`${type}s`].map((item) => [`${type}:${Number(item.id)}`, item.level || 'write'])
                    ))));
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

    const grantedItems = [
        ...allRoles.filter(r => roleIds.includes(r.id)).map(r => ({ type: 'role', id: r.id, name: r.name })),
        ...allGroups.filter(g => groupIds.includes(g.id)).map(g => ({ type: 'group', id: g.id, name: g.name })),
        ...allUsers.filter(u => userIds.includes(u.id)).map(u => ({ type: 'user', id: u.id, name: u.name }))
    ];
    const availableItems = [
        ...allRoles.filter(r => !lockedRoleNames.includes(r.name) && !roleIds.includes(r.id)).map(r => ({ type: 'role', id: r.id, name: r.name })),
        ...allGroups.filter(g => !groupIds.includes(g.id)).map(g => ({ type: 'group', id: g.id, name: g.name })),
        ...allUsers.filter(u => !userIds.includes(u.id)).map(u => ({ type: 'user', id: u.id, name: u.name }))
    ];

    const setForType = (type) => (type === 'role' ? setRoleIds : type === 'group' ? setGroupIds : setUserIds);
    const grant = (type, id) => setForType(type)(prev => (prev.includes(id) ? prev : [...prev, id]));
    const revoke = (type, id) => setForType(type)(prev => prev.filter(x => x !== id));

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
                const roleNames = allRoles.filter(r => roleIds.includes(r.id)).map(r => r.name);
                res = await api.patch(`/page-access/${corePageId}`, {
                    allowed_roles: roleNames.length ? roleNames.join(',') : null,
                    is_enabled: isEnabled ? 1 : 0
                }, REAL);
            } else {
                const now = ['role', 'group', 'user'].flatMap((type) => (
                    (type === 'role' ? roleIds : type === 'group' ? groupIds : userIds).map((id) => `${type}:${id}`)
                ));
                const change = (key, level) => {
                    const [subjectType, id] = key.split(':');
                    return { moduleId, ...(mode === 'modulePage' ? { pageKey } : {}), subjectType, subjectId: Number(id), level };
                };
                const changes = [
                    ...now.filter((key) => !loaded[key]).map((key) => change(key, 'write')),
                    ...Object.keys(loaded).filter((key) => !now.includes(key)).map((key) => change(key, null))
                ];
                res = changes.length
                    ? await api.patch('/modules-management/grants', { changes }, REAL)
                    : { data: { message: 'Nothing to change.' } };
            }
            // Hand the parent back exactly what was just saved - {id,name} objects, same
            // shape as its own summary state - so it can update its list state directly
            // instead of firing a second request to ask the server what it just wrote.
            const saved = (type, all, ids) => all.filter(x => ids.includes(x.id))
                .map(x => (loaded[`${type}:${x.id}`] === 'read' ? { ...x, level: 'read' } : x));
            const savedGrant = {
                roles: saved('role', allRoles, roleIds),
                groups: saved('group', allGroups, groupIds),
                users: saved('user', allUsers, userIds)
            };
            onSaved(res.data?.message || `${scopeWord === 'module' ? 'Module' : 'Page'} access saved.`, savedGrant);
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to save');
            setSaving(false);
        }
    };

    const restricted = roleIds.length + groupIds.length + userIds.length > 0;
    // nothing granted: a module, or a page that is not openByDefault, is closed to everyone but developer/administrator
    const lockedDefault = !restricted && (mode === 'module' || (mode === 'modulePage' && !openByDefault));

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
                    backgroundColor: restricted || lockedDefault ? '#fff3cd' : '#e8f5e9', color: restricted || lockedDefault ? '#856404' : '#2e7d32'
                }}>
                    {restricted
                        ? `Restricted: only what's listed below (and developer/administrator) has access. Everyone else ${scopeWord === 'module' ? 'has no menu entry for it' : "can't open it"}.`
                        : mode === 'corePage'
                            ? 'Open to everyone: no role is listed for this page.'
                        : scopeWord === 'module'
                            ? 'Developer/administrator only: nothing is granted, so only developer/administrator can see this module. Grant roles, groups or users below to open it.'
                            : mode === 'modulePage' && !openByDefault
                                ? 'Locked: nothing is granted for this page, so only developer/administrator can open it. Grant a role, group or user below to open it to them.'
                                : 'Open to everyone who already has access to this module: nothing is granted for this page specifically.'}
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
