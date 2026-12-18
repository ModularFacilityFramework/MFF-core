// Users → Blocked user names: the facility's own names to refuse at registration, when an account is created and at
// approval, on top of the server's system accounts (which are always refused). Developers and administrators.
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { formatDate } from '../dates';
import { usePageState } from '../hooks/usePageState';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import SearchBox from '../components/SearchBox';
import Dialog from '../components/Dialog';
import { HelpTip } from '../userHelp/HelpIcon';

const serverMessage = (err, fallback) => (err && err.response && err.response.data && err.response.data.message) || fallback;
export const COLUMNS = {
    name: { value: (n) => n.username, type: 'text' },
    by: { value: (n) => n.added_by_username, type: 'text' },
    added: { value: (n) => n.added_at, type: 'date' }
};

// onChanged: the list changed (what the approval screens show may have too).
export default function BlockedUserNames({ onChanged }) {
    const [open, setOpen] = usePageState('core.users.blockedNamesOpen', false);
    // the "Block a name" dialog being open and the name typed in it are kept per user
    const [adding, setAdding] = usePageState('core.users.blockedNamesAdding', false);
    const [draft, setDraft] = usePageState('core.users.blockedNamesDraft', '');
    const [names, setNames] = useState(null);
    const [error, setError] = useState('');
    const search = useSearchedRows(names || [], { rememberAs: 'core.users.blockedNamesTable', fields: ['username', 'added_by_username', 'added_at'] });
    const table = useSortedRows(search.rows, COLUMNS, { rememberAs: 'core.users.blockedNamesTable' });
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
    const closeAdd = () => { setError(''); setDraft(''); setAdding(false); };
    const add = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        if (!String(draft).trim()) return;
        if (await change(() => api.post('/users/blocked-names', { username: draft }), 'Could not block the name.')) { setDraft(''); setAdding(false); }
    };
    const remove = (name) => change(() => api.delete(`/users/blocked-names/${encodeURIComponent(name)}`), 'Could not remove the name.');

    return (
        <div style={{ marginTop: '30px' }}>
            <button type="button" className="mff-btn-link" onClick={() => setOpen(!shown)} aria-expanded={shown} style={{ fontSize: '16px', fontWeight: 'bold' }}>
                {shown ? '▾' : '▸'} Blocked user names
            </button>
            {shown && (
                <div style={{ marginTop: '8px' }}>
                    <p className="mff-hint">
                        The server&apos;s system accounts are always refused. Add other user names that nobody may register or be approved with.
                        Accounts that already exist are not changed.
                    </p>
                    {error && !adding && <div role="alert" className="mff-error">{error}</div>}
                    <div className="mff-toolbar">
                        <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setError(''); setAdding(true); }}>Block a name</button>
                    </div>
                    {names && (names.length === 0 ? <p>No names added.</p> : (
                        <>
                            <SearchBox search={search} placeholder="Search blocked names" />
                            {search.rows.length === 0 ? <p>No blocked name matches.</p> : (
                                <table className="mff-table" style={{ minWidth: '420px', width: 'auto' }}>
                                    <thead>
                                        <tr>
                                            <SortHeader table={table} column="name">User name</SortHeader>
                                            <SortHeader table={table} column="by">Added by</SortHeader>
                                            <SortHeader table={table} column="added">Added</SortHeader>
                                            <th>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {table.rows.map((n) => (
                                            <tr key={n.username}>
                                                <td>{n.username}</td>
                                                <td>{n.added_by_username || ''}</td>
                                                <td>{formatDate(n.added_at)}</td>
                                                <td>
                                                    <button type="button" className="mff-btn mff-btn-small" aria-label={`Remove ${n.username}`} onClick={() => remove(n.username)}>Remove</button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                        </>
                    ))}
                </div>
            )}
            {shown && adding && (
                <Dialog
                    title="Block a name"
                    width={460}
                    onClose={closeAdd}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeAdd}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={add} disabled={!String(draft).trim()}>Block this name</button>
                        </>
                    )}
                >
                    <form onSubmit={add} className="mff-toolbar">
                        <HelpTip module="core" tab="users" tipKey="blocked-name">Name to block</HelpTip>
                        <input className="mff-input" aria-label="Name to block" value={draft} maxLength={50} autoFocus onChange={(e) => { setError(''); setDraft(e.target.value); }} />
                    </form>
                    {error && <div role="alert" className="mff-error">{error}</div>}
                </Dialog>
            )}
        </div>
    );
}
