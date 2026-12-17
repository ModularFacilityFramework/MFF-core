// "Approve & merge": a waiting registration is merged INTO an existing no-login record. Pick the record (likely matches
import { formatDateTime } from '../dates';
// first), see exactly what will change, then confirm. The server re-checks that nothing changed since this preview.
// The chosen record, per-field choices and the search text are part of the saved page state (`state`), so leaving the
// page or reloading brings the same screen back; the "same person" tick is deliberately asked again every time.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api/client';
import SortHeader from '../tables/SortHeader';
import { useSortedRows } from '../tables/useSortedRows';
import LinuxAccountText, { useLinuxAccounts } from './LinuxAccount';
import { HelpTip } from '../userHelp/HelpIcon';
import { ProjectAssignmentFields, applyProject, assignmentBody, projectDoneText, useProjectOptions } from './ApprovalProject';

const cell = { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid var(--line)', verticalAlign: 'top' };
const note = (color, background) => ({ border: `1px solid ${color}`, background, borderRadius: '4px', padding: '8px 12px', marginBottom: '8px' });
const serverMessage = (err, fallback) => (err && err.response && err.response.data && err.response.data.message) || fallback;
const fullName = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim();

const logRecord = (id, name) => (id ? `#${id}${name ? ` ${name}` : ''}` : '-');
const actionLabel = (action) => (action === 'merge' ? 'Approved and merged' : 'Registration rejected');
const text = (value) => ({ value, type: 'text' });
const FIELD_COLUMNS = {
    field: text((f) => f.label),
    record: text((f) => f.record),
    registration: text((f) => f.registration),
    result: text((f) => f.result)
};
export const LOG_COLUMNS = {
    when: { value: (e) => e.created_at, type: 'date' },
    who: text((e) => e.performed_by_username || `#${e.performed_by}`),
    action: text((e) => actionLabel(e.action)),
    registration: text((e) => (e.source_user_id ? logRecord(e.source_user_id, e.source_username) : null)),
    record: text((e) => (e.target_user_id ? logRecord(e.target_user_id, e.target_username) : null))
};

export const filterRecords = (records, text) => {
    const needle = String(text || '').trim().toLowerCase();
    if (!needle) return records;
    return records.filter((r) => `${fullName(r)} ${r.username} ${r.email} ${r.group_name || ''}`.toLowerCase().includes(needle));
};

function RecordChoice({ record, selected, onSelect, reasons }) {
    return (
        <label style={{ display: 'block', padding: '5px 8px', borderBottom: '1px solid var(--surface-alt)', background: selected ? 'var(--brand-soft)' : 'transparent', cursor: 'pointer' }}>
            <input type="radio" name="merge-target" checked={selected} onChange={() => onSelect(record.id)} style={{ marginRight: '8px' }} />
            <strong>{fullName(record)}</strong> ({record.username}) #{record.id}
            <span style={{ color: 'var(--ink-muted)', fontSize: '12px' }}>
                {' '}{[record.email, record.group_name, record.job_position, record.status === 'active' ? null : 'inactive'].filter(Boolean).join(' · ')}
            </span>
            {reasons && <span style={{ display: 'block', marginLeft: '24px', color: 'var(--brand-dark)', fontSize: '12px' }}>Match: {reasons.join(', ')}</span>}
        </label>
    );
}

const referenceText = (list) => list.map((r) => `${r.label} (${r.count})`).join(', ');

export default function MergeAccounts({ state, onChange, onClose, onMerged }) {
    const { sourceId, targetId = null, choices = {}, search = '' } = state;
    const [candidates, setCandidates] = useState(null);
    const [plan, setPlan] = useState(null);
    const [loadingPlan, setLoadingPlan] = useState(false);
    const [error, setError] = useState('');
    const [samePerson, setSamePerson] = useState(false);
    const [busy, setBusy] = useState(false);
    const [reload, setReload] = useState(0);
    const fieldTable = useSortedRows(plan ? plan.fields : [], FIELD_COLUMNS, { rememberAs: 'core.users.mergeFields' });
    const stateRef = useRef(state);
    stateRef.current = state;
    const update = useCallback((patch) => onChange({ ...stateRef.current, ...patch }), [onChange]);

    useEffect(() => {
        let cancelled = false;
        api.get(`/users/${sourceId}/merge-candidates`, { cache: false })
            .then((res) => {
                if (cancelled) return;
                const data = res.data;
                setCandidates(data);
                // a remembered record that is gone (or no longer a no-login record) is dropped quietly; a registration made
                // with a record's own username starts with that record chosen
                const exists = (id) => data.records.some((r) => r.id === id);
                const saved = stateRef.current.targetId;
                const next = saved && exists(saved) ? saved : (data.linked_target_id && exists(data.linked_target_id) ? data.linked_target_id : null);
                if (next !== (saved ?? null)) update({ targetId: next, choices: {} });
            })
            .catch((err) => {
                if (cancelled) return;
                if (err.response && err.response.status === 404) onClose();   // the registration is gone
                else setError(serverMessage(err, 'Could not load the matching records.'));
            });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sourceId]);

    // The registration's user name, and the chosen record's (the merged account may keep either).
    const linuxAccounts = useLinuxAccounts([sourceId, targetId]);
    const record = candidates && candidates.records.find((r) => r.id === targetId);

    const choiceKey = JSON.stringify(choices);
    const ready = !!candidates && !!targetId && candidates.records.some((r) => r.id === targetId);
    useEffect(() => {
        setPlan(null);
        setSamePerson(false);
        if (!ready) return undefined;
        let cancelled = false;
        setLoadingPlan(true);
        api.post(`/users/${sourceId}/merge-preview`, { target_id: targetId, choices: JSON.parse(choiceKey) })
            .then((res) => { if (!cancelled) setPlan(res.data.plan); })
            .catch((err) => { if (!cancelled) setError(serverMessage(err, 'Could not preview the merge.')); })
            .finally(() => { if (!cancelled) setLoadingPlan(false); });
        return () => { cancelled = true; };
    }, [sourceId, targetId, choiceKey, ready, reload]);

    const choose = (id) => { setError(''); update({ targetId: id, choices: {} }); };

    // A project for the record that is kept (optional), given once the merge has gone through. The list is asked for
    // the registration: until the merge the record is a no-login one, which the owner of projects may not accept
    // (Science does not: it cannot have projects, so there is nothing of its own to show either).
    const options = useProjectOptions(ready ? sourceId : null);
    const offerProject = ready && options.state === 'ready';

    const confirm = async () => {
        const { body, problem } = offerProject ? assignmentBody(state.project, options.projects) : { body: null };
        if (problem) { setError(problem); return; }
        setBusy(true);
        setError('');
        try {
            const res = await api.post(`/users/${sourceId}/merge`, { target_id: targetId, choices, fingerprint: plan.fingerprint });
            let message = res.data.emailed === false ? `${res.data.message} The approval e-mail could not be sent: tell them yourself.` : res.data.message;
            let left = null;
            if (body) {
                try {
                    message = `${message} ${projectDoneText(await applyProject(targetId, body))}`.trim();
                } catch (err) {
                    left = { userId: targetId, project: state.project, failure: `Approved. The project step failed: ${serverMessage(err, 'the server could not do it.')}` };
                }
            }
            if (left) onMerged(message, left);
            else onMerged(message);
        } catch (err) {
            setError(serverMessage(err, 'Could not merge the accounts. Nothing was changed.'));
            setReload((n) => n + 1);   // show what the accounts look like now
        } finally {
            setBusy(false);
        }
    };

    const suggested = candidates ? candidates.suggestions : [];
    const others = candidates ? filterRecords(candidates.records.filter((r) => !suggested.some((s) => s.id === r.id)), search) : [];
    const blocked = !plan || plan.blockers.length > 0;

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h2>Approve &amp; merge</h2>
                <button type="button" onClick={onClose} style={{ padding: '8px 16px' }}>Back to users</button>
            </div>
            {error && <div role="alert" style={note('var(--danger)', 'var(--danger-soft)')}>{error}</div>}
            {!candidates && !error && <div role="status">Loading...</div>}

            {candidates && (
                <>
                    <p>
                        Registration #{candidates.source.id}: <strong>{fullName(candidates.source)}</strong>, username <strong>{candidates.source.username}</strong>, {candidates.source.email}
                    </p>
                    <p>
                        <HelpTip module="core" tab="users" tipKey="linux-account">Linux account</HelpTip> for <strong>{candidates.source.username}</strong>: <LinuxAccountText entry={linuxAccounts[sourceId]} />
                        {record && record.username !== candidates.source.username && (
                            <><br />Linux account for the record's user name <strong>{record.username}</strong>: <LinuxAccountText entry={linuxAccounts[targetId]} /></>
                        )}
                    </p>
                    {candidates.problem && <div role="alert" style={note('var(--danger)', 'var(--danger-soft)')}>{candidates.problem}</div>}

                    <h3>1. Choose the existing no-login record to keep</h3>
                    {candidates.records.length === 0 && <p>There is no no-login record to merge into.</p>}
                    {suggested.length > 0 && (
                        <div aria-label="Suggested records" style={{ border: '1px solid var(--brand)', borderRadius: '4px', marginBottom: '10px' }}>
                            {suggested.map((r) => <RecordChoice key={r.id} record={r} reasons={r.reasons} selected={targetId === r.id} onSelect={choose} />)}
                        </div>
                    )}
                    {candidates.records.length > suggested.length && (
                        <>
                            <input type="search" value={search} onChange={(e) => update({ search: e.target.value })} aria-label="Search no-login records"
                                placeholder="Search the other no-login records by name, username, email or group" style={{ width: '100%', padding: '8px', boxSizing: 'border-box' }} />
                            <div aria-label="Other records" style={{ maxHeight: '180px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '4px', marginTop: '4px' }}>
                                {others.map((r) => <RecordChoice key={r.id} record={r} selected={targetId === r.id} onSelect={choose} />)}
                                {others.length === 0 && <div style={{ padding: '8px', color: 'var(--ink-muted)' }}>No record matches.</div>}
                            </div>
                        </>
                    )}

                    {targetId && <h3>2. Check what will change</h3>}
                    {loadingPlan && <div role="status">Preparing the preview...</div>}
                    {plan && (
                        <div data-testid="merge-plan">
                            {plan.blockers.map((b) => <div key={b} role="alert" style={note('var(--danger)', 'var(--danger-soft)')}><strong>Cannot merge:</strong> {b}</div>)}
                            {plan.warnings.map((w) => <div key={w} style={note('var(--status-warn)', 'var(--warn-soft)')}>{w}</div>)}
                            {plan.blockers.length === 0 && <ul>{plan.changes.map((c) => <li key={c}>{c}</li>)}</ul>}

                            <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '12px' }}>
                                <thead>
                                    <tr>
                                        <SortHeader table={fieldTable} column="field" style={cell}>Field</SortHeader>
                                        <SortHeader table={fieldTable} column="record" label="Record" style={cell}>Record #{plan.target.id}</SortHeader>
                                        <SortHeader table={fieldTable} column="registration" label="Registration" style={cell}>Registration #{plan.source.id}</SortHeader>
                                        <SortHeader table={fieldTable} column="result" style={cell}>After merge</SortHeader>
                                    </tr>
                                </thead>
                                <tbody>
                                    {fieldTable.rows.map((f) => (
                                        <tr key={f.field} style={{ background: f.choice ? 'var(--warn-soft)' : 'transparent' }}>
                                            <td style={cell}>{f.label}</td>
                                            {['record', 'registration'].map((side) => (
                                                <td key={side} style={cell}>
                                                    {f.choice ? (
                                                        <label style={{ cursor: 'pointer' }}>
                                                            <input type="radio" name={`keep-${f.field}`} checked={f.from === side} aria-label={`${f.label}: keep the ${side} value`}
                                                                onChange={() => update({ choices: { ...choices, [f.field]: side } })} style={{ marginRight: '6px' }} />
                                                            {f[side]}
                                                        </label>
                                                    ) : f[side]}
                                                </td>
                                            ))}
                                            <td style={{ ...cell, fontWeight: 'bold' }}>{f.result}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                            {plan.kept.length > 0 && <p><strong>Already on the record, kept:</strong> {referenceText(plan.kept)}</p>}
                            <p><strong>Moved from the registration to the record:</strong> {plan.moved.length ? referenceText(plan.moved) : 'nothing besides the password and two-factor sign-in'}</p>
                            {plan.dropped.length > 0 && <p><strong>Removed (sign-in sessions and one-time codes):</strong> {referenceText(plan.dropped)}</p>}

                            {plan.blockers.length === 0 && (
                                <label style={{ display: 'block', marginBottom: '10px' }}>
                                    <input type="checkbox" checked={samePerson} onChange={(e) => setSamePerson(e.target.checked)} style={{ marginRight: '8px' }} />
                                    I have checked that this registration and this record are the same person.
                                </label>
                            )}
                        </div>
                    )}
                    {offerProject && plan && plan.blockers.length === 0 && (
                        <div style={{ marginBottom: '12px' }}>
                            <h3>3. Project (optional)</h3>
                            <ProjectAssignmentFields projects={options.projects} value={state.project} onChange={(project) => { setError(''); update({ project }); }} />
                        </div>
                    )}
                    {ready && options.state === 'error' && (
                        <div role="alert" style={note('var(--status-warn)', 'var(--warn-soft)')}>
                            {options.error} You can merge now and give a project later. <button type="button" onClick={options.retry}>Try again</button>
                        </div>
                    )}
                    <button type="button" onClick={confirm} disabled={blocked || !samePerson || busy}
                        style={{ padding: '10px 20px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', background: blocked || !samePerson || busy ? 'var(--line)' : 'var(--status-ok)', cursor: blocked || !samePerson || busy ? 'not-allowed' : 'pointer' }}>
                        {busy ? 'Merging...' : 'Approve & merge'}
                    </button>
                </>
            )}
        </div>
    );
}

// Who merged or rejected what, newest first.
export function MergeLog({ open, onToggle, version }) {
    const [entries, setEntries] = useState(null);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (!open) return undefined;
        let cancelled = false;
        api.get('/users/merge-log', { cache: false })
            .then((res) => { if (!cancelled) { setEntries(res.data.entries || []); setFailed(false); } })
            .catch(() => { if (!cancelled) setFailed(true); });
        return () => { cancelled = true; };
    }, [open, version]);
    const table = useSortedRows(entries || [], LOG_COLUMNS, { rememberAs: 'core.users.mergeLogTable' });
    return (
        <div style={{ marginTop: '30px' }}>
            <button type="button" onClick={() => onToggle(!open)} aria-expanded={open} style={{ background: 'none', border: 'none', padding: 0, fontSize: '16px', fontWeight: 'bold', cursor: 'pointer' }}>
                {open ? '▾' : '▸'} Merge log
            </button>
            {open && failed && <div role="alert" style={{ color: 'var(--danger)' }}>Could not load the merge log.</div>}
            {open && !failed && entries && (entries.length === 0 ? <p>Nothing has been merged yet.</p> : (
                <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '8px' }}>
                    <thead>
                        <tr>
                            {[['when', 'When'], ['who', 'Who'], ['action', 'Action'], ['registration', 'Registration'], ['record', 'Record']].map(([column, title]) => (
                                <SortHeader key={column} table={table} column={column} style={cell}>{title}</SortHeader>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {table.rows.map((e) => (
                            <tr key={e.id}>
                                <td style={cell}>{formatDateTime(e.created_at)}</td>
                                <td style={cell}>{e.performed_by_username || `#${e.performed_by}`}</td>
                                <td style={cell}>{actionLabel(e.action)}</td>
                                <td style={cell}>{logRecord(e.source_user_id, e.source_username)}</td>
                                <td style={cell}>{logRecord(e.target_user_id, e.target_username)}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            ))}
        </div>
    );
}
