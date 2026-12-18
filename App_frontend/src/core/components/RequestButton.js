import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import api from '../api/client';
import Dialog from './Dialog';
import { useShell } from './shellContext';
import { usePageState } from '../hooks/usePageState';

// The "Request a feature or change" button in the header of every page, core's and every module's. It opens core's Dialog with
// one text box; Send keeps the text with the page and tab it came from, the project the page shows, the person and the time
// (the server adds the last two). Support -> Requests lists them. What is half-typed is kept per user.
const pageTitleNow = () => {
    const menu = document.querySelector('[aria-current="page"]');
    const tab = document.querySelector('[role="tab"][aria-selected="true"]');
    return [menu && menu.textContent, tab && tab.textContent].map((t) => (t || '').trim()).filter(Boolean)
        .filter((t, i, all) => all.indexOf(t) === i).join(' > ');
};

export default function RequestButton({ className }) {
    const location = useLocation();
    const shell = useShell();
    const [open, setOpen] = usePageState('core.request.open', false, (v) => typeof v === 'boolean');
    const [text, setText, clearText] = usePageState('core.request.draft', '', (v) => typeof v === 'string');
    // where the person was when the box was opened (the page does not change while it is open)
    const [where, setWhere] = useState(null);
    const [error, setError] = useState('');
    const [saved, setSaved] = useState('');
    const timer = useRef(null);
    useEffect(() => () => clearTimeout(timer.current), []);

    const show = () => {
        setWhere({ pagePath: `${location.pathname}${location.search}`, pageTitle: pageTitleNow(), projectLabel: shell.projectLabel || '' });
        setError('');
        setOpen(true);
    };
    const close = () => { setOpen(false); clearText(); setError(''); };
    const here = where || { pagePath: `${location.pathname}${location.search}`, pageTitle: pageTitleNow(), projectLabel: shell.projectLabel || '' };
    const send = async () => {
        setError('');
        try {
            const res = await api.post('/requests', { text, ...here });
            close();
            setSaved(`Saved as ${res.data.request.code}`);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setSaved(''), 8000);
        } catch (err) {
            setError(err.response?.data?.message || 'The request was not saved.');
        }
    };
    return (
        <>
            <button type="button" className={className} onClick={show} title="Tell us what you would like added or changed" aria-label="Request a feature or change">
                Request a feature or change
            </button>
            {saved && <span role="status" className="mff-meta" style={{ color: 'var(--on-chrome)' }}>{saved}</span>}
            {open && (
                <Dialog title="Request a feature or change" onClose={close} width={520}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={send} disabled={text.trim().length < 3}>Send</button>
                        </>
                    )}>
                    <label className="mff-label" htmlFor="request-text">What would you like added or changed?</label>
                    <textarea id="request-text" className="mff-input mff-input-block" rows={6} autoFocus maxLength={5000} value={text}
                        onChange={(e) => setText(e.target.value)} placeholder="Write it in your own words" />
                    <div className="mff-meta">It is saved with this page{here.pageTitle ? ` (${here.pageTitle})` : ''}{here.projectLabel ? `, project ${here.projectLabel}` : ''}, your name and the time.</div>
                    {error && <div className="mff-error" role="alert">{error}</div>}
                </Dialog>
            )}
        </>
    );
}
