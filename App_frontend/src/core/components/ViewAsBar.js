import React from 'react';

// Shown on every page while a developer is previewing as another user or role (see api/client.js). Deliberately
// loud: a preview is read-only, runs on a token that exists only in this tab, and ends on reload or a new tab,
// so nobody should ever wonder why a save was refused or why a second tab looks different.
export function viewAsDescription(viewAs, viewedUser) {
    if (!viewAs) return '';
    if (viewAs.role) return `role ${viewAs.role}`;
    if (!viewedUser) return 'loading user...';
    const name = [viewedUser.first_name, viewedUser.last_name].filter(Boolean).join(' ') || viewedUser.username || `user #${viewAs.userId}`;
    return viewedUser.email ? `${name} (${viewedUser.email})` : name;
}

function ViewAsBar({ viewAs, viewedUser, onReset }) {
    if (!viewAs) return null;
    return (
        <div
            role="status"
            data-testid="view-as-bar"
            style={{
                position: 'sticky', top: 0, zIndex: 2000,
                display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '12px',
                padding: '6px 12px', backgroundColor: 'var(--status-warn)', color: 'var(--on-chrome)',
                fontSize: '13px', fontWeight: 'bold', borderBottom: '2px solid var(--status-warn)'
            }}
        >
            <span>👁 Viewing as {viewAsDescription(viewAs, viewedUser)} — read-only</span>
            <span style={{ fontWeight: 'normal', fontSize: '12px', opacity: 0.95 }}>
                This tab only; a reload or a new tab returns to your own view.
            </span>
            <button
                type="button"
                onClick={onReset}
                style={{ padding: '3px 12px', backgroundColor: 'var(--surface)', color: 'var(--status-warn)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold', fontSize: '12px' }}
            >
                Reset view
            </button>
        </div>
    );
}

export default ViewAsBar;
