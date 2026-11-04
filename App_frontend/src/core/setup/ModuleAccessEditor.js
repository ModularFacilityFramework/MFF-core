import React, { useEffect, useState } from 'react';
import api from '../api/client';

// Who may see/use one module (Setup -> Preferences -> Modules -> Access). Three lists, Roles,
// Groups and Users. In each, "Granted" (red chips, click x to remove) and "Available"
// (green chips, click to add). Chips can also be dragged between the two areas.
// Nothing granted = open to everyone; developers/administrators always have access.
// Enforced by the backend (services/moduleAccessService.js) - a user without access
// gets no sidebar entry, no dashboard tab and a 404 from the module's API.

const GREEN = '#28a745';
const RED = '#dc3545';

const chipStyle = (color) => ({
    display: 'inline-flex', alignItems: 'center', gap: '5px',
    padding: '4px 12px', margin: '3px 4px', borderRadius: '14px',
    backgroundColor: color, color: 'white', fontSize: '12px',
    border: 'none', cursor: 'grab', userSelect: 'none'
});

function ChipArea({ title, color, items, onDropItem, onClickItem, emptyText, dragKind, kind }) {
    const [over, setOver] = useState(false);
    return (
        <div
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                const raw = e.dataTransfer.getData('text/plain');
                const [k, from, id] = raw.split(':');
                if (k === kind && from !== dragKind) onDropItem(Number(id));
            }}
            style={{
                flex: 1, minWidth: '260px', minHeight: '56px', padding: '8px',
                border: `1px ${over ? 'solid' : 'dashed'} ${over ? color : '#ccc'}`,
                borderRadius: '4px', backgroundColor: over ? '#f3faf5' : '#f8f9fa'
            }}
        >
            <div style={{ fontSize: '12px', fontWeight: 'bold', color: '#555', marginBottom: '4px' }}>{title}</div>
            {items.length === 0 && <div style={{ fontSize: '12px', color: '#999', fontStyle: 'italic', padding: '4px' }}>{emptyText}</div>}
            {items.map(item => (
                <span
                    key={item.id}
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('text/plain', `${kind}:${dragKind}:${item.id}`)}
                    onClick={() => onClickItem(item.id)}
                    title={dragKind === 'granted' ? 'Click to remove (or drag to Available)' : 'Click to grant (or drag to Granted)'}
                    style={chipStyle(color)}
                >
                    {dragKind === 'available' ? '+ ' : ''}{item.name}{dragKind === 'granted' ? ' ×' : ''}
                </span>
            ))}
        </div>
    );
}

function Picker({ heading, kind, all, granted, onChange }) {
    const grantedSet = new Set(granted);
    const grantedItems = all.filter(i => grantedSet.has(i.id));
    const availableItems = all.filter(i => !grantedSet.has(i.id));
    const add = (id) => onChange([...granted, id]);
    const remove = (id) => onChange(granted.filter(g => g !== id));
    return (
        <div style={{ marginBottom: '16px' }}>
            <div style={{ fontWeight: 'bold', marginBottom: '6px' }}>{heading}</div>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                <ChipArea
                    title="Granted" color={RED} kind={kind} dragKind="granted"
                    items={grantedItems} onClickItem={remove} onDropItem={add}
                    emptyText="None"
                />
                <ChipArea
                    title="Available" color={GREEN} kind={kind} dragKind="available"
                    items={availableItems} onClickItem={add} onDropItem={remove}
                    emptyText="Everyone is already granted"
                />
            </div>
        </div>
    );
}

export default function ModuleAccessEditor({ moduleId, moduleLabel, onClose, onSaved }) {
    const [allGroups, setAllGroups] = useState([]);
    const [allUsers, setAllUsers] = useState([]);
    const [allRoles, setAllRoles] = useState([]);
    const [roleIds, setRoleIds] = useState([]);
    const [groupIds, setGroupIds] = useState([]);
    const [userIds, setUserIds] = useState([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const [access, groups, users] = await Promise.all([
                    api.get(`/modules-management/${moduleId}/access`),
                    api.get('/groups'),
                    api.get('/users')
                ]);
                if (cancelled) return;
                const groupList = Array.isArray(groups.data) ? groups.data : [];
                const userList = Array.isArray(users.data) ? users.data : (users.data?.users || []);
                setAllGroups(groupList.filter(g => !g.archived_at).map(g => ({ id: Number(g.id), name: g.group_name })));
                setAllUsers(userList
                    .filter(u => u.status === 'active')
                    .map(u => ({ id: Number(u.id), name: `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username })));
                setAllRoles((access.data?.allRoles || []).map(r => ({ id: Number(r.id), name: r.name })));
                setRoleIds((access.data?.roles || []).map(r => Number(r.id)));
                setGroupIds((access.data?.groups || []).map(g => Number(g.id)));
                setUserIds((access.data?.users || []).map(u => Number(u.id)));
            } catch (err) {
                if (!cancelled) setError(err.response?.data?.message || err.message || 'Failed to load access settings');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, [moduleId]);

    const save = async () => {
        setSaving(true);
        setError('');
        try {
            const res = await api.put(`/modules-management/${moduleId}/access`, { userIds, groupIds, roleIds });
            onSaved(res.data?.message || 'Module access saved.');
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to save');
            setSaving(false);
        }
    };

    const restricted = userIds.length + groupIds.length + roleIds.length > 0;

    return (
        <div style={{ border: '1px solid #ddd', borderRadius: '4px', padding: '16px', marginTop: '15px', backgroundColor: 'white' }}>
            <h4 style={{ marginTop: 0 }}>Access: {moduleLabel || moduleId}</h4>
            <div style={{
                fontSize: '13px', padding: '8px 10px', marginBottom: '14px', borderRadius: '4px',
                backgroundColor: restricted ? '#fff3cd' : '#e8f5e9', color: restricted ? '#856404' : '#2e7d32'
            }}>
                {restricted
                    ? 'Restricted: only the roles, groups and users granted below (and administrators/developers) see this module. Everyone else has no menu entry for it.'
                    : 'Open to everyone: nothing is granted, so every user sees this module. Grant a role, group or user to restrict it.'}
            </div>

            {loading ? (
                <div style={{ padding: '12px' }}>Loading...</div>
            ) : (
                <>
                    <Picker heading="Roles" kind="role" all={allRoles} granted={roleIds} onChange={setRoleIds} />
                    <Picker heading="Groups" kind="group" all={allGroups} granted={groupIds} onChange={setGroupIds} />
                    <Picker heading="Individual users" kind="user" all={allUsers} granted={userIds} onChange={setUserIds} />
                </>
            )}

            {error && <div style={{ color: RED, fontSize: '13px', marginBottom: '10px' }}>{error}</div>}

            <div style={{ display: 'flex', gap: '8px', borderTop: '1px solid #eee', paddingTop: '12px' }}>
                <button
                    onClick={save}
                    disabled={loading || saving}
                    style={{ padding: '6px 16px', backgroundColor: '#007bff', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                >
                    {saving ? 'Saving...' : 'Save Changes'}
                </button>
                <button
                    onClick={onClose}
                    disabled={saving}
                    style={{ padding: '6px 16px', backgroundColor: '#f8f9fa', color: '#333', border: '1px solid #ccc', borderRadius: '4px', cursor: 'pointer' }}
                >
                    Cancel
                </button>
            </div>
        </div>
    );
}
