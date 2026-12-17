// What each module's own update step did (coreApi.registerUpdateStep), in the Modules page's job panel: its message,
// and everything it could not do. The modules are updated whatever it says.
import React from 'react';
import { HelpIcon } from '../userHelp/HelpIcon';

const STATUS = { pending: 'waiting', running: 'running...', done: 'done', failed: 'not everything was done' };
const COLOUR = { done: 'var(--status-ok)', failed: 'var(--danger)' };

export default function UpdateStepResults({ steps }) {
    if (!steps || !steps.length) return null;
    return (
        <div data-testid="update-step-results" style={{ fontSize: '12px', marginBottom: '8px' }}>
            <div style={{ fontWeight: 'bold' }}>Work done after the update<HelpIcon module="core" page="preferences" anchor="update-steps" /></div>
            <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>
                {steps.map((s) => (
                    <li key={s.id}>
                        <strong>{s.label || s.id}</strong>: <span style={{ color: COLOUR[s.status] || 'var(--ink-muted)' }}>{STATUS[s.status] || s.status}</span>
                        {s.message ? ` - ${s.message}` : ''}
                        {(s.failed || []).length > 0 && (
                            <ul style={{ margin: '2px 0', maxHeight: '160px', overflow: 'auto', color: 'var(--danger)' }}>
                                {s.failed.map((f, n) => <li key={`${f.item}-${n}`}>{f.item}{f.error ? `: ${f.error}` : ''}</li>)}
                            </ul>
                        )}
                        {s.failedCount > (s.failed || []).length && <div>...and {s.failedCount - s.failed.length} more.</div>}
                    </li>
                ))}
            </ul>
        </div>
    );
}
