// One person picker for every module (coreApi.ui.UserPicker): a searchable list, labelled "First Last (username)",
// sorted by first then last name (core's userOptions.js), fed by GET /directory (any logged-in user may call it).
//
//   <coreApi.ui.UserPicker value={userId} onChange={(id, user) => ...} includeNoLogin />                    single
//   <coreApi.ui.UserPicker mode="multi" value={[1, 2]} onChange={(ids, users) => ...} />                   several
//
// One person (single) is a searchable list. Several (multi) are the boxes of names (PeopleBoxes): the chosen ones in one
// box titled `label`, everyone else in the other; there `placeholder` is not used and `disabled` shows only the chosen.
//
// Props
//   mode            'single' (default) | 'multi'
//   value           user id (single) / array of ids (multi); null/'' = nobody
//   onChange        (id | ids, user | users) => void; single: (null, null) when cleared
//   mayOffer        (user) => false leaves that user out of those offered (the directory's row: { id, username, first_name,
//                   last_name, account_type, ... }). A rule only the server knows (who is a PI, who belongs to a lab) is
//                   asked of the module's own route: mayOffer={(u) => allowedIds.has(u.id)}. Somebody already chosen
//                   stays shown. The server must still check what is sent to it.
//   includeNoLogin  also offer active no-login contacts (PIs, students who never log in); default false = accounts that can log in
//   forMail         for choosing people to E-MAIL or notify (an "e-mail me when it ends" list): offers every active account
//                   that has an e-mail address, whatever its type (no-login contacts included, marked), and nobody without
//                   one. It makes includeNoLogin unnecessary; coreApi.notify() mails them all the same.
//   placeholder     text of the search box; label  optional text shown above
//   showUsername    default true = "First Last (username)"; false = "First Last" in the rows, the chip and its Remove label
//                   (the " - no login" / " (inactive)" tags stay; the search still matches the username). A user with no name still shows the username.
//   disabled, rememberAs (page-state key: the last choice is remembered per user when `value` is not given)
//   allowFreeText   (single mode) pick OR type: the last row of the list is `Use "<what you typed>" (not in the app)`.
//                   Choosing it reports onChange(null, null) and onTextChange(text); choosing a person clears the text
//                   (onTextChange('')). `text` is the typed name (controlled; remembered under `${rememberAs}.text`
//                   when rememberAs is used and `text` is not given). The text has no id and is never validated.
//   choices         your own list to choose from instead of core's directory, where a page has its own list (who may be
//                   assigned, the PIs): [{ id, name }] (kept in your order) or user rows [{ id, username, first_name,
//                   last_name, account_type }] (A to Z). mayOffer still applies; somebody already chosen stays shown.
// Only active accounts are offered for a new choice; a stored value that was disabled since is still shown (marked
// "inactive") so it is never silently dropped. Self-registrations awaiting approval never appear.
import React, { useEffect, useRef, useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import { userOptionLabel, userDisplayName, sortUsersByName } from '../userOptions';
import PeopleBoxes from './PeopleBoxes';

const NO_LOGIN = ' - no login';
const labelOf = (u, showUsername = true) => `${showUsername ? userOptionLabel(u) : userDisplayName(u)}${u.account_type === 'no_login' ? NO_LOGIN : ''}${u.inactive ? ' (inactive)' : ''}`;

// the labels of chosen people (looked up by id: a stored value may be outside the current search, or disabled since)
function useChosen(ids) {
    const [chosen, setChosen] = useState({});
    const idsKey = ids.join(',');
    useEffect(() => {
        const missing = ids.filter((id) => !chosen[id]);
        if (missing.length === 0) return undefined;
        let cancelled = false;
        (async () => {
            try {
                const res = await api.get('/directory', { params: { ids: missing.join(',') } });
                if (cancelled) return;
                const map = {};
                (res.data.users || []).forEach((u) => { map[u.id] = u; });
                setChosen((c) => ({ ...c, ...map }));
            } catch (_) { /* the id is shown as "User <id>" until it can be read */ }
        })();
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [idsKey]);
    return [chosen, setChosen];
}

// an entry of a page's own list may be { id, name } alone
const isUserRow = (u) => u.username !== undefined || u.first_name !== undefined;
const textOf = (u, showUsername = true) => (!isUserRow(u) && u.name ? u.name : labelOf(u, showUsername));
const ownList = (choices) => (choices.every(isUserRow) ? sortUsersByName(choices) : choices);

const offeredOnes = (users, mayOffer) => (typeof mayOffer === 'function' ? users.filter((u) => { try { return !!mayOffer(u); } catch (_) { return false; } }) : users);

function SeveralPeople({ value, onChange, includeNoLogin = false, forMail = false, label, disabled = false, rememberAs, showUsername = true, mayOffer, choices }) {
    const [saved, setSaved] = usePageState(rememberAs || 'core.userPicker.unused', []);
    const [local, setLocal] = useState([]);                  // used when the parent gives no `value` and no rememberAs
    const current = value !== undefined ? value : (rememberAs ? saved : local);
    const selectedIds = (Array.isArray(current) ? current : []).map(Number).filter(Boolean);
    const [chosen] = useChosen(selectedIds);
    const [options, setOptions] = useState([]);
    const [error, setError] = useState('');
    const own = Array.isArray(choices);

    useEffect(() => {
        if (disabled || own) return undefined;
        let cancelled = false;
        api.get('/directory', { params: { search: '', type: 'users', includeNoLogin: includeNoLogin ? 1 : 0, ...(forMail ? { forMail: 1 } : {}) } })
            .then((res) => { if (!cancelled) { setOptions(sortUsersByName(res.data.users || [])); setError(''); } })
            .catch(() => { if (!cancelled) { setOptions([]); setError('Could not load people.'); } });
        return () => { cancelled = true; };
    }, [disabled, includeNoLogin, forMail, own]);

    const listed = own ? ownList(choices) : options;
    const known = new Map([...Object.values(chosen), ...listed].map((u) => [Number(u.id), u]));
    const change = (next) => {
        const ids = next.in.map((p) => Number(p.id));
        if (rememberAs) setSaved(ids); else setLocal(ids);
        if (onChange) onChange(ids, ids.map((id) => known.get(id)).filter(Boolean));
    };

    return (
        <div data-testid="user-picker">
            <PeopleBoxes boxes={[{ key: 'in', title: label || 'Chosen', empty: 'Nobody chosen.' }]} outTitle="Not chosen" readOnly={disabled}
                choices={offeredOnes(listed, mayOffer).map((u) => ({ type: 'user', id: Number(u.id), name: textOf(u, showUsername) }))}
                value={{ in: selectedIds.map((id) => ({ type: 'user', id, label: known.has(id) ? textOf(known.get(id), showUsername) : `User ${id}` })) }}
                onChange={change} />
            {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{error}</div>}
        </div>
    );
}

export default function UserPicker(props) {
    return props.mode === 'multi' ? <SeveralPeople {...props} /> : <OnePerson {...props} />;
}

function OnePerson({ value, onChange, includeNoLogin = false, forMail = false, placeholder = 'Search people', label, disabled = false, rememberAs, allowFreeText = false, text, onTextChange, showUsername = true, choices, mayOffer }) {
    const [saved, setSaved] = usePageState(rememberAs || 'core.userPicker.unused', null);
    const [local, setLocal] = useState(null);                // used when the parent gives no `value` and no rememberAs
    const current = value !== undefined ? value : (rememberAs ? saved : local);
    const selectedIds = (current === null || current === undefined || current === '' ? [] : [current]).map(Number).filter(Boolean);

    const freeText = allowFreeText;
    const [savedText, setSavedText] = usePageState(rememberAs ? `${rememberAs}.text` : 'core.userPicker.unusedText', '');
    const [localText, setLocalText] = useState('');
    const typedText = !freeText ? '' : (text !== undefined ? text : (rememberAs ? savedText : localText));
    const setTyped = (t) => {
        if (text === undefined) { if (rememberAs) setSavedText(t); else setLocalText(t); }
        if (onTextChange) onTextChange(t);
    };

    const [search, setSearch] = useState('');
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useState([]);
    const [chosen, setChosen] = useChosen(selectedIds);
    const [error, setError] = useState('');
    const seq = useRef(0);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    // the page's own list of who may be picked, filtered here
    const own = Array.isArray(choices);
    const term = search.trim().toLowerCase();
    const shown = offeredOnes(own ? ownList(choices).filter((u) => !term || textOf(u).toLowerCase().includes(term)) : options, mayOffer);

    // the choices, for the current search (debounced; a slow answer never overwrites a newer one)
    useEffect(() => {
        if (!open || own) return undefined;
        const mine = ++seq.current;
        const t = setTimeout(async () => {
            try {
                const res = await api.get('/directory', { params: { search: search.trim(), type: 'users', includeNoLogin: includeNoLogin ? 1 : 0, ...(forMail ? { forMail: 1 } : {}) } });
                if (mine !== seq.current) return;
                setOptions(sortUsersByName(res.data.users || []));
                setError('');
            } catch (_) {
                if (mine === seq.current) { setOptions([]); setError('Could not load people.'); }
            }
        }, search ? 250 : 0);
        return () => clearTimeout(t);
    }, [open, search, includeNoLogin, forMail, own]);

    const commit = (id, user) => {
        if (rememberAs) setSaved(id); else setLocal(id);
        if (onChangeRef.current) onChangeRef.current(id, user);
    };
    const useTyped = () => {
        const t = search.trim();
        if (!t) return;
        commit(null, null);
        setTyped(t);
        setOpen(false);
        setSearch('');
    };
    const pick = (user) => {
        if (typedText) setTyped('');
        setChosen((c) => ({ ...c, [user.id]: user }));
        commit(user.id, user);
        setOpen(false);
        setSearch('');
    };
    const remove = () => commit(null, null);

    return (
        <div style={{ maxWidth: '420px' }} data-testid="user-picker">
            {label && <div style={{ fontSize: '13px', marginBottom: '4px' }}>{label}</div>}
            {(selectedIds.length > 0 || !!typedText) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }} aria-label="Chosen people">
                    {typedText && selectedIds.length === 0 && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '14px', backgroundColor: 'var(--warn-soft)', color: 'var(--ink)', fontSize: '12px' }}>
                            {typedText} (not in the app)
                            {!disabled && <button type="button" onClick={() => setTyped('')} aria-label={`Remove ${typedText}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--status-warn)', fontSize: '14px', lineHeight: 1 }}>×</button>}
                        </span>
                    )}
                    {selectedIds.map((id) => {
                        const u = chosen[id] || (own && choices.find((c) => Number(c.id) === Number(id)));
                        const name = u && (!isUserRow(u) && u.name ? u.name : (showUsername ? userOptionLabel(u) : userDisplayName(u)));
                        return (
                            <span key={id} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '3px 10px', borderRadius: '14px', backgroundColor: 'var(--surface-hover)', color: 'var(--brand)', fontSize: '12px' }}>
                                {u ? textOf(u, showUsername) : `User ${id}`}
                                {!disabled && <button type="button" onClick={remove} aria-label={`Remove ${name || id}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--brand)', fontSize: '14px', lineHeight: 1 }}>×</button>}
                            </span>
                        );
                    })}
                </div>
            )}
            {!disabled && ((selectedIds.length === 0 && !typedText) || open) && (
                <div>
                    <input type="search" value={search} placeholder={placeholder} aria-label={label || placeholder}
                        onFocus={() => setOpen(true)} onChange={(e) => { setSearch(e.target.value); setOpen(true); }}
                        style={{ width: '100%', padding: '6px', boxSizing: 'border-box' }} />
                    {open && (
                        <ul role="listbox" style={{ listStyle: 'none', margin: '2px 0 0', padding: 0, maxHeight: '220px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: '4px', backgroundColor: 'var(--surface)' }}>
                            {error && <li role="alert" style={{ padding: '6px 8px', color: 'var(--danger)', fontSize: '13px' }}>{error}</li>}
                            {!error && shown.length === 0 && !(freeText && search.trim()) && <li style={{ padding: '6px 8px', color: 'var(--ink-muted)', fontSize: '13px' }}>No match.</li>}
                            {shown.map((u) => (
                                <li key={u.id} role="option" aria-selected={selectedIds.includes(u.id)}>
                                    <button type="button" onClick={() => pick(u)}
                                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px', border: 'none', borderBottom: '1px solid var(--surface-alt)', cursor: 'pointer', backgroundColor: selectedIds.includes(u.id) ? 'var(--surface-hover)' : 'transparent' }}>
                                        {textOf(u, showUsername)}
                                    </button>
                                </li>
                            ))}
                            {freeText && search.trim() && (
                                <li role="option" aria-selected={false}>
                                    <button type="button" onClick={useTyped}
                                        style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 8px', border: 'none', cursor: 'pointer', backgroundColor: 'var(--warn-soft)' }}>
                                        {`Use "${search.trim()}" (not in the app)`}
                                    </button>
                                </li>
                            )}
                        </ul>
                    )}
                </div>
            )}
            {!disabled && (selectedIds.length > 0 || !!typedText) && !open && (
                <button type="button" onClick={() => setOpen(true)} style={{ padding: '3px 10px', border: '1px solid var(--line)', backgroundColor: 'var(--surface)', borderRadius: '4px', cursor: 'pointer', fontSize: '12px' }}>Change</button>
            )}
        </div>
    );
}
