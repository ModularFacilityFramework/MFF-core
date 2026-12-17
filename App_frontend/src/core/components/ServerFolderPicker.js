// Pick a folder on the server instead of typing its path (coreApi.ui.ServerFolderPicker): a dialog that shows the
// sub-folders under /home, with breadcrumbs, up and down, and "Choose this folder". The module renders it while it is
// open and closes it itself.
//
//   {adding && <coreApi.ui.ServerFolderPicker endpoint="/mx/server-folders" rememberAs="mx.rawdata.addFolder"
//       onChoose={async (path) => { await coreApi.apiPost('/mx/folders', { path }); setAdding(false); }}
//       onCancel={() => setAdding(false)} />}
//
// endpoint: a GET route of the module that answers like coreApi.serverFolders (its route(), or its own around list()).
// onChoose(path): the folder shown. It may return a promise; a rejection is shown in the dialog, which stays open. The
//   module's backend must check the path again (coreApi.serverFolders.check): a browser can send anything.
// rememberAs: 'moduleId.page.what', where the last folder opened (per user) and the sort are kept; at most 100
//   characters. Optional title and chooseLabel.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import { useSortedRows } from '../tables/useSortedRows';
import SortHeader from '../tables/SortHeader';

const ROOT = '/home';
const COLUMNS = { name: (folder) => folder.name };
const GONE = new Set(['not_found', 'denied']);
const isHomePath = (p) => typeof p === 'string' && (p === ROOT || p.startsWith(`${ROOT}/`));
const defaultKey = (endpoint) => `core.folderPicker.${String(endpoint).replace(/[^A-Za-z0-9_-]+/g, '.').replace(/^\./, '')}`.slice(0, 100);

const serverText = (err) => {
    const data = err && err.response && err.response.data;
    return (data && (data.error || data.message)) || '';
};

const button = { padding: '5px 12px', borderRadius: '4px', border: '1px solid var(--line)', background: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer' };
const primary = { ...button, border: '1px solid var(--brand)', background: 'var(--brand)', color: 'var(--on-chrome)' };
const link = { border: 'none', background: 'none', padding: '2px 3px', color: 'var(--brand)', cursor: 'pointer', font: 'inherit' };

export default function ServerFolderPicker({
    endpoint, onChoose, onCancel, title = 'Choose a folder', chooseLabel = 'Choose this folder', rememberAs
}) {
    const key = rememberAs || defaultKey(endpoint);
    const [saved, setSaved] = usePageState(`${key}.path`, ROOT, isHomePath);
    const savedAtOpening = useRef(saved);
    const [listing, setListing] = useState(null);   // { root, path, parent, folders, truncated }
    const [loading, setLoading] = useState(true);
    const [choosing, setChoosing] = useState(false);
    const [error, setError] = useState('');
    const latest = useRef(0);
    const mounted = useRef(true);
    const box = useRef(null);

    // restore: opening the remembered folder. If it cannot be shown any more, /home is shown instead; a folder that is
    // gone is not worth an error, a disk that does not answer is.
    const open = useCallback(async (path, { restore = false, notice = '' } = {}) => {
        const mine = ++latest.current;
        setLoading(true);
        setError(notice);
        try {
            const { data } = await api.get(endpoint, { params: { path } });
            if (mine !== latest.current) return;
            if (!data || !Array.isArray(data.folders) || typeof data.path !== 'string') throw new Error('unexpected answer');
            setListing(data);
            setSaved(data.path);
            setLoading(false);
        } catch (err) {
            if (mine !== latest.current) return;
            const reason = err && err.response && err.response.data && err.response.data.reason;
            if (restore && path !== ROOT && err.response) {
                open(ROOT, { notice: GONE.has(reason) ? '' : `${path}: ${serverText(err) || 'could not be read'}` });
                return;
            }
            setError(serverText(err) || 'The folders could not be loaded.');
            setLoading(false);
        }
    }, [endpoint, setSaved]);

    useEffect(() => {
        mounted.current = true;
        if (box.current) box.current.focus();
        open(savedAtOpening.current, { restore: true });
        return () => { mounted.current = false; latest.current += 1; };
    }, [open]);

    const choose = async () => {
        setChoosing(true);
        setError('');
        try {
            await onChoose(listing.path);
        } catch (err) {
            if (mounted.current) setError(serverText(err) || (!err.response && err.message) || 'The folder could not be used.');
        } finally {
            if (mounted.current) setChoosing(false);
        }
    };

    const table = useSortedRows(listing ? listing.folders : [], COLUMNS,
        { rememberAs: `${key}.table`, defaultSort: { column: 'name', direction: 'asc' } });

    const root = (listing && listing.root) || ROOT;
    const crumbs = [{ label: root, path: root }];
    if (listing) {
        listing.path.slice(root.length).split('/').filter(Boolean).reduce((before, name) => {
            const path = `${before}/${name}`;
            crumbs.push({ label: name, path });
            return path;
        }, root);
    }
    const busy = loading || choosing;

    return (
        <div style={{ position: 'fixed', inset: 0, backgroundColor: 'var(--shade)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            <div ref={box} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
                onKeyDown={(e) => { if (e.key === 'Escape' && !choosing) { e.stopPropagation(); onCancel(); } }}
                style={{ background: 'var(--surface)', color: 'var(--ink)', borderRadius: '6px', padding: '16px', width: 'min(640px, 94vw)', height: 'min(560px, 90vh)', display: 'flex', flexDirection: 'column', gap: '8px', outline: 'none', textAlign: 'left' }}>
                <h3 style={{ margin: 0 }}>{title}</h3>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                    <button type="button" style={{ ...button, opacity: listing && listing.parent && !busy ? 1 : 0.5 }}
                        disabled={busy || !listing || !listing.parent} onClick={() => open(listing.parent)}>
                        ↑ Up
                    </button>
                    <nav aria-label="Folder path" style={{ flex: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', paddingTop: '3px', overflowWrap: 'anywhere' }}>
                        {crumbs.map((c, i) => (
                            <React.Fragment key={c.path}>
                                {i > 0 && <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>/</span>}
                                {i === crumbs.length - 1
                                    ? <strong aria-current="location" style={{ padding: '2px 3px' }}>{c.label}</strong>
                                    : <button type="button" style={link} disabled={busy} onClick={() => open(c.path)}>{c.label}</button>}
                            </React.Fragment>
                        ))}
                    </nav>
                </div>
                {error && <div role="alert" style={{ color: 'var(--danger)', background: 'var(--danger-soft)', borderRadius: '4px', padding: '6px 10px', overflowWrap: 'anywhere' }}>{error}</div>}
                <div style={{ flex: 1, overflow: 'auto', border: '1px solid var(--line)', borderRadius: '4px' }} aria-busy={loading}>
                    {listing && listing.folders.length > 0 && (
                        <table style={{ width: '100%', borderCollapse: 'collapse', opacity: loading ? 0.5 : 1 }}>
                            <thead>
                                <tr>
                                    <SortHeader table={table} column="name" style={{ textAlign: 'left', padding: '6px 10px', position: 'sticky', top: 0, background: 'var(--surface-alt)' }}>Folder</SortHeader>
                                </tr>
                            </thead>
                            <tbody>
                                {table.rows.map((folder) => (
                                    <tr key={folder.path}>
                                        <td style={{ borderTop: '1px solid var(--surface-alt)', padding: 0 }}>
                                            <button type="button" disabled={busy} onClick={() => open(folder.path)}
                                                style={{ ...link, color: 'var(--ink)', display: 'block', width: '100%', textAlign: 'left', padding: '6px 10px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                                                <span aria-hidden="true">📁 </span>{folder.name}
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    {loading && !listing && <p style={{ margin: '10px' }}>Loading…</p>}
                    {!loading && listing && listing.folders.length === 0 && <p style={{ margin: '10px', color: 'var(--ink-muted)' }}>No folders in here.</p>}
                </div>
                {listing && listing.truncated && <small style={{ color: 'var(--ink-muted)' }}>This folder has too many sub-folders: only the first {listing.folders.length} are shown.</small>}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                    <button type="button" style={button} disabled={choosing} onClick={onCancel}>Cancel</button>
                    <button type="button" style={{ ...primary, opacity: listing && !busy ? 1 : 0.5 }} disabled={busy || !listing} onClick={choose}>
                        {chooseLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}
