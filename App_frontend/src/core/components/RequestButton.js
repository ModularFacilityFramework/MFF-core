import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import api from '../api/client';
import Dialog from './Dialog';
import { useShell } from './shellContext';
import { usePageState } from '../hooks/usePageState';
import { onOpenRequest } from './requestStore';

// "Request a feature or change": the button is part of core's help icon (userHelp/HelpIcon.js), just before a page's "?", so
// every page of core and of every module has it. A click opens core's Dialog (this host, once, in the app shell) with one
// text box; Send keeps the text with the page and tab it came from (route and title), the project the page shows, the person
// and the time (the server adds the last two). Support -> Requests lists them. What is half-typed is kept per user.
const pageTitleNow = () => {
    const menu = document.querySelector('[aria-current="page"]');
    const tab = document.querySelector('[role="tab"][aria-selected="true"]');
    return [menu && menu.textContent, tab && tab.textContent].map((t) => (t || '').trim()).filter(Boolean)
        .filter((t, i, all) => all.indexOf(t) === i).join(' > ');
};

export default function RequestHost({ savedClassName }) {
    const location = useLocation();
    const shell = useShell();
    const [open, setOpen] = usePageState('core.request.open', false, (v) => typeof v === 'boolean');
    const [text, setText, clearText] = usePageState('core.request.draft', '', (v) => typeof v === 'string');
    const [where, setWhere] = useState(null);       // where the person was when the box was opened
    const [error, setError] = useState('');
    const [saved, setSaved] = useState('');
    const timer = useRef(null);
    const now = () => ({ pagePath: `${location.pathname}${location.search}`, pageTitle: pageTitleNow(), projectLabel: shell.projectLabel || '' });
    const latest = useRef(now);
    latest.current = now;
    useEffect(() => () => clearTimeout(timer.current), []);
    useEffect(() => onOpenRequest(() => { setWhere(latest.current()); setError(''); setOpen(true); }), [setOpen]);

    const close = () => { setOpen(false); clearText(); setError(''); };
    const here = where || now();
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
            {saved && <div role="status" className={savedClassName}>{saved}</div>}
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
