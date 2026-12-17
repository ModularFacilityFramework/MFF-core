// Reusable "share with people and groups" dialog (coreApi.ui.ShareDialog). It knows nothing about what is shared: the
// owner module passes how to read, add and remove grants. Candidates come from core's GET /directory (any logged-in user).
//
//   <coreApi.ui.ShareDialog title="Share P-0001" levels={[{value:'read',label:'Read'},{value:'write',label:'Write'}]}
//       loadGrants={() => [{type:'user'|'group', id, label, level}]}  (sync or async)
//       onGrant={({type, id, level}) => Promise}  onRevoke={({type, id}) => Promise}  onClose={() => ...} />
// The list reloads after every change. Rejections show the server message inside the dialog: the message of a failed
// request, else the message of the Error the module's own onGrant/onRevoke threw (core v0.1.349; before, any Error that
// was not a failed request showed "The change was not saved.").
// More props (core v0.1.349), all optional:
//   candidateFilter  (type 'user'|'group', candidate {id, label, ...}) => boolean   who may be offered under "Add"
//                    (e.g. only people with an account in the program shared with). People already shared with stay listed.
//   showGroups       false = no groups are offered (default true)
//   inline           true = a panel inside the page (no overlay, no close button); onClose is not used
// For core's own pages, which all add people this same way; not part of the module contract:
//   levels={[]}      no access levels: no level selects, onGrant gets level undefined
//   includeNoLogin   also offer no-login contacts, marked "- no login"
//   words            { current, empty, add, added, level, types: { <type>: word } }: other words than the sharing ones
//   disabled         the Add and Remove buttons are off (the page says why)
//   readOnly         only the list: nothing to add or remove
//   people           { users: [{id, label, account_type}], groups: [{id, label, type}] }: who may be offered, instead of
//                    GET /directory, for a page with its own rule about who may be added
//   grants           the list as the page holds it (a form's or a draft's), instead of loadGrants. A grant may say
//                    fixed (no Remove) or noLevel (no level select)
//   rowExtra         (grant) => something more on its line
//   heading          shown as the title instead of `title`;  children: shown under the title
import React, { useCallback, useEffect, useRef, useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';

const DEFAULT_LEVELS = [{ value: 'read', label: 'Read' }, { value: 'write', label: 'Write' }];
const errText = (err, fallback) => (err && err.response && err.response.data && (err.response.data.message || err.response.data.error))
    || (err && !err.isAxiosError && typeof err.message === 'string' && err.message.trim() ? err.message : fallback);

const SHARE_WORDS = { current: 'Shared with', empty: 'Not shared with anyone yet.', add: null, added: 'Shared' };

export default function ShareDialog({ title = 'Share', levels = DEFAULT_LEVELS, loadGrants, onGrant, onRevoke, onClose, rememberAs = 'core.shareDialog', candidateFilter, showGroups = true, inline = false, includeNoLogin = false, words, disabled = false, readOnly = false, people, grants: held, rowExtra, heading, children }) {
    const said = { ...SHARE_WORDS, ...words };
    const levelled = levels.length > 0;
    const [loaded, setGrants] = useState([]);
    const controlled = Array.isArray(held);
    const own = !!people;
    const grants = controlled ? held : loaded;
    const [loadError, setLoadError] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [search, setSearch] = usePageState(`${rememberAs}.search`, '');
    const [level, setLevel] = usePageState(`${rememberAs}.level`, levelled ? levels[0].value : '', levelled ? levels.map((l) => l.value) : ['']);
    const [candidates, setCandidates] = useState({ users: [], groups: [] });
    const seq = useRef(0);

    const reload = useCallback(async () => {
        if (controlled) return;
        try { setGrants((await loadGrants()) || []); setLoadError(''); }
        catch (err) { setLoadError(errText(err, 'Could not load who this is shared with.')); }
    }, [loadGrants, controlled]);
    useEffect(() => { reload(); }, [reload]);

    useEffect(() => {
        if (readOnly || own) return undefined;
        const mine = ++seq.current;
        const t = setTimeout(async () => {
            try {
                const res = await api.get('/directory', { params: { search: search.trim(), ...(includeNoLogin ? { includeNoLogin: 1 } : {}) } });
                if (mine === seq.current) setCandidates({ users: res.data.users || [], groups: res.data.groups || [] });
            } catch (_) { if (mine === seq.current) setCandidates({ users: [], groups: [] }); }
        }, search ? 250 : 0);
        return () => clearTimeout(t);
    }, [search, includeNoLogin, readOnly, own]);

    const run = (fn) => {
        setError('');
        const failed = (err) => setError(errText(err, 'The change was not saved.'));
        let out;
        try { out = fn(); } catch (err) { failed(err); return; }
        if (controlled && !(out && typeof out.then === 'function')) return;   // a form's or a draft's list: nothing to wait for
        setBusy(true);
        Promise.resolve(out).then(reload).catch(failed).finally(() => setBusy(false));
    };
    const has = (type, id) => grants.some((g) => g.type === type && String(g.id) === String(id));

    const typeWord = (type) => (said.types && said.types[type]) || type;
    const typeColumn = { fontSize: '11px', color: 'var(--ink-muted)', minWidth: '42px' };
    const candidateRow = (type, c) => (
        <li key={`${type}-${c.id}`} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', borderBottom: '1px solid var(--surface-alt)' }}>
            <span style={typeColumn}>{typeWord(type)}</span>
            <span style={{ flex: 1 }}>{c.label}{c.account_type === 'no_login' ? ' - no login' : ''}</span>
            <button type="button" disabled={disabled || busy || has(type, c.id)} onClick={() => run(() => onGrant({ type, id: c.id, level: levelled ? level : undefined }))}
                style={{ padding: '3px 10px', border: 'none', borderRadius: '4px', backgroundColor: 'var(--brand)', color: 'white', cursor: 'pointer', opacity: has(type, c.id) ? 0.4 : 1 }}>
                {has(type, c.id) ? said.added : 'Add'}
            </button>
        </li>
    );

    const offered = (type, list) => (typeof candidateFilter === 'function' ? list.filter((c) => { try { return !!candidateFilter(type, c); } catch (_) { return false; } }) : list);
    const term = search.trim().toLowerCase();
    const matching = (list) => (list || []).filter((c) => !term || String(c.label).toLowerCase().includes(term));
    const offeredGroups = showGroups ? offered('group', own ? matching(people.groups) : candidates.groups) : [];
    const offeredUsers = offered('user', own ? matching(people.users) : candidates.users);

    const panel = (
            <div style={inline
                ? { backgroundColor: 'var(--surface)', borderRadius: '8px', padding: '12px', border: '1px solid var(--line)' }
                : { backgroundColor: 'var(--surface)', borderRadius: '8px', padding: '16px', width: 'min(560px, 94vw)', maxHeight: '86vh', overflow: 'auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <h3 style={{ margin: 0 }}>{heading || title}</h3>
                    {!inline && <button type="button" onClick={onClose} aria-label="Close" style={{ border: 'none', background: 'transparent', fontSize: '20px', cursor: 'pointer' }}>×</button>}
                </div>

                {children}
                {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginBottom: '8px' }}>{error}</div>}

                <h4 style={{ margin: '8px 0 4px' }}>{said.current}</h4>
                {loadError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{loadError}</div>}
                {!loadError && grants.length === 0 && <div style={{ color: 'var(--ink-muted)', fontSize: '13px' }}>{said.empty}</div>}
                <ul aria-label={said.current} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {grants.map((g) => (
                        <li key={`${g.type}-${g.id}`} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', borderBottom: '1px solid var(--surface-alt)' }}>
                            <span style={typeColumn}>{typeWord(g.type)}</span>
                            {rowExtra && rowExtra(g)}
                            <span style={{ flex: 1 }}>{g.label}</span>
                            {levelled && !readOnly && !g.noLevel && (
                                <select aria-label={`Level for ${g.label}`} value={g.level} disabled={disabled || busy} onChange={(e) => run(() => onGrant({ type: g.type, id: g.id, level: e.target.value }))}>
                                    {levels.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                                </select>
                            )}
                            {!readOnly && !g.fixed && <button type="button" disabled={disabled || busy} onClick={() => run(() => onRevoke({ type: g.type, id: g.id }))} style={{ padding: '3px 10px', border: '1px solid var(--danger)', color: 'var(--danger)', background: 'white', borderRadius: '4px', cursor: 'pointer' }}>Remove</button>}
                        </li>
                    ))}
                </ul>

                {!readOnly && (<>
                    <h4 style={{ margin: '14px 0 4px' }}>{said.add || 'Add people or groups'}</h4>
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '6px' }}>
                        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={showGroups ? 'Search name or group' : 'Search name'} aria-label={showGroups ? 'Search people and groups' : 'Search people'} style={{ flex: 1, padding: '6px' }} />
                        {levelled && (
                            <select aria-label={said.level || 'Access level for new shares'} value={level} onChange={(e) => setLevel(e.target.value)}>
                                {levels.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                            </select>
                        )}
                    </div>
                    <ul aria-label={said.add || 'Add people or groups'} style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: '200px', overflow: 'auto' }}>
                        {offeredGroups.map((c) => candidateRow(c.type || 'group', c))}
                        {offeredUsers.map((c) => candidateRow('user', c))}
                    </ul>
                    {offeredUsers.length === 0 && offeredGroups.length === 0 && <div style={{ color: 'var(--ink-muted)', fontSize: '13px' }}>No match.</div>}
                </>)}
            </div>
    );
    if (inline) return <div role="group" aria-label={title}>{panel}</div>;
    return (
        <div role="dialog" aria-modal="true" aria-label={title} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            {panel}
        </div>
    );
}
