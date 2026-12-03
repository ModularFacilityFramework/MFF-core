// Starts the watch for a new version and, while a wanted reload is being put off, says so (appUpdate.js).
import React, { useEffect, useState } from 'react';
import { startUpdateWatcher, subscribeUpdateNotice, reloadNow } from '../appUpdate';

export default function UpdateNotice() {
    const [notice, setNotice] = useState(null);
    useEffect(() => {
        const off = subscribeUpdateNotice(setNotice);
        const stop = startUpdateWatcher();
        return () => { off(); stop(); };
    }, []);
    if (!notice) return null;
    return (
        <div role="status" aria-live="polite"
            style={{ position: 'fixed', left: '50%', bottom: '16px', transform: 'translateX(-50%)', zIndex: 2000, width: 'max-content', maxWidth: '94vw', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: '12px', background: '#fff3cd', color: 'var(--ink)', border: '1px solid #e0b400', borderRadius: '6px', padding: '10px 16px', boxShadow: '0 4px 14px rgba(0,0,0,0.25)' }}>
            <span>
                <strong>MFF has been updated.</strong>{' '}
                {notice.manual ? 'Reload this page to use the new version.' : `This page will reload by itself. ${notice.reason}`}
            </span>
            <button type="button" onClick={reloadNow}
                style={{ padding: '5px 12px', borderRadius: '4px', border: '1px solid var(--brand)', background: 'var(--brand)', color: '#fff', cursor: 'pointer' }}>
                Reload now
            </button>
        </div>
    );
}
