// Support -> Feedback: sent to the facility team and kept (/api/feedback). Everyone sees what they sent under their
// own name; the support staff see all of it and answer it. An anonymous message is kept with no name at all.
// A message opens in a dialog over the list (the user's rule 4a): the staff write their answer there, Save closes it;
// Cancel, the x and Escape close it and drop the answer being written. The list has core's search box above it. The
// "Send feedback" tab is the page's own form for sending one message, not an add form over a list, and stays as it is.
import React, { useCallback, useEffect, useState } from 'react';
import api from './api/client';
import { formatDateTime } from './dates';
import { useRoles } from './hooks/useRoles';
import { usePageState } from './hooks/usePageState';
import { useSortedRows } from './tables/useSortedRows';
import { useSearchedRows } from './tables/useSearchedRows';
import Dialog from './components/Dialog';
import SearchBox from './components/SearchBox';
import { SortHeader } from './tables/SortHeader';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';
import { cell, errorBox, field, labelStyle, noticeBox, primary, serverMessage } from './components/plainStyles';

export const TYPES = { suggestion: 'Suggestion', complaint: 'Complaint', compliment: 'Compliment' };
export const CATEGORIES = { general: 'General', equipment: 'Equipment', booking: 'Booking System', staff: 'Staff', training: 'Training', facilities: 'Facilities' };
export const STATUSES = { submitted: 'Submitted', under_review: 'Under review', planned: 'Planned', acknowledged: 'Acknowledged', resolved: 'Resolved' };

const EMPTY = { type: 'suggestion', category: 'general', title: '', description: '', rating: 5, anonymous: false };
const stars = (n) => '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
const options = (list) => Object.entries(list).map(([value, label]) => <option key={value} value={value}>{label}</option>);

export const COLUMNS = {
    date: { value: (f) => f.created_at, type: 'date' },
    type: (f) => TYPES[f.type] || f.type,
    category: (f) => CATEGORIES[f.category] || f.category,
    title: (f) => f.title,
    rating: { value: (f) => f.rating, type: 'number' },
    from: (f) => (f.is_anonymous ? 'Anonymous' : f.author_name),
    status: (f) => STATUSES[f.status] || f.status
};

// One message, in a dialog. The answer being written is kept per user until it is saved or cancelled.
function Detail({ item, staff, canDelete, onClose, onSaved, onDeleted }) {
    const [reply, setReply, resetReply] = usePageState('core.feedback.reply', null);
    const draft = reply && reply.id === item.id ? reply : { id: item.id, status: item.status, response: item.response || '' };
    const [error, setError] = useState('');

    const close = () => { resetReply(); onClose(); };
    const save = async (e) => {
        if (e) e.preventDefault();
        try {
            await api.put(`/feedback/${item.id}`, { status: draft.status, response: draft.response });
        } catch (err) {
            setError(serverMessage(err, 'The answer could not be saved'));
            return;
        }
        onSaved();
        close();
    };
    const remove = async () => {
        if (!window.confirm(`Delete the feedback "${item.title}"?`)) return;
        try {
            await api.delete(`/feedback/${item.id}`);
        } catch (err) {
            setError(serverMessage(err, 'The feedback could not be deleted'));
            return;
        }
        resetReply();
        onDeleted();
    };

    return (
        <Dialog title={item.title} onClose={close} width={720}
            actions={staff ? (
                <>
                    {canDelete && <button type="button" className="mff-btn mff-btn-danger" onClick={remove}>Delete</button>}
                    <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                    <button type="button" className="mff-btn mff-btn-primary" onClick={save}>Save answer</button>
                </>
            ) : undefined}>
            <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{item.description}</p>
            {item.response && !staff && (
                <div>
                    <strong>Response from the team{item.responded_at ? `, ${formatDateTime(item.responded_at)}` : ''}:</strong>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{item.response}</p>
                </div>
            )}
            {staff && (
                <form onSubmit={save} aria-label="Answer">
                    <label style={labelStyle} htmlFor={`feedback-status-${item.id}`}>Status</label>
                    <select id={`feedback-status-${item.id}`} style={{ ...field, width: '220px', marginBottom: '8px' }} value={draft.status}
                        onChange={(e) => setReply({ ...draft, status: e.target.value })}>
                        {options(STATUSES)}
                    </select>
                    <label style={labelStyle} htmlFor={`feedback-response-${item.id}`}>
                        <HelpTip module="core" tab="feedback" tipKey="response">Response</HelpTip>
                    </label>
                    <textarea id={`feedback-response-${item.id}`} rows={3} style={field} value={draft.response}
                        onChange={(e) => setReply({ ...draft, response: e.target.value })} />
                    {item.responded_by_name && (
                        <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>Last answered by {item.responded_by_name}, {formatDateTime(item.responded_at)}</div>
                    )}
                </form>
            )}
            {error && <div role="alert" style={{ ...errorBox, marginTop: '8px' }}>{error}</div>}
        </Dialog>
    );
}

function Feedback({ userData }) {
    const { hasAnyRole } = useRoles(userData);
    const canDelete = hasAnyRole(['administrator', 'developer']);
    // Remembered per user (pageState.js): the tab, the feedback being written (cleared on submit), the filters and
    // which message is open.
    const [activeTab, setActiveTab] = usePageState('core.feedback.tab', 'submit', ['submit', 'view']);
    const [draft, setDraft, resetDraft] = usePageState('core.feedback.draft', EMPTY);
    const [statusFilter, setStatusFilter] = usePageState('core.feedback.status', '', ['', ...Object.keys(STATUSES)]);
    const [typeFilter, setTypeFilter] = usePageState('core.feedback.type', '', ['', ...Object.keys(TYPES)]);
    const [openId, setOpenId] = usePageState('core.feedback.open', null);
    const [data, setData] = useState(null);
    const [error, setError] = useState('');
    const [thanks, setThanks] = useState('');
    const [sending, setSending] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await api.get('/feedback');
            setData({ staff: !!res.data?.staff, items: res.data?.items || [] });
        } catch (err) {
            setError(serverMessage(err, 'The feedback could not be read'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const staff = !!data?.staff;
    const items = data?.items || [];
    const filtered = items.filter((f) => (!statusFilter || f.status === statusFilter) && (!typeFilter || f.type === typeFilter));
    const search = useSearchedRows(filtered, { rememberAs: 'core.feedback.table', fields: ['title', 'description', 'author_name'] });
    const open = items.find((f) => f.id === openId) || null;
    const table = useSortedRows(search.rows,
    COLUMNS, { rememberAs: 'core.feedback.table', defaultSort: { column: 'date', direction: 'desc' } });

    const set = (changes) => { setThanks(''); setDraft({ ...draft, ...changes }); };
    const submit = async (e) => {
        e.preventDefault();
        if (!draft.title.trim() || !draft.description.trim()) {
            setError('Please fill in the title and the description');
            return;
        }
        setSending(true);
        try {
            await api.post('/feedback', draft);
            resetDraft();
            setError('');
            setThanks(draft.anonymous
                ? 'Thank you. Your feedback was sent without your name, so it does not appear in your list.'
                : 'Thank you. Your feedback was sent to the team.');
            load();
        } catch (err) {
            setError(serverMessage(err, 'Your feedback could not be sent'));
        }
        setSending(false);
    };

    const tab = (key, label) => (
        <button type="button" role="tab" aria-selected={activeTab === key} onClick={() => setActiveTab(key)}
            style={{ padding: '10px 20px', border: 'none', borderBottom: activeTab === key ? '2px solid var(--brand)' : '2px solid transparent', background: 'transparent', color: 'var(--ink)', cursor: 'pointer', fontWeight: activeTab === key ? 'bold' : 'normal' }}>
            {label}
        </button>
    );
    const columns = staff ? 7 : 6;

    return (
        <div style={{ padding: '20px' }}>
            <h2 style={{ marginTop: 0, color: 'var(--ink)' }}>User Feedback<HelpIcon module="core" page="feedback" /></h2>
            {error && <div role="alert" style={errorBox}>{error}</div>}
            <div role="tablist" style={{ display: 'flex', marginBottom: '16px', borderBottom: '1px solid var(--line)' }}>
                {tab('submit', 'Send feedback')}
                {tab('view', `${staff ? 'All feedback' : 'My feedback'} (${items.length})`)}
            </div>

            {activeTab === 'submit' && (
                <form onSubmit={submit} style={{ maxWidth: '720px' }}>
                    {thanks && <div role="status" style={noticeBox}>{thanks}</div>}
                    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginBottom: '12px' }}>
                        <div style={{ flex: 1, minWidth: '200px' }}>
                            <label style={labelStyle} htmlFor="feedback-type">Type</label>
                            <select id="feedback-type" style={field} value={draft.type} onChange={(e) => set({ type: e.target.value })}>{options(TYPES)}</select>
                        </div>
                        <div style={{ flex: 1, minWidth: '200px' }}>
                            <label style={labelStyle} htmlFor="feedback-category">Category</label>
                            <select id="feedback-category" style={field} value={draft.category} onChange={(e) => set({ category: e.target.value })}>{options(CATEGORIES)}</select>
                        </div>
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                        <label style={labelStyle} htmlFor="feedback-title">Title *</label>
                        <input id="feedback-title" style={field} maxLength={255} placeholder="Brief summary of your feedback" value={draft.title} onChange={(e) => set({ title: e.target.value })} />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                        <label style={labelStyle} htmlFor="feedback-description">Description *</label>
                        <textarea id="feedback-description" rows={5} style={field} maxLength={10000} value={draft.description} onChange={(e) => set({ description: e.target.value })} />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                        <span style={labelStyle}><HelpTip module="core" tab="feedback" tipKey="rating">Rating</HelpTip></span>
                        <div role="radiogroup" aria-label="Rating">
                            {[1, 2, 3, 4, 5].map((n) => (
                                <button key={n} type="button" role="radio" aria-checked={draft.rating === n} aria-label={`${n} of 5`} onClick={() => set({ rating: n })}
                                    style={{ border: 0, background: 'transparent', cursor: 'pointer', fontSize: '22px', padding: '0 2px', color: n <= draft.rating ? 'var(--status-warn)' : 'var(--ink-muted)' }}>
                                    {n <= draft.rating ? '★' : '☆'}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                        <label style={{ fontSize: '14px' }}>
                            <input type="checkbox" checked={draft.anonymous} onChange={(e) => set({ anonymous: e.target.checked })} /> Send anonymously
                        </label>{' '}
                        <HelpTip module="core" tab="feedback" tipKey="anonymous">ⓘ</HelpTip>
                    </div>
                    <button type="submit" style={primary} disabled={sending}>Send feedback</button>
                </form>
            )}

            {activeTab === 'view' && (
                <div>
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                        <SearchBox search={search} placeholder="Search feedback" />
                        <select aria-label="Filter by status" style={{ ...field, width: '180px' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                            <option value="">All statuses</option>{options(STATUSES)}
                        </select>
                        <select aria-label="Filter by type" style={{ ...field, width: '180px' }} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                            <option value="">All types</option>{options(TYPES)}
                        </select>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="date" style={cell}>Sent</SortHeader>
                                    <SortHeader table={table} column="type" style={cell}>Type</SortHeader>
                                    <SortHeader table={table} column="category" style={cell}>Category</SortHeader>
                                    <SortHeader table={table} column="title" style={cell}>Title</SortHeader>
                                    <SortHeader table={table} column="rating" style={cell}>Rating</SortHeader>
                                    {staff && <SortHeader table={table} column="from" style={cell}>From</SortHeader>}
                                    <SortHeader table={table} column="status" style={cell}>Status</SortHeader>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((item) => (
                                    <tr key={item.id}>
                                            <td style={cell}>{formatDateTime(item.created_at)}</td>
                                            <td style={cell}>{TYPES[item.type] || item.type}</td>
                                            <td style={cell}>{CATEGORIES[item.category] || item.category}</td>
                                            <td style={cell}>
                                                <button type="button" aria-haspopup="dialog" onClick={() => setOpenId(item.id)}
                                                    style={{ border: 0, background: 'transparent', color: 'var(--brand)', cursor: 'pointer', padding: 0, textAlign: 'left' }}>
                                                    {item.title}
                                                </button>
                                            </td>
                                            <td style={{ ...cell, whiteSpace: 'nowrap' }} aria-label={`${item.rating} of 5`}>{stars(item.rating)}</td>
                                            {staff && <td style={cell}>{item.is_anonymous ? 'Anonymous' : (item.author_name || '—')}</td>}
                                            <td style={cell}>{STATUSES[item.status] || item.status}</td>
                                    </tr>
                                ))}
                                {data && !table.rows.length && (
                                    <tr><td colSpan={columns} style={{ ...cell, textAlign: 'center', color: 'var(--ink-muted)' }}>{items.length ? 'No feedback matches.' : 'No feedback yet.'}</td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {open && activeTab === 'view' && (
                <Detail key={open.id} item={open} staff={staff} canDelete={canDelete} onClose={() => setOpenId(null)} onSaved={load} onDeleted={() => { setOpenId(null); load(); }} />
            )}
        </div>
    );
}

export default Feedback;
