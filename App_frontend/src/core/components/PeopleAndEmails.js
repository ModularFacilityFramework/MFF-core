// Who is told: people of the app (core's person picker) plus e-mail addresses typed for people who have no account
// (coreApi.ui.PeopleAndEmails, core v0.1.349). For a notification list: the module keeps `value` and, when it tells
// them, gives coreApi.notify(userIds, { ..., extraTo: emails }) on its server (the addresses of the people are taken by
// core from their ids; the module never sees them).
//
//   <coreApi.ui.PeopleAndEmails value={{ userIds: [1, 2], emails: ['a@b.org'] }} onChange={(v) => ...} />
//
// Props
//   value        { userIds: number[], emails: string[] } (controlled). Without it, the choice is kept in this component and,
//                with rememberAs, remembered per user (page state)
//   onChange     ({ userIds, emails }) => void, called with the whole new value
//   label        text above the box; peopleLabel / emailLabel: the two sub-labels
//   disabled, placeholder: as UserPicker (placeholder is the people search box). People are always picked for e-mail
//                (UserPicker forMail): every active account with an address, no-login contacts included; includeNoLogin is
//                accepted and no longer needed
//   maxEmails    default 20 (what coreApi.notify takes as extraTo)
//   rememberAs   page-state key
// An address is added when the person presses Enter, comma or space, leaves the box, or pastes a list; a text that is not
// an e-mail address stays in the box with a message and is never added. An address is kept once (capitals ignored).
import React, { useState } from 'react';
import UserPicker from './UserPicker';
import { usePageState } from '../hooks/usePageState';

// The same rule as the server's (moduleNotifyService.js): something@something.something, no spaces or ,;<>"'`
const ADDRESS = /^[^\s@,;<>"'`]+@[^\s@,;<>"'`]+\.[^\s@,;<>"'`]+$/;
const MAX_ADDRESS = 254;
export const isEmailAddress = (text) => typeof text === 'string' && text.length <= MAX_ADDRESS && ADDRESS.test(text);

/** "a@b.org, c@d.org; x" -> { valid: ['a@b.org', 'c@d.org'], invalid: ['x'] } (order kept, duplicates once, capitals ignored). */
export function readAddresses(text, already = []) {
    const seen = new Set(already.map((a) => a.toLowerCase()));
    const valid = [];
    const invalid = [];
    String(text || '').split(/[\s,;]+/).filter(Boolean).forEach((part) => {
        if (!isEmailAddress(part)) { invalid.push(part); return; }
        if (seen.has(part.toLowerCase())) return;
        seen.add(part.toLowerCase());
        valid.push(part);
    });
    return { valid, invalid };
}

export default function PeopleAndEmails({
    value, onChange, label, peopleLabel = 'People with an account', emailLabel = 'E-mail addresses (people without an account)',
    disabled = false, placeholder = 'Search people', maxEmails = 20, rememberAs
}) {
    const [saved, setSaved] = usePageState(rememberAs ? `${rememberAs}.value` : 'core.peopleAndEmails.unused', { userIds: [], emails: [] });
    const [local, setLocal] = useState({ userIds: [], emails: [] });
    const given = value !== undefined && value !== null;
    const current = given ? value : (rememberAs ? saved : local);
    const userIds = Array.isArray(current && current.userIds) ? current.userIds : [];
    const emails = Array.isArray(current && current.emails) ? current.emails : [];
    const [typed, setTyped] = usePageState(rememberAs ? `${rememberAs}.typed` : 'core.peopleAndEmails.unusedTyped', '');
    const [problem, setProblem] = useState('');

    const change = (next) => {
        if (!given) (rememberAs ? setSaved : setLocal)(next);
        if (onChange) onChange(next);
    };

    // Takes the addresses out of the text; what is not an address stays in the box. Returns whether the box is clean.
    const take = (text) => {
        const { valid, invalid } = readAddresses(text, emails);
        const room = Math.max(0, maxEmails - emails.length);
        const added = valid.slice(0, room);
        if (added.length) change({ userIds, emails: [...emails, ...added] });
        const leftOver = [...invalid, ...valid.slice(room)];
        if (valid.length > room) setProblem(`At most ${maxEmails} e-mail addresses.`);
        else if (invalid.length) setProblem(`${invalid.length === 1 ? `"${invalid[0]}" is` : `${invalid.map((i) => `"${i}"`).join(', ')} are`} not an e-mail address.`);
        else setProblem('');
        setTyped(leftOver.join(' '));
        return leftOver.length === 0;
    };

    const onKeyDown = (event) => {
        if (event.key === 'Enter' || event.key === ',' || event.key === ';' || event.key === ' ') {
            if (!typed.trim()) { if (event.key === 'Enter') event.preventDefault(); return; }
            event.preventDefault();
            take(typed);
        }
    };
    const onPaste = (event) => {
        const pasted = event.clipboardData && event.clipboardData.getData('text');
        if (pasted && /[\s,;]/.test(pasted.trim())) { event.preventDefault(); take(`${typed} ${pasted}`); }
    };
    const remove = (address) => { change({ userIds, emails: emails.filter((e) => e !== address) }); setProblem(''); };

    return (
        <div>
            {label && <div style={{ fontWeight: 600, marginBottom: '6px' }}>{label}</div>}
            <UserPicker mode="multi" label={peopleLabel} placeholder={placeholder} forMail disabled={disabled}
                value={userIds} onChange={(ids) => change({ userIds: ids, emails })} />
            <div style={{ marginTop: '10px' }}>
                <div style={{ fontSize: '13px', marginBottom: '4px' }}>{emailLabel}</div>
                {emails.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }} aria-label="Chosen e-mail addresses">
                        {emails.map((address) => (
                            <span key={address} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px', borderRadius: '12px', backgroundColor: 'var(--surface-alt)', border: '1px solid var(--line)', fontSize: '13px' }}>
                                {address}
                                {!disabled && <button type="button" onClick={() => remove(address)} aria-label={`Remove ${address}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--brand)', fontSize: '14px', lineHeight: 1 }}>×</button>}
                            </span>
                        ))}
                    </div>
                )}
                <input type="text" value={typed} disabled={disabled || emails.length >= maxEmails} aria-label={emailLabel}
                    placeholder="Type an address, then press Enter" aria-invalid={problem ? 'true' : undefined}
                    onChange={(e) => { setTyped(e.target.value); if (problem) setProblem(''); }} onKeyDown={onKeyDown} onPaste={onPaste}
                    onBlur={() => { if (typed.trim()) take(typed); }}
                    style={{ width: '100%', padding: '6px 8px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box' }} />
                {problem && <div role="alert" style={{ color: 'var(--danger)', fontSize: '13px', marginTop: '4px' }}>{problem}</div>}
            </div>
        </div>
    );
}
