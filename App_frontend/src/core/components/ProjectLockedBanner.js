// "You need a project first" (coreApi.ui.ProjectLockedBanner). Shown only when it is known that the person has no
// project to work in; every project module shows the same one (ProjectTabs includes it).
// "Request a project" goes to the module that owns projects when the person may open it; otherwise core's own small
// request form is shown here (the request itself is the owner module's, through /api/projects/requests).
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import { notifyProjectsChanged, useProjectStatus } from '../projectsClient';

const messageOf = (err, fallback) => (err && err.response && err.response.data && (err.response.data.message || err.response.data.error)) || fallback;
const input = { width: '100%', padding: '6px', boxSizing: 'border-box', marginBottom: '6px', border: '1px solid var(--line)', borderRadius: '4px' };
const button = (colour) => ({ padding: '6px 12px', backgroundColor: colour, color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer' });
const plain = { padding: '6px 12px', backgroundColor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px', cursor: 'pointer' };

function RequestForm({ pending, onClose }) {
    const [draft, setDraft, resetDraft] = usePageState('core.projects.requestDraft', { title: '', description: '' },
        (v) => !!v && typeof v.title === 'string' && typeof v.description === 'string');
    const [requests, setRequests] = useState([]);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        try {
            const res = await api.get('/projects/requests');
            setRequests(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            setError(messageOf(err, 'Could not load your requests.'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const run = async (fn, fallback) => {
        setBusy(true);
        setError('');
        try {
            await fn();
            await load();
            notifyProjectsChanged();
        } catch (err) {
            setError(messageOf(err, fallback));
        } finally {
            setBusy(false);
        }
    };
    const send = () => {
        if (!draft.title.trim()) { setError('Enter a title'); return; }
        run(async () => {
            await api.post('/projects/requests', { title: draft.title.trim(), description: draft.description.trim() });
            resetDraft();
        }, 'Could not send the request.');
    };
    const waiting = requests.some((r) => r.status === 'pending') || !!pending;

    return (
        <div style={{ marginTop: '10px', backgroundColor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '4px', padding: '10px', color: 'var(--ink)', maxWidth: '640px' }}>
            {requests.length > 0 && (
                <ul style={{ listStyle: 'none', margin: '0 0 8px', padding: 0 }} aria-label="Your project requests">
                    {requests.map((r) => (
                        <li key={r.id} style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '3px 0', flexWrap: 'wrap' }}>
                            <strong>{r.title}</strong>
                            <span style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>{r.status}{r.decision_note ? `: ${r.decision_note}` : ''}</span>
                            {r.status === 'pending' && (
                                <button type="button" disabled={busy} style={plain} onClick={() => run(() => api.post(`/projects/requests/${encodeURIComponent(r.id)}/cancel`), 'Could not cancel the request.')}>Cancel request</button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {!waiting && (
                <>
                    <input style={input} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Project title" aria-label="Requested project title" />
                    <textarea style={input} rows={3} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="What is it for? (optional)" aria-label="Requested project description" />
                </>
            )}
            {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '6px' }}>{error}</div>}
            <div style={{ display: 'flex', gap: '8px' }}>
                {!waiting && <button type="button" disabled={busy} style={button('var(--status-ok)')} onClick={send}>{busy ? 'Sending...' : 'Send request'}</button>}
                <button type="button" style={plain} onClick={onClose}>Close</button>
            </div>
        </div>
    );
}

export default function ProjectLockedBanner() {
    const status = useProjectStatus();
    const navigate = useNavigate();
    const [open, setOpen] = usePageState('core.projects.requestOpen', false, (v) => typeof v === 'boolean');
    if (!status.locked) return null;
    const { pendingRequest, canRequest, canOpenOwner, requestLink } = status;
    const goesToOwner = canOpenOwner && !!requestLink;
    return (
        <div role="alert" data-testid="project-locked" style={{ border: '1px solid var(--status-warn)', backgroundColor: 'var(--warn-soft)', color: 'var(--ink)', borderRadius: '6px', padding: '12px 14px', margin: '10px 0' }}>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: '220px' }}>
                    <strong>You need a project first</strong>
                    <div style={{ fontSize: '13px' }}>
                        {pendingRequest
                            ? `Your request "${pendingRequest.title}" is waiting for approval.`
                            : 'You do not have a project you can work in. You can still look at what is shared with you.'}
                        {!goesToOwner && !canRequest && !pendingRequest && ' Ask an administrator or a project owner to give you access.'}
                    </div>
                </div>
                {(goesToOwner || canRequest) && (
                    <button type="button" style={button('var(--brand)')} onClick={() => (goesToOwner ? navigate(requestLink) : setOpen(!open))}>
                        {pendingRequest ? 'View your request' : 'Request a project'}
                    </button>
                )}
            </div>
            {open && !goesToOwner && canRequest && <RequestForm pending={pendingRequest} onClose={() => setOpen(false)} />}
        </div>
    );
}
