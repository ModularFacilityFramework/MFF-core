// Users → Blocked user names: the facility's own names to refuse at registration, when an account is created and at
// approval, on top of the server's system accounts (which are always refused). Developers and administrators.
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { formatDate } from '../dates';
import { usePageState } from '../hooks/usePageState';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { HelpTip } from '../userHelp/HelpIcon';

const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)' };
const serverMessage = (err, fallback) => (err && err.response && err.response.data && err.response.data.message) || fallback;
export const COLUMNS = {
    name: { value: (n) => n.username, type: 'text' },
    by: { value: (n) => n.added_by_username, type: 'text' },
    added: { value: (n) => n.added_at, type: 'date' }
};

// onChanged: the list changed (what the approval screens show may have too).
export default function BlockedUserNames({ onChanged }) {
    const [open, setOpen] = usePageState('core.users.blockedNamesOpen', false);
    const [draft, setDraft] = usePageState('core.users.blockedNamesDraft', '');
    const [names, setNames] = useState(null);
    const [error, setError] = useState('');
    const table = useSortedRows(names || [], COLUMNS, { rememberAs: 'core.users.blockedNamesTable' });
    const shown = open === true;

    const load = useCallback(async () => {
        try {
            const res = await api.get('/users/blocked-names', { cache: false });
            setNames((res && res.data && res.data.names) || []);
        } catch (err) {
            setError(serverMessage(err, 'Could not load the blocked names.'));
        }
    }, []);
    useEffect(() => { if (shown) load(); }, [shown, load]);

    const change = async (request, fallback) => {
        setError('');
        try {
            await request();
            await load();
            if (onChanged) onChanged();
            return true;
        } catch (err) {
            setError(serverMessage(err, fallback));
            return false;
        }
    };
    const add = async (e) => {
        e.preventDefault();
        if (!String(draft).trim()) return;
        if (await change(() => api.post('/users/blocked-names', { username: draft }), 'Could not block the name.')) setDraft('');
    };
    const remove = (name) => change(() => api.delete(`/users/blocked-names/${encodeURIComponent(name)}`), 'Could not remove the name.');

    return (
        <div style={{ marginTop: '30px' }}>
            <button type="button" onClick={() => setOpen(!shown)} aria-expanded={shown} style={{ background: 'none', border: 'none', padding: 0, fontSize: '16px', fontWeight: 'bold', cursor: 'pointer' }}>
                {shown ? '▾' : '▸'} Blocked user names
            </button>
            {shown && (
                <div style={{ marginTop: '8px' }}>
                    <p style={{ color: 'var(--ink-muted)' }}>
                        The server&apos;s system accounts are always refused. Add other user names that nobody may register or be approved with.
                        Accounts that already exist are not changed.
                    </p>
                    {error && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '8px' }}>{error}</div>}
                    <form onSubmit={add} style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
                        <HelpTip module="core" tab="users" tipKey="blocked-name">Name to block</HelpTip>
                        <input aria-label="Name to block" value={draft} maxLength={50} onChange={(e) => { setError(''); setDraft(e.target.value); }} style={{ padding: '6px' }} />
                        <button type="submit" disabled={!String(draft).trim()} style={{ padding: '6px 14px' }}>Block this name</button>
                    </form>
                    {names && (names.length === 0 ? <p>No names added.</p> : (
                        <table style={{ borderCollapse: 'collapse', minWidth: '420px' }}>
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="name" style={cell}>User name</SortHeader>
                                    <SortHeader table={table} column="by" style={cell}>Added by</SortHeader>
                                    <SortHeader table={table} column="added" style={cell}>Added</SortHeader>
                                    <th style={cell}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((n) => (
                                    <tr key={n.username}>
                                        <td style={cell}>{n.username}</td>
                                        <td style={cell}>{n.added_by_username || ''}</td>
                                        <td style={cell}>{formatDate(n.added_at)}</td>
                                        <td style={cell}>
                                            <button type="button" aria-label={`Remove ${n.username}`} onClick={() => remove(n.username)}>Remove</button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ))}
                </div>
            )}
        </div>
    );
}
