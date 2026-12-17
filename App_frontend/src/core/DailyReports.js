import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from './api/client';
import SortHeader from './tables/SortHeader';
import { useSortedRows } from './tables/useSortedRows';
import { usePageState } from './hooks/usePageState';
import { userOptionLabel, sortUsersByName } from './userOptions';
import { HelpIcon } from './userHelp/HelpIcon';

// Daily reports: every night's report as it was sent, whether the e-mail went out, who receives it, and a button that
// makes today's report so far and sends it to the person who clicks only. The server says what each person may see.

const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const muted = { color: 'var(--ink-muted)', fontSize: '12px' };
const box = { marginBottom: '20px', padding: '14px 16px', border: '1px solid var(--line)', borderRadius: '6px' };
const row = { display: 'flex', gap: '8px', alignItems: 'center', margin: '8px 0', flexWrap: 'wrap' };

export const LIGHTS = {
    problem: { word: 'Problem', sign: '✕', color: '#dc3c3d', ink: '#fff' },
    watch: { word: 'Watch', sign: '!', color: '#fbb315', ink: '#191919' },
    ok: { word: 'OK', sign: '✓', color: '#0aac23', ink: '#fff' }
};
export const EMAIL_WORDS = { sent: 'Sent', partly: 'Partly sent', failed: 'Not sent', none: 'Not e-mailed' };
const POLL_MS = 5000;

const COLUMNS = {
    date: (r) => `${r.day} ${r.id}`,
    problems: { value: (r) => r.problems, type: 'number' },
    watch: { value: (r) => r.watch, type: 'number' },
    email: (r) => EMAIL_WORDS[r.email] || r.email
};

const said = (err, fallback) => err.response?.data?.message || fallback;

function Light({ light }) {
    const l = LIGHTS[light] || LIGHTS.ok;
    return (
        <span style={{ display: 'inline-block', padding: '1px 8px', borderRadius: '9px', background: l.color, color: l.ink, fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>
            <span aria-hidden="true">{l.sign} </span>{l.word}
        </span>
    );
}

const PageLink = ({ link, label }) => (link ? <Link to={link.path}>{label || link.label}</Link> : null);

// Drawn by the server; shown as a picture, so nothing in it can run.
function Graph({ graph }) {
    return (
        <figure style={{ margin: '8px 0', maxWidth: '360px' }}>
            <figcaption style={{ fontWeight: 600, marginBottom: '4px' }}>{graph.title}</figcaption>
            <img alt={graph.title} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(graph.svg)}`}
                style={{ maxWidth: '100%', background: '#fff', borderRadius: '4px', padding: '4px' }} />
            {graph.key.length > 0 && (
                <div style={{ ...muted, display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    {graph.key.map((k) => (
                        <span key={k.name}><span style={{ display: 'inline-block', width: 9, height: 9, background: k.color, marginRight: 4 }} />{k.name}</span>
                    ))}
                </div>
            )}
        </figure>
    );
}

function Module({ module: m }) {
    return (
        <section aria-label={m.label} style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '10px 12px', flex: '1 1 320px', maxWidth: '440px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                <strong>{m.label}</strong><Light light={m.light} />
            </div>
            <p style={{ margin: '6px 0' }}>{m.sentence}</p>
            {m.figures.length > 0 && (
                <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                    {m.figures.map((f) => <span key={f.label}><strong style={{ display: 'block', fontSize: '17px' }}>{f.value}</strong><span style={muted}>{f.label}</span></span>)}
                </div>
            )}
            {m.graph && <Graph graph={m.graph} />}
            {m.links.length > 0 && <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', marginTop: '6px' }}>{m.links.map((l) => <PageLink key={l.path + l.label} link={l} />)}</div>}
        </section>
    );
}

function Report({ report, onClose }) {
    const [error, setError] = useState('');
    const download = async () => {
        setError('');
        try {
            const res = await api.get(`/daily-reports/${report.id}/pdf`, { responseType: 'blob' });
            const url = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
            const a = document.createElement('a');
            a.href = url;
            a.download = report.fileName;
            a.click();
            URL.revokeObjectURL(url);
        } catch (err) {
            // the reason comes as a file too
            let message = '';
            try { message = JSON.parse(await err.response.data.text()).message; } catch (_) { /* no reason given */ }
            setError(message || 'Could not get the PDF.');
        }
    };
    const title = `Report of ${report.date}${report.test ? ' (test)' : ''}`;
    return (
        <section aria-label={title} style={box}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>{title}</h3>
                <span style={{ display: 'flex', gap: '8px' }}>
                    <button type="button" onClick={download}>Download PDF</button>
                    <button type="button" onClick={onClose}>Close</button>
                </span>
            </div>
            <div style={muted}>{report.when}</div>
            {error && <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}

            <h4 style={{ margin: '14px 0 4px' }}>{report.needs.length ? 'Needs you' : 'Nothing needs you.'}</h4>
            {report.needs.map((n, i) => (
                <div key={i} style={row}>
                    <Light light={n.light} /> <strong>{n.module}</strong> <span>{n.text}</span> <PageLink link={n.link} />
                </div>
            ))}

            {report.areas.map((a) => (
                <div key={a.key}>
                    <h4 style={{ margin: '14px 0 6px' }}>{a.label}</h4>
                    <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'stretch' }}>
                        {a.modules.map((m) => <Module key={m.label} module={m} />)}
                    </div>
                </div>
            ))}
            {report.quiet.length > 0 && <p style={muted}>Nothing to report: {report.quiet.join(', ')}.</p>}

            <h4 style={{ margin: '14px 0 4px' }}>E-mail</h4>
            {!report.sends.length && <span style={muted}>This report was not e-mailed to anyone.</span>}
            {report.sends.map((s, i) => (
                <div key={i} style={{ marginBottom: '4px' }}>
                    {s.name}: <strong>{s.sent === null ? 'Not finished' : s.sent ? 'Sent' : 'Not sent'}</strong> <span style={muted}>{s.at}</span>
                    {s.note && <div style={muted}>{s.note}</div>}
                </div>
            ))}
        </section>
    );
}

function Recipients({ recipients, mayManage, onChange }) {
    const [users, setUsers] = useState([]);
    useEffect(() => {
        if (!mayManage) return;
        api.get('/users').then((res) => setUsers(Array.isArray(res.data) ? res.data : (res.data?.users || []))).catch(() => setUsers([]));
    }, [mayManage]);
    const chosen = new Set(recipients.map((r) => r.id));
    const offered = sortUsersByName(users.filter((u) => u.status === 'active' && u.email && !chosen.has(Number(u.id))));
    return (
        <section aria-label="Who receives it" style={box}>
            <h3 style={{ margin: '0 0 4px' }}>Who receives it<HelpIcon module="core" page="daily-reports" anchor="recipients" /></h3>
            <div style={muted}>Each person gets only the modules they can open.</div>
            {!recipients.length && <p>Nobody yet: the report is made each night but not e-mailed.</p>}
            {recipients.map((r) => (
                <div key={r.id} style={row}>
                    <span>{r.name} ({r.username}), {r.email}{!r.active && <span style={muted}> - not active, gets nothing</span>}</span>
                    {mayManage && <button type="button" aria-label={`Remove ${r.name}`} onClick={() => onChange(() => api.delete(`/daily-reports/recipients/${r.id}`))}>Remove</button>}
                </div>
            ))}
            {mayManage && (
                <label style={row}>Add a person
                    <select value="" onChange={(e) => { const id = e.target.value; if (id) onChange(() => api.put(`/daily-reports/recipients/${id}`, {})); }}>
                        <option value="">Choose…</option>
                        {offered.map((u) => <option key={u.id} value={u.id}>{userOptionLabel(u)}</option>)}
                    </select>
                </label>
            )}
        </section>
    );
}

export default function DailyReports() {
    const [data, setData] = useState(null);
    const [report, setReport] = useState(null);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [asking, setAsking] = useState(false);
    // Remembered per user (pageState.js): the search text and the open report
    const [search, setSearch] = usePageState('core.dailyReports.search', '', (v) => typeof v === 'string');
    const [openId, setOpenId] = usePageState('core.dailyReports.open', null, (v) => v === null || typeof v === 'number');
    const [params, setParams] = useSearchParams();
    const linked = Number(params.get('report')) || null;

    // "Open this report in MFF" in the e-mail: ?report=<id>, taken once
    useEffect(() => {
        if (!linked) return;
        setOpenId(linked);
        const rest = new URLSearchParams(params);
        rest.delete('report');
        setParams(rest, { replace: true });
    }, [linked, params, setParams, setOpenId]);

    const load = useCallback(async () => {
        try {
            const res = await api.get('/daily-reports', search.trim() ? { params: { search: search.trim() } } : undefined);
            setData(res.data);
        } catch (err) {
            setData((now) => now || { reports: [], recipients: [], mayManage: false });
            setError(said(err, 'Could not load the daily reports.'));
        }
    }, [search]);

    useEffect(() => { load(); }, [load]);

    useEffect(() => {
        if (openId === null) { setReport(null); return undefined; }
        let wanted = true;
        api.get(`/daily-reports/${openId}`)
            .then((res) => { if (wanted) setReport(res.data.report); })
            .catch((err) => {
                if (!wanted) return;
                setReport(null);
                if (err.response?.status === 404) setOpenId(null);      // gone: just the list
                else setError(said(err, 'Could not open the report.'));
            });
        return () => { wanted = false; };
    }, [openId, setOpenId]);

    // a report that goes on by itself: looked for until it is there
    const making = !!data?.making;
    useEffect(() => {
        if (!making) return undefined;
        const timer = setInterval(load, POLL_MS);
        return () => clearInterval(timer);
    }, [making, load]);

    const makeNow = async () => {
        setAsking(true);
        setError('');
        setMessage('');
        try {
            const res = await api.post('/daily-reports/now', {});
            const made = res.data.report;
            if (!made) setMessage('The report is being made. It will be e-mailed to you and appear in the list.');
            else {
                setMessage(made.sent ? `The report was e-mailed to you.${made.note ? ` ${made.note}` : ''}` : `The report was made. ${made.note || ''}`);
                setOpenId(made.id);
            }
        } catch (err) {
            setError(said(err, 'Could not make the report.'));
        }
        await load();
        setAsking(false);
    };

    const change = async (call) => {
        setError('');
        try {
            await call();
        } catch (err) {
            setError(said(err, 'Could not save that.'));
        }
        await load();
    };

    const table = useSortedRows(data?.reports || [], COLUMNS, { rememberAs: 'core.dailyReports.list' });

    return (
        <div style={{ padding: '8px' }}>
            <h2 style={{ marginTop: 0 }}>Daily reports<HelpIcon module="core" page="daily-reports" /></h2>
            <div style={row}>
                <button type="button" onClick={makeNow} disabled={asking || making}>{asking || making ? 'Making the report…' : "Make today's report now"}</button>
                <span style={muted}>Today so far, e-mailed to you only.</span>
            </div>
            {message && <div role="status" style={{ margin: '8px 0' }}>{message}</div>}
            {error && <div role="alert" style={{ color: 'var(--danger)', margin: '8px 0' }}>{error}</div>}

            {report && <Report report={report} onClose={() => setOpenId(null)} />}

            <label style={row}>Search
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Date, module or words" />
            </label>
            {data === null ? <p>Loading…</p> : !table.rows.length ? <p>{search.trim() ? 'No report matches.' : 'No report yet. The first is made just after midnight.'}</p> : (
                <table style={{ borderCollapse: 'collapse', marginBottom: '20px' }}>
                    <thead>
                        <tr>
                            <SortHeader table={table} column="date" label="Date" style={cell}>Date</SortHeader>
                            <SortHeader table={table} column="problems" style={cell}>Problems</SortHeader>
                            <SortHeader table={table} column="watch" style={cell}>To watch</SortHeader>
                            <SortHeader table={table} column="email" style={cell}>E-mail</SortHeader>
                        </tr>
                    </thead>
                    <tbody>
                        {table.rows.map((r) => (
                            <tr key={r.id} aria-selected={openId === r.id}>
                                <td style={cell}>
                                    <button type="button" onClick={() => setOpenId(r.id)}>{r.date}</button>
                                    {r.test && <span style={muted}> test, made {r.madeAt}</span>}
                                </td>
                                <td style={cell}>{r.problems}</td>
                                <td style={cell}>{r.watch}</td>
                                <td style={cell}>{EMAIL_WORDS[r.email] || r.email}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            {data && <Recipients recipients={data.recipients} mayManage={data.mayManage} onChange={change} />}
        </div>
    );
}
