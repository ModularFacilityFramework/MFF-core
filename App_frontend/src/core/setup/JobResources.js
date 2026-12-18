import React, { useEffect, useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import Dialog from '../components/Dialog';
import { HelpTip } from '../userHelp/HelpIcon';

// The job system parts of Users & Groups -> Resources: one person's place in it (what would be run, add, block), and
// the draining of compute servers that lack an account. Only shown where a module that runs a job system is installed.

const REAL = { __realToken: true };
const note = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };

export const JOB_WORDS = {
    ready: 'ready', waiting: 'waiting', working: 'working', failed: 'failed', blocked: 'blocked', unknown: 'not read', none: 'not added'
};

export const jobTick = (person) => !!person && (person.recorded ? person.wanted : person.jobState === 'ready');

// The commands the job system says it would run.
function Preview({ userId, body }) {
    const [commands, setCommands] = useState([]);
    const text = JSON.stringify(body);
    useEffect(() => {
        let wanted = true;
        setCommands([]);
        api.post(`/resources/jobs/users/${userId}/preview`, JSON.parse(text), REAL)
            .then((res) => { if (wanted) setCommands(res.data.commands || []); })
            .catch(() => { });     // the change itself will say what is wrong
        return () => { wanted = false; };
    }, [userId, text]);
    if (!commands.length) return null;
    return <pre aria-label="What would be run" style={{ fontSize: '11px', margin: '4px 0', whiteSpace: 'pre-wrap' }}>{commands.join('\n')}</pre>;
}

// One person's place in the job system, in a dialog over the page (the user's rule 4a). The account chosen and the
// "also cancel their running jobs" tick are kept per user; Cancel, x and Escape drop them, and a change that went
// through closes the dialog.
export function JobPanel({ row, jobs, linuxAccount, busy, onChange, onClose, notice }) {
    const person = jobs.people[row.id] || { state: 'none', jobState: 'not_added', accounts: [] };
    const [picked, setPicked, clearPicked] = usePageState(`core.resources.jobs.account:${row.id}`, null, (v) => v === null || typeof v === 'string');
    const [running, setRunning, clearRunning] = usePageState(`core.resources.jobs.cancelRunning:${row.id}`, false, (v) => typeof v === 'boolean');
    const account = picked !== null ? picked : (person.account || person.offered || '');
    const added = jobTick(person);
    const close = () => { clearPicked(); clearRunning(); if (onClose) onClose(); };
    const save = async (body) => {
        const done = await onChange(() => api.put(`/resources/jobs/users/${row.id}`, body, REAL));
        if (done !== false) close();
    };
    const needsAccount = !added && !['ready', 'blocked'].includes(person.jobState);

    return (
        <Dialog title={`${jobs.label}: ${row.name}`} onClose={close} width={640}
            actions={<button type="button" className="mff-btn" onClick={close}>Cancel</button>}>
            {notice}
            <strong>{jobs.label} for {row.name}: {JOB_WORDS[person.state]}</strong>
            {person.reason && <div>{person.reason}</div>}
            {person.accounts.length > 0 && <div style={note}>In: {person.accounts.join(', ')}</div>}
            {!added && (
                <>
                    {needsAccount && (
                        <label className="mff-toolbar">
                            {jobs.label} account{' '}
                            <select className="mff-input" aria-label={`${jobs.label} account for ${row.name}`} value={account} onChange={(e) => setPicked(e.target.value)}>
                                <option value="">Choose…</option>
                                {jobs.choices.accounts.map((a) => <option key={a} value={a}>{a}{a === person.offered ? ' (their group)' : ''}</option>)}
                            </select>
                        </label>
                    )}
                    {(!needsAccount || account) && <Preview userId={row.id} body={{ wanted: true, account }} />}
                    <button type="button" className="mff-btn mff-btn-primary" disabled={busy || (needsAccount && !account)}
                        onClick={() => save(needsAccount ? { wanted: true, account } : { wanted: true })}>Add</button>
                </>
            )}
            {added && (
                <>
                    {person.jobState === 'ready' && <Preview userId={row.id} body={{ wanted: false }} />}
                    <label style={{ display: 'block' }}>
                        <input type="checkbox" checked={running} onChange={(e) => setRunning(e.target.checked)} /> Also cancel their running jobs
                    </label>
                    <button type="button" className="mff-btn" disabled={busy} onClick={() => save({ wanted: false, cancelRunning: running })}>Block</button>
                    <span style={note}>No new jobs, and queued ones are cancelled. Nothing is deleted.</span>
                </>
            )}
            {person.state === 'failed' && <button type="button" className="mff-btn" disabled={busy} onClick={() => save({})}>Retry</button>}
            {linuxAccount && !linuxAccount.wanted && person.jobState === 'unknown' && (
                <div>
                    <button type="button" className="mff-btn" disabled={busy} onClick={() => save({ wanted: false, linuxWithoutWaiting: true })}>
                        Switch off the Linux account without waiting
                    </button>
                </div>
            )}
        </Dialog>
    );
}

export function JobNodes({ jobs, busy, onChange }) {
    const [open, setOpen] = usePageState('core.resources.jobs.nodesOpen', false, (s) => typeof s === 'boolean');
    const drained = jobs.drained.length;
    const behind = jobs.behind.length;
    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '4px', padding: '8px 10px', marginBottom: '12px' }}>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{jobs.label} servers</button>
            <span style={{ marginLeft: '10px' }}>{behind} without an account they need, {drained} drained by MFF.</span>
            {jobs.readError && <div role="alert" style={{ color: 'var(--danger)' }}>{jobs.readError}</div>}
            {open && (
                <div style={{ marginTop: '8px' }}>
                    <label>
                        <input type="checkbox" checked={jobs.drainBehind} disabled={busy || !jobs.canDrain}
                            onChange={(e) => onChange(() => api.put('/resources/jobs/draining', { enabled: e.target.checked }, REAL))} />
                        {' '}<HelpTip module="core" tab="resources" tipKey="draining">Drain a compute server that lacks an account</HelpTip>
                    </label>
                    {!jobs.canDrain && <span style={note}>{jobs.label} cannot drain servers from here.</span>}
                    <ul style={{ margin: '6px 0 0' }}>
                        {jobs.behind.map((b) => (
                            <li key={b.node}>{b.node} lacks: {b.people.join(', ')}{b.managed ? '' : ' (MFF may not change this machine, so it is not drained)'}</li>
                        ))}
                        {jobs.drained.map((d) => <li key={d.node}>{d.node} is drained by MFF: {d.why}</li>)}
                    </ul>
                </div>
            )}
        </div>
    );
}
