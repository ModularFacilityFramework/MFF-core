import React, { useState, useEffect } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';

// "Create No-Login User": a record-only person (PhD student, supervisor, PI ...) with a name, an email and
// optionally a group. No password, cannot sign in or reset a password, no email is sent. They can be picked in
// groups and by modules. To let them log in later, edit them and set Account type to Standard (with a password).
// Required, like the old app: username, first name, last name, email.
const EMPTY = {
    username: '', first_name: '', last_name: '', email: '', group_id: '', job_position_id: '',
    university: '', company: '', faculty: '', institute: '', building: '', room: '', phone_number: '',
    profile_link: '', linkedin_link: '', group_website: ''
};

const FIELDS = [
    ['university', 'University / affiliation'], ['company', 'Company'], ['faculty', 'Faculty'], ['institute', 'Institute'],
    ['building', 'Building'], ['room', 'Room'], ['phone_number', 'Phone number'],
    ['profile_link', 'Profile link', 'url'], ['linkedin_link', 'LinkedIn link', 'url'], ['group_website', 'Group website', 'url']
];
const input = { width: '100%', padding: '8px', marginBottom: '10px' };

// Case-insensitive duplicate check against the users already loaded (the server checks again).
export function findDuplicate(form, users) {
    const username = form.username.trim().toLowerCase();
    const email = form.email.trim().toLowerCase();
    const list = users || [];
    if (username && list.some(u => String(u.username || '').toLowerCase() === username)) return 'This username is already taken.';
    if (email && list.some(u => String(u.email || '').toLowerCase() === email)) return 'A user with this email already exists.';
    return '';
}

function CreateNoLoginUser({ users, groups, jobPositions, onCreated, onCancel }) {
    // The typed-in form is a draft that survives leaving the page / a reload (pageState.js); cleared on save or Cancel.
    const [form, setForm, resetForm] = usePageState('core.users.noLoginDraft', EMPTY);
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);

    const change = (e) => setForm(prev => ({ ...prev, [e.target.name]: e.target.value }));
    const cancel = () => { resetForm(); onCancel(); };

    // A remembered group / job position that no longer exists is dropped quietly (nothing to pick it from).
    useEffect(() => {
        const gone = (id, list) => id !== '' && id != null && Array.isArray(list) && list.length > 0 && !list.some((x) => String(x.id) === String(id));
        if (gone(form.group_id, groups) || gone(form.job_position_id, jobPositions)) {
            setForm((prev) => ({
                ...prev,
                group_id: gone(prev.group_id, groups) ? '' : prev.group_id,
                job_position_id: gone(prev.job_position_id, jobPositions) ? '' : prev.job_position_id
            }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [groups, jobPositions, form.group_id, form.job_position_id]);
    const duplicate = findDuplicate(form, users);

    const save = async (e) => {
        if (e && e.preventDefault) e.preventDefault();
        setError('');
        if (!form.username.trim() || !form.first_name.trim() || !form.last_name.trim() || !form.email.trim()) {
            setError('Username, first name, last name and email are required.');
            return;
        }
        if (duplicate) { setError(duplicate); return; }
        setSaving(true);
        try {
            await api.post('/users/no-login', form);
            resetForm();
            onCreated();
        } catch (err) {
            setError((err.response && err.response.data && err.response.data.message) || 'Failed to create the user. Please try again.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div style={{ padding: '20px', maxWidth: '800px' }}>
            <h2>Create No-Login User</h2>
            <p style={{ color: 'var(--ink-muted)' }}>
                A record-only person (for example a PhD student, supervisor or PI). They have no password, cannot sign in
                and no email is sent. They can be added to groups and picked in modules.
            </p>
            {error && <div style={{ color: 'var(--danger)', marginBottom: '15px' }}>{error}</div>}
            <form onSubmit={save}>
                <label htmlFor="nl-username">Username *</label>
                <input id="nl-username" name="username" value={form.username} onChange={change} style={input} />
                {duplicate && form.username.trim() && duplicate.includes('username') && <div style={{ color: 'var(--danger)', marginTop: '-6px', marginBottom: '8px' }}>{duplicate}</div>}
                <label htmlFor="nl-first">First name *</label>
                <input id="nl-first" name="first_name" value={form.first_name} onChange={change} style={input} />
                <label htmlFor="nl-last">Last name *</label>
                <input id="nl-last" name="last_name" value={form.last_name} onChange={change} style={input} />
                <label htmlFor="nl-email">Email *</label>
                <input id="nl-email" name="email" type="email" value={form.email} onChange={change} style={input} />
                {duplicate && form.email.trim() && duplicate.includes('email') && <div style={{ color: 'var(--danger)', marginTop: '-6px', marginBottom: '8px' }}>{duplicate}</div>}
                <label htmlFor="nl-group">Group</label>
                <select id="nl-group" name="group_id" value={form.group_id} onChange={change} style={input}>
                    <option value="">No group</option>
                    {(groups || []).map(g => <option key={g.id} value={g.id}>{g.group_name}</option>)}
                </select>
                <label htmlFor="nl-job">Job position</label>
                <select id="nl-job" name="job_position_id" value={form.job_position_id} onChange={change} style={input}>
                    <option value="">None</option>
                    {(jobPositions || []).map(j => <option key={j.id} value={j.id}>{j.name}</option>)}
                </select>
                {FIELDS.map(([name, label, type]) => (
                    <div key={name}>
                        <label htmlFor={`nl-${name}`}>{label}</label>
                        <input id={`nl-${name}`} name={name} type={type || 'text'} value={form[name]} onChange={change} style={input} />
                    </div>
                ))}
                <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                    <button type="button" onClick={cancel} style={{ padding: '10px 20px' }}>Cancel</button>
                    <button type="submit" disabled={saving} style={{ padding: '10px 20px', backgroundColor: 'var(--status-ok)', color: 'var(--on-chrome)', border: 'none' }}>
                        {saving ? 'Creating...' : 'Create No-Login User'}
                    </button>
                </div>
            </form>
        </div>
    );
}

export default CreateNoLoginUser;
