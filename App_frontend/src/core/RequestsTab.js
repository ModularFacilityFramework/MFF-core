import React, { useCallback, useEffect, useState } from 'react';
import { formatDateTime } from './dates';
import api from './api/client';
import Dialog from './components/Dialog';
import SearchBox from './components/SearchBox';
import UserPicker from './components/UserPicker';
import SortHeader from './tables/SortHeader';
import { useSortedRows } from './tables/useSortedRows';
import { useSearchedRows } from './tables/useSearchedRows';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';

// Support -> Requests: what people asked for with the "Request a feature or change" button, like the tickets: a state, notes
// and an assignee (staff set them), a search box and sort buttons. A user sees their own requests, an administrator or
// developer sees all. REQ-<id> in a commit message marks a request "Done - installed in production" by itself.
const STATE_LABEL = { open: 'Open', in_progress: 'In progress', declined: 'Declined', done: 'Done - installed in production' };
const SEARCH_FIELDS = ['code', 'text', 'pageTitle', 'pagePath', 'project', 'status', 'requestedBy', 'assignedTo', 'doneModule', 'doneVersion', 'createdAt'];
const COLUMNS = {
    code: (r) => r.id,
    text: (r) => r.text,
    page: (r) => r.pageTitle || r.pagePath,
    requestedBy: (r) => r.requestedBy,
    status: (r) => STATE_LABEL[r.status],
    assignedTo: (r) => r.assignedTo,
    createdAt: (r) => r.createdAt
};
const TABS = [['open', 'Open', (r) => r.status === 'open' || r.status === 'in_progress'], ['done', 'Done', (r) => r.status === 'done'], ['declined', 'Declined', (r) => r.status === 'declined']];
const said = (err, fallback) => err.response?.data?.message || fallback;
const doneLine = (r) => `Done - installed in production: ${r.doneModule}${r.doneVersion ? ` ${r.doneVersion}` : ''}, ${formatDateTime(r.doneAt)}`;

// One request: what was asked, where from, the notes; staff also set the state and the assignee.
function RequestDialog({ id, staff, onClose, onChanged }) {
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [note, setNote, clearNote] = usePageState(`core.requests.note:${id}`, '', (v) => typeof v === 'string');
    const load = useCallback(async () => {
        try { setData((await api.get(`/requests/${id}`)).data); setError(''); } catch (err) { setError(said(err, 'Could not load the request.')); }
    }, [id]);
    useEffect(() => { load(); }, [load]);
    const act = async (work) => {
        setError('');
        try { await work(); await load(); await onChanged(); } catch (err) { setError(said(err, 'That was not saved.')); }
    };
    const request = data && data.request;
    const close = () => { clearNote(); onClose(); };
    return (
        <Dialog title={request ? request.code : 'Request'} onClose={close} width={620}
            actions={(
                <>
                    <button type="button" className="mff-btn" onClick={close}>Close</button>
                    <button type="button" className="mff-btn mff-btn-primary" disabled={!note.trim()}
                        onClick={() => act(async () => { await api.post(`/requests/${id}/notes`, { note }); clearNote(); })}>Add note</button>
                </>
            )}>
            {error && <div className="mff-error" role="alert">{error}</div>}
            {request && (
                <>
                    <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{request.text}</p>
                    <div className="mff-meta">From <strong>{request.requestedBy}</strong>, {formatDateTime(request.createdAt)}</div>
                    <div className="mff-meta">Page: {request.pageTitle || '-'} ({request.pagePath || '-'}){request.project ? `, project ${request.project}` : ''}</div>
                    <div className="mff-meta">State: <strong>{STATE_LABEL[request.status]}</strong>{request.status === 'done' && ` (${doneLine(request)})`}</div>
                    {staff && (
                        <div className="mff-toolbar" style={{ marginTop: '8px' }}>
                            <label>State{' '}
                                <select className="mff-input" value={request.status === 'done' ? '' : request.status} disabled={request.status === 'done'}
                                    onChange={(e) => act(() => api.put(`/requests/${id}/status`, { status: e.target.value }))}>
                                    {request.status === 'done' && <option value="">Done</option>}
                                    <option value="open">Open</option>
                                    <option value="in_progress">In progress</option>
                                    <option value="declined">Declined</option>
                                </select>
                            </label>
                            <div style={{ width: '240px' }}>
                                <UserPicker value={request.assignedToId} placeholder="Assign to..."
                                    onChange={(userId) => act(() => api.put(`/requests/${id}/assign`, { userId: userId || null }))} />
                            </div>
                        </div>
                    )}
                    <h4 style={{ margin: '12px 0 4px' }}>Notes</h4>
                    {!data.notes.length && <span className="mff-meta">No note yet.</span>}
                    {data.notes.map((n) => (
                        <div key={n.id} style={{ margin: '0 0 6px' }}>
                            <div className="mff-meta">{n.by}, {formatDateTime(n.createdAt)}</div>
                            <div style={{ whiteSpace: 'pre-wrap' }}>{n.note}</div>
                        </div>
                    ))}
                    <label className="mff-label" htmlFor="request-note">Add a note</label>
                    <textarea id="request-note" className="mff-input mff-input-block" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
                </>
            )}
        </Dialog>
    );
}

export default function RequestsTab() {
    const [list, setList] = useState(null);
    const [staff, setStaff] = useState(false);
    const [error, setError] = useState('');
    const [tab, setTab] = usePageState('core.requests.tab', 'open', TABS.map(([key]) => key));
    const [openId, setOpenId] = usePageState('core.requests.open', null, (v) => v === null || typeof v === 'number');

    const load = useCallback(async () => {
        try {
            const res = await api.get('/requests');
            setList(res.data.requests || []);
            setStaff(!!res.data.staff);
            setError('');
        } catch (err) {
            setList((now) => now || []);
            setError(said(err, 'Could not load the requests.'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const inTab = (list || []).filter((TABS.find(([key]) => key === tab) || TABS[0])[2]);
    const search = useSearchedRows(inTab, { rememberAs: 'core.requests.list', fields: SEARCH_FIELDS });
    const table = useSortedRows(search.rows, COLUMNS, { rememberAs: 'core.requests.list' });

    if (list === null) return <div style={{ padding: '20px' }}>Loading requests…</div>;
    return (
        <div style={{ padding: '20px' }}>
            <h2 style={{ marginTop: 0 }}>Requests<HelpIcon module="core" page="requests" /></h2>
            <div className="mff-meta">{staff ? 'Every request.' : 'Your requests.'} Use "Request a feature or change", just before the help "?" of any page, to add one.</div>
            {error && <div className="mff-error" role="alert">{error}</div>}
            <div style={{ display: 'flex', margin: '12px 0', borderBottom: '1px solid var(--line)' }}>
                {TABS.map(([key, label, test]) => (
                    <button key={key} type="button" onClick={() => setTab(key)} style={{
                        padding: '10px 20px', border: 'none', cursor: 'pointer', fontSize: '14px',
                        backgroundColor: tab === key ? 'var(--surface-alt)' : 'transparent',
                        borderBottom: tab === key ? '2px solid var(--brand)' : 'none', fontWeight: tab === key ? 'bold' : 'normal'
                    }}>{label} ({list.filter(test).length})</button>
                ))}
            </div>
            {!inTab.length ? <span className="mff-meta">No request here.</span> : (
                <>
                    <SearchBox search={search} placeholder="Search requests" />
                    {!search.rows.length ? <span className="mff-meta">No request matches.</span> : (
                        <table className="mff-table">
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="code">Number</SortHeader>
                                    <SortHeader table={table} column="text">Request</SortHeader>
                                    <SortHeader table={table} column="page">Page</SortHeader>
                                    {staff && <SortHeader table={table} column="requestedBy">From</SortHeader>}
                                    <SortHeader table={table} column="status">State</SortHeader>
                                    {staff && <SortHeader table={table} column="assignedTo">Assigned to</SortHeader>}
                                    <SortHeader table={table} column="createdAt">Date</SortHeader>
                                    <th aria-label="Open"></th>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((r) => (
                                    <tr key={r.id}>
                                        <td>{r.code}</td>
                                        <td style={{ maxWidth: '360px', overflowWrap: 'anywhere' }}>{r.text.length > 140 ? `${r.text.slice(0, 140)}…` : r.text}</td>
                                        <td>{r.pageTitle || r.pagePath}{r.project ? ` (${r.project})` : ''}</td>
                                        {staff && <td>{r.requestedBy}</td>}
                                        <td>{STATE_LABEL[r.status]}{r.status === 'done' ? ` (${r.doneModule}${r.doneVersion ? ` ${r.doneVersion}` : ''}, ${formatDateTime(r.doneAt)})` : ''}</td>
                                        {staff && <td>{r.assignedTo || '-'}</td>}
                                        <td>{formatDateTime(r.createdAt)}</td>
                                        <td><button type="button" className="mff-btn mff-btn-small" aria-label={`Open ${r.code}`} onClick={() => setOpenId(r.id)}>Open{r.notes ? ` (${r.notes})` : ''}</button></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </>
            )}
            {openId !== null && list.some((r) => r.id === openId) && <RequestDialog key={openId} id={openId} staff={staff} onClose={() => setOpenId(null)} onChanged={load} />}
        </div>
    );
}
