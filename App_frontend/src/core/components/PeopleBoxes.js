// The boxes of names: who is in, and who is not (coreApi.ui.PeopleBoxes). With the single UserPicker it is the only way
// people are chosen in MFF, so it is changed here and nowhere else. Chips carry their type's icon; a click in "not in"
// adds, a click in a box takes out, and chips are dragged between the boxes. No question is asked.
//
// One box = two boxes side by side (in, not in). Two boxes or more = the boxes above (the `main` one big, the others
// small) and "not in" under them; a click in "not in" adds to the main box.
//
//   <coreApi.ui.PeopleBoxes boxes={[{ key: 'in', title: 'In this group' }]} outTitle="Not in this group"
//       value={{ in: [{ type: 'user', id: 4, label: 'Ann Person (ann)' }] }}
//       onChange={(value, { item, from, to }) => ...} />                       saved at once, or read by a form's own Save
//
//   <coreApi.ui.PeopleBoxes boxes={[{ key: 'admins', title: 'Administrators' }, { key: 'users', title: 'Users', main: true }]}
//       saved={{ admins: [], users: [] }} onSave={(value) => api.put(...)} rememberAs="moduleId.page.who:12" />   with Save
//
// boxes      [{ key, title, main, max, empty, hint, locked, lockedHint, accepts }]: `key` without ':', not 'available'.
//            main = where a click adds (default: the last box); max = how many fit (the one there moves to the main box);
//            empty = text of an empty box; hint = its chips' tooltip; locked = names always in it, never removable.
//            accepts(entry) => false: that name cannot be put into this box (a box of PIs only, say).
// outTitle, outEmpty, outHint: the same of the "not in" box.
// value      { <key>: [{ type: 'user'|'group'|'equipment'|'role', id, label, fixed }] }. `label` is shown when the entry
//            is not among the choices (a disabled account): nobody on a list is left out. fixed = cannot be moved.
// onChange   (value, { item: { type, id }, from, to }): from / to are box keys, null = "not in". May return a promise:
//            the boxes wait for it and show why it failed.
// saved, onSave(value), rememberAs: instead of value / onChange. What is in the boxes is a draft, kept per user and said
//            to be unsaved, until Save. onSave may return a promise; a failure (or false) keeps the draft.
//            saveLabel, busyLabel, busyText, unsavedText: the words; busy = the page is still saving.
// An entry is { type, id, name }, and from core's list also `raw`, the directory's own row. A type of the page's own
// (given in `extra` or `choices`, such as { type: 'everyone', id: 0, name: 'Everyone' }) is shown without an icon.
// Who may be chosen: by default core's list of people (GET /directory: every active account that signs in, no-login
//   contacts too with includeNoLogin, marked; forMail = everyone with an e-mail address), with `groups` the groups as
//   well, and `extra` entries of the page's own ([{ type, id, name }]: roles, equipment groups). `choices` replaces all
//   of that with the page's own list. mayOffer(entry) => false leaves one out of "not in".
// readOnly   only what is in the boxes: nothing can be moved. disabled: shown, but nothing moves.
// note       text under the boxes;  children: under the Save button.
import React, { useEffect, useState } from 'react';
import api from '../api/client';
import ChipArea, { GREEN, RED, lockedChipStyle } from '../setup/access/ChipArea';
import { TYPE_ICON, LOCK_ICON } from '../setup/access/types';
import { usePageState } from '../hooks/usePageState';
import { getPageState } from '../pageState';
import { userOptionLabel } from '../userOptions';

const AVAILABLE = 'available';
const NOTHING = [];
const keyOf = (item) => `${item.type}:${item.id}`;     // an id goes back to the page as it came (number or text)
const signature = (list) => JSON.stringify((list || NOTHING).map(keyOf).sort());
const sameValue = (boxes, a, b) => boxes.every((box) => signature(a[box.key]) === signature(b[box.key]));
const errText = (err) => err?.response?.data?.message || err?.response?.data?.error
    || (err && !err.isAxiosError && typeof err.message === 'string' && err.message.trim() ? err.message : 'The change was not saved.');
const small = { display: 'block', color: 'var(--ink-muted)', fontSize: '11px' };
const row = { display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'stretch' };

// Core's own list of people (and groups), complete.
function useCoreChoices(wanted, { groups, includeNoLogin, forMail }) {
    const [state, setState] = useState({ list: NOTHING, error: '' });
    useEffect(() => {
        if (!wanted) return undefined;
        let live = true;
        api.get('/directory', { params: { ...(groups ? {} : { type: 'users' }), ...(includeNoLogin ? { includeNoLogin: 1 } : {}), ...(forMail ? { forMail: 1 } : {}) } })
            .then((res) => {
                if (!live) return;
                setState({
                    list: [
                        ...(groups ? res.data.groups || [] : []).map((g) => ({ type: 'group', id: g.id, name: g.label, raw: g })),
                        ...(res.data.users || []).map((u) => ({ type: 'user', id: u.id, name: `${u.label || userOptionLabel(u)}${u.account_type === 'no_login' ? ' - no login' : ''}`, raw: u }))
                    ],
                    error: ''
                });
            })
            .catch(() => { if (live) setState({ list: NOTHING, error: 'Could not load the people.' }); });
        return () => { live = false; };
    }, [wanted, groups, includeNoLogin, forMail]);
    return state;
}

export default function PeopleBoxes({
    boxes, outTitle = 'Not added', outEmpty = 'Nobody left to add', outHint,
    value, onChange, saved, onSave, rememberAs, saveLabel = 'Save', busy = false, busyLabel = 'Saving…', busyText, unsavedText = 'Unsaved changes',
    choices, groups = false, extra = NOTHING, includeNoLogin = false, forMail = false, mayOffer,
    readOnly = false, disabled = false, note, children, style
}) {
    const drafting = !!onSave;
    const core = useCoreChoices(!choices && !readOnly, { groups, includeNoLogin, forMail });
    const offered = choices || [...extra, ...core.list];

    const validDraft = (kept) => kept === null || (!!kept && boxes.every((box) => Array.isArray(kept[box.key])
        && kept[box.key].every((g) => !!g && typeof g.type === 'string' && typeof g.id === 'number' && typeof g.label === 'string')));
    const [draft, setDraft, clearDraft] = usePageState(rememberAs || 'core.peopleBoxes.unused', null, validDraft);
    const [waiting, setWaiting] = useState(false);
    const [error, setError] = useState('');

    const current = (drafting ? draft || saved : value) || {};
    const listOf = (key) => current[key] || NOTHING;
    const dirty = drafting && !!draft && !sameValue(boxes, draft, saved || {});
    const saving = drafting && (busy || waiting);
    const still = readOnly || disabled;
    const main = boxes.find((box) => box.main) || boxes[boxes.length - 1];

    const nameOf = new Map(offered.map((c) => [keyOf(c), c.name]));
    const shown = (item) => nameOf.get(keyOf(item)) || item.label || `${item.type} ${item.id}`;
    const inABox = new Set(boxes.flatMap((box) => listOf(box.key).map(keyOf)));
    const pool = offered.filter((c) => !inABox.has(keyOf(c)) && (!mayOffer || mayOffer(c)));

    // from box `source` to box `to`; either may be null, "not in". Only the box it was taken from loses it (someone can
    // be in two boxes). What is dragged here from another set of boxes is added, and only if it is offered here.
    const move = (type, id, source, to) => {
        if (still || (!drafting && waiting)) return;
        const key = keyOf({ type, id });
        const holds = (boxKey) => listOf(boxKey).find((g) => keyOf(g) === key);
        const item = source && source !== AVAILABLE ? holds(source) : null;
        const from = item ? source : null;
        if (item?.fixed || (!from && (!to || holds(to) || !offered.some((c) => keyOf(c) === key && (!mayOffer || mayOffer(c)))))) return;
        const entry = offered.find((c) => keyOf(c) === key);
        const known = item || entry;
        const itsId = known ? known.id : id;       // a dragged chip only carries the id as a number
        const accepting = boxes.find((box) => box.key === to)?.accepts;
        if (accepting && !accepting(entry || { type, id: itsId, name: item?.label })) return;
        const next = Object.fromEntries(boxes.map((box) => [box.key, box.key === from ? listOf(box.key).filter((g) => keyOf(g) !== key) : listOf(box.key)]));
        const target = boxes.find((box) => box.key === to);
        if (target && !next[to].some((g) => keyOf(g) === key)) {
            if (target.max && next[to].length >= target.max) {
                if (main !== target) next[main.key] = [...next[main.key], ...next[to]];
                next[to] = [];
            }
            next[to] = [...next[to], { type, id: itsId, label: nameOf.get(key) || item?.label || key }];
        }
        setError('');
        if (drafting) { setDraft(next); return; }
        const out = onChange(next, { item: { type, id: itsId }, from, to });
        if (out && typeof out.then === 'function') {
            setWaiting(true);
            out.catch((err) => setError(errText(err))).finally(() => setWaiting(false));
        }
    };

    const save = async () => {
        const sent = current;
        setWaiting(true);
        setError('');
        try {
            const done = await onSave(sent);
            // the boxes can be changed again while this runs: that newer draft is not sent yet, so it is kept
            if (done !== false && sameValue(boxes, getPageState(rememberAs) || sent, sent)) clearDraft();
        } catch (err) {
            setError(errText(err));
        } finally {
            setWaiting(false);
        }
    };

    const box = (b) => {
        const list = listOf(b.key);
        const locked = [...(b.locked || NOTHING).map((name) => ({ key: `locked:${name}`, text: name })),
            ...list.filter((g) => still || g.fixed).map((g) => ({ key: keyOf(g), text: shown(g), icon: g.fixed && !still ? LOCK_ICON : TYPE_ICON[g.type] || '' }))];
        return (
            <ChipArea key={b.key} title={b.title} color={RED} dragKind={b.key} emptyText={b.empty || 'None'}
                style={boxes.length > 1 ? (b === main ? { flex: 3, minHeight: '90px' } : { flex: 1 }) : undefined}
                hint={b.hint || (boxes.length > 1 ? 'Click to remove (or drag to another box)' : `Click to remove (or drag to ${outTitle})`)}
                items={still ? NOTHING : list.filter((g) => !g.fixed).map((g) => ({ type: g.type, id: g.id, name: shown(g) }))}
                lockedChips={locked.length ? (
                    <div>
                        {locked.map((g) => (
                            <span key={g.key} style={lockedChipStyle} title={b.lockedHint}>
                                {g.icon ?? LOCK_ICON} {g.text}
                            </span>
                        ))}
                    </div>
                ) : null}
                onClickItem={(type, id) => move(type, id, b.key, null)} onDropItem={(type, id, from) => move(type, id, from, b.key)} />
        );
    };
    const others = boxes.filter((b) => b !== main);
    const out = !readOnly && (
        <ChipArea title={outTitle} color={GREEN} dragKind={AVAILABLE} pool emptyText={outEmpty} items={pool}
            hint={outHint || (boxes.length > 1 ? `Click to add to ${main.title} (or drag to ${others.map((b) => b.title).join(', ')})` : `Click to add (or drag to ${main.title})`)}
            onClickItem={(type, id) => move(type, id, null, main.key)} onDropItem={(type, id, from) => move(type, id, from, null)} />
    );

    return (
        <div style={disabled ? { ...style, opacity: 0.6 } : style}>
            {boxes.length > 1 ? (
                <>
                    <div style={{ ...row, marginBottom: readOnly ? 0 : '12px' }}>{boxes.map(box)}</div>
                    {out && <div style={{ display: 'flex' }}>{out}</div>}
                </>
            ) : <div style={row}>{boxes.map(box)}{out}</div>}
            {core.error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{core.error}</div>}
            {note && <span style={small}>{note}</span>}
            {drafting && (
                <div style={{ margin: '10px 0', display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                    <button type="button" disabled={saving || disabled} onClick={save} style={dirty ? { fontWeight: 'bold' } : undefined}>
                        {saving ? busyLabel : saveLabel}
                    </button>
                    {saving && busyText && <span role="status">{busyText}</span>}
                    {dirty && !saving && <span role="status" style={{ color: 'var(--warning, var(--status-warn))', fontWeight: 'bold' }}>{unsavedText}</span>}
                </div>
            )}
            {error && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px' }}>{error}</div>}
            {children}
        </div>
    );
}
