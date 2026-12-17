// Reusable "share with people and groups" dialog (coreApi.ui.ShareDialog). It knows nothing about what is shared: the
// owner module passes how to read, add and remove grants. Candidates come from core's GET /directory (any logged-in user).
//
//   <coreApi.ui.ShareDialog title="Share P-0001" levels={[{value:'read',label:'Read'},{value:'write',label:'Write'}]}
//       loadGrants={() => [{type:'user'|'group', id, label, level}]}  (sync or async)
//       onGrant={({type, id, level}) => Promise}  onRevoke={({type, id}) => Promise}  onClose={() => ...} />
// It is drawn as the boxes of names (PeopleBoxes): one box per level, the first level the big one (a click under "not
// shared with" adds there) and the others small above it, highest first; no levels = one box. A name is dragged to
// another box to change its level. The list reloads after every change. Rejections show the server message inside the
// dialog: the message of a failed request, else the message of the Error the module's own onGrant/onRevoke threw
// (core v0.1.349; before, any Error that was not a failed request showed "The change was not saved.").
// More props (core v0.1.349), all optional:
//   candidateFilter  (type 'user'|'group', candidate {id, label, ...}) => boolean   who may be offered
//                    (e.g. only people with an account in the program shared with). People already shared with stay listed.
//   showGroups       false = no groups are offered (default true)
//   inline           true = a panel inside the page (no overlay, no close button); onClose is not used
// Not part of the module contract: includeNoLogin (offer no-login contacts too), words { current, empty, add } (other
// titles), disabled (nothing moves), readOnly (only what is shared). rememberAs is accepted and not needed.
import React, { useCallback, useEffect, useState } from 'react';
import PeopleBoxes from './PeopleBoxes';

const DEFAULT_LEVELS = [{ value: 'read', label: 'Read' }, { value: 'write', label: 'Write' }];
const errText = (err, fallback) => (err && err.response && err.response.data && (err.response.data.message || err.response.data.error))
    || (err && !err.isAxiosError && typeof err.message === 'string' && err.message.trim() ? err.message : fallback);

const SHARE_WORDS = { current: 'Shared with', empty: 'Not shared with anyone yet.', add: 'Not shared with' };

export default function ShareDialog({ title = 'Share', levels = DEFAULT_LEVELS, loadGrants, onGrant, onRevoke, onClose, candidateFilter, showGroups = true, inline = false, includeNoLogin = false, words, disabled = false, readOnly = false }) {
    const said = { ...SHARE_WORDS, ...words };
    const levelled = levels.length > 0;
    const [grants, setGrants] = useState(null);       // null = not read yet
    const [loadError, setLoadError] = useState('');

    const reload = useCallback(async () => {
        try { setGrants((await loadGrants()) || []); setLoadError(''); }
        catch (err) { setLoadError(errText(err, 'Could not load who this is shared with.')); }
    }, [loadGrants]);
    useEffect(() => { reload(); }, [reload]);

    // the small boxes first, highest level first, then the big one of the first level
    const columns = levelled ? [...levels.slice(1).reverse(), levels[0]] : [null];
    const boxes = columns.map((level, i) => ({ key: `box${i}`, title: level ? level.label : said.current, main: i === columns.length - 1, empty: level ? 'Nobody' : said.empty }));
    const boxOf = (grant) => {
        const i = columns.findIndex((level) => level && level.value === grant.level);
        return boxes[i < 0 ? boxes.length - 1 : i].key;
    };
    const value = Object.fromEntries(boxes.map((box) => [box.key, (grants || []).filter((g) => boxOf(g) === box.key).map((g) => ({ type: g.type, id: g.id, label: g.label }))]));

    const change = async (next, { item, to }) => {
        if (to === null) await onRevoke({ type: item.type, id: item.id });
        else await onGrant({ type: item.type, id: item.id, level: columns[boxes.findIndex((b) => b.key === to)]?.value });
        await reload();
    };
    const mayOffer = typeof candidateFilter === 'function'
        ? (c) => { try { return !!candidateFilter(c.type, c.raw); } catch (_) { return false; } }
        : undefined;

    const panel = (
            <div style={inline
                ? { backgroundColor: 'var(--surface)', borderRadius: '8px', padding: '12px', border: '1px solid var(--line)' }
                : { backgroundColor: 'var(--surface)', borderRadius: '8px', padding: '16px', width: 'min(640px, 94vw)', maxHeight: '86vh', overflow: 'auto' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <h3 style={{ margin: 0 }}>{title}</h3>
                    {!inline && <button type="button" onClick={onClose} aria-label="Close" style={{ border: 'none', background: 'transparent', fontSize: '20px', cursor: 'pointer' }}>×</button>}
                </div>

                {levelled && <h4 style={{ margin: '8px 0 4px' }}>{said.current}</h4>}
                {loadError && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{loadError}</div>}
                {grants !== null && (
                    <PeopleBoxes boxes={boxes} outTitle={said.add || 'Not shared with'} value={value} onChange={change}
                        groups={showGroups} includeNoLogin={includeNoLogin} mayOffer={mayOffer} readOnly={readOnly} disabled={disabled} />
                )}
            </div>
    );
    if (inline) return <div role="group" aria-label={title}>{panel}</div>;
    return (
        <div role="dialog" aria-modal="true" aria-label={title} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
            {panel}
        </div>
    );
}
