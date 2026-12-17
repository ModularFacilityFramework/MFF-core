// Setup -> Suppliers: suppliers, their contacts and coloured supplier tags (coreApi.suppliers for modules).
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { useRoles } from '../hooks/useRoles';
import { usePageState } from '../hooks/usePageState';
import { useSortedRows } from '../tables/useSortedRows';
import { SortHeader } from '../tables/SortHeader';
import { HelpIcon, HelpTip } from '../userHelp/HelpIcon';
import { button, cell, danger, errorBox, field, labelStyle, primary, serverMessage } from '../components/plainStyles';

export const TAG_COLOURS = ['#e74c3c', '#e67e22', '#f1c40f', '#2ecc71', '#1abc9c', '#3498db', '#9b59b6', '#e91e63', '#607d8b', '#795548', '#6c757d', '#17a2b8', '#28a745', '#dc3545', '#fd7e14'];
const KEEPERS = ['developer', 'administrator', 'facility_manager', 'facility_staff'];
const DELETERS = ['developer', 'administrator', 'facility_manager'];

const EMPTY_CONTACT = { contact_name: '', role: '', email: '', phone: '', notes: '', is_primary: false };
const emptySupplier = () => ({ name: '', short_name: '', website: '', account_number: '', country: '', notes: '', is_active: 1, tag_ids: [], contacts: [{ ...EMPTY_CONTACT }] });
const draftOf = (s) => ({
    name: s.name, short_name: s.short_name || '', website: s.website || '', account_number: s.account_number || '', country: s.country || '', notes: s.notes || '',
    is_active: s.is_active ? 1 : 0, tag_ids: s.tags.map((t) => t.id),
    contacts: s.contacts.length
        ? s.contacts.map((c) => ({ id: c.id, contact_name: c.contact_name || '', role: c.role || '', email: c.email || '', phone: c.phone || '', notes: c.notes || '', is_primary: !!c.is_primary }))
        : [{ ...EMPTY_CONTACT }]
});

// A web address as a link, only ever to a web page (never javascript: and the like).
export const webLink = (website) => {
    const value = String(website || '').trim();
    if (/^https?:\/\//i.test(value)) return value;
    return /^[^\s:/]+\.[^\s:]+$/.test(value) ? `https://${value}` : null;
};

const searchText = (s) => [s.name, s.short_name, s.country, ...s.tags.map((t) => t.name), ...s.contacts.flatMap((c) => [c.contact_name, c.email])]
    .filter(Boolean).join('\n').toLowerCase();

const COLUMNS = {
    name: (s) => s.name,
    tags: (s) => s.tags.map((t) => t.name).join(', '),
    country: (s) => s.country,
    contacts: (s) => s.contacts.map((c) => c.contact_name || c.email || c.phone).join(', '),
    status: (s) => (s.is_active ? 'Active' : 'Inactive')
};

const Pill = ({ tag, on = true, ...rest }) => {
    const Element = rest.onClick ? 'button' : 'span';
    return (
        <Element {...(rest.onClick ? { type: 'button', 'aria-pressed': on } : {})} {...rest}
            style={{ display: 'inline-block', border: `1px solid ${tag.color}`, background: on ? tag.color : 'transparent', color: on ? 'var(--on-chrome)' : 'var(--ink)', borderRadius: '12px', padding: '1px 10px', fontSize: '12px', marginRight: '4px', marginBottom: '4px', cursor: rest.onClick ? 'pointer' : 'default', textShadow: on ? '0 0 2px var(--shadow)' : 'none' }}>
            {tag.name}
        </Element>
    );
};

// The list of supplier tags: add, rename, recolour, delete. Closed until asked for.
function TagManager({ tags, canDelete, act }) {
    const [open, setOpen] = usePageState('core.suppliers.tagsOpen', false);
    const [draft, setDraft, resetDraft] = usePageState('core.suppliers.tagDraft', { id: null, name: '', color: 'var(--ink-muted)' });
    const editing = draft.id != null && tags.some((t) => t.id === draft.id) ? draft.id : null;
    const save = (e) => {
        e.preventDefault();
        const body = { name: draft.name, color: draft.color };
        act(() => (editing ? api.put(`/suppliers/tags/${editing}`, body) : api.post('/suppliers/tags', body)), 'The tag could not be saved', resetDraft);
    };
    const remove = (tag) => {
        if (window.confirm(`Delete the tag "${tag.name}"? It will be removed from all suppliers.`)) {
            act(() => api.delete(`/suppliers/tags/${tag.id}`), 'The tag could not be deleted', resetDraft);
        }
    };
    return (
        <div style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '8px 12px', marginBottom: '12px' }}>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
                style={{ border: 0, background: 'transparent', color: 'var(--ink)', cursor: 'pointer', fontWeight: 'bold', padding: 0 }}>
                {open ? '▾' : '▸'} Supplier tags ({tags.length})
            </button>
            {open && (
                <div style={{ marginTop: '8px' }}>
                    <div>
                        {tags.map((tag) => <Pill key={tag.id} tag={tag} on title="Change this tag" onClick={() => setDraft({ id: tag.id, name: tag.name, color: tag.color })} />)}
                        {!tags.length && <span style={{ color: 'var(--ink-muted)', fontSize: '13px' }}>No supplier tags yet.</span>}
                    </div>
                    <form onSubmit={save} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginTop: '8px' }}>
                        <input aria-label="Supplier tag name" placeholder="New tag name…" maxLength={100} style={{ ...field, width: '200px' }}
                            value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                        <span role="group" aria-label="Colour">
                            {TAG_COLOURS.map((colour) => (
                                <button key={colour} type="button" aria-label={`Colour ${colour}`} aria-pressed={draft.color === colour} onClick={() => setDraft({ ...draft, color: colour })}
                                    style={{ width: '18px', height: '18px', borderRadius: '50%', background: colour, border: draft.color === colour ? '3px solid var(--ink)' : '1px solid var(--line)', marginRight: '3px', cursor: 'pointer', padding: 0, verticalAlign: 'middle' }} />
                            ))}
                        </span>
                        <button type="submit" style={primary} disabled={!draft.name.trim()}>{editing ? 'Save tag' : '+ Add tag'}</button>
                        {editing && <button type="button" style={button} onClick={resetDraft}>Cancel</button>}
                        {editing && canDelete && <button type="button" style={danger} onClick={() => remove(tags.find((t) => t.id === editing))}>Delete tag</button>}
                    </form>
                </div>
            )}
        </div>
    );
}

function SupplierForm({ form, tags, onChange, onSave, onCancel, saving, error }) {
    const draft = form.draft;
    const set = (changes) => onChange({ ...form, draft: { ...draft, ...changes } });
    const setContact = (index, changes) => set({ contacts: draft.contacts.map((c, i) => (i === index ? { ...c, ...changes } : c)) });
    const text = (key, label, extra = {}) => (
        <div style={{ marginBottom: '10px' }}>
            <label style={labelStyle} htmlFor={`supplier-${key}`}>{label}</label>
            <input id={`supplier-${key}`} style={field} value={draft[key]} onChange={(e) => set({ [key]: e.target.value })} {...extra} />
        </div>
    );
    return (
        <form onSubmit={onSave} aria-label={form.id ? 'Edit supplier' : 'Add supplier'}
            style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '16px', marginBottom: '16px' }}>
            <h4 style={{ marginTop: 0 }}>{form.id ? 'Edit supplier' : 'Add supplier'}</h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0 16px' }}>
                {text('name', 'Supplier name *', { required: true, maxLength: 255 })}
                {text('short_name', 'Short name', { maxLength: 100 })}
                {text('website', 'Website', { maxLength: 500, placeholder: 'https://www.example.com' })}
                {text('country', 'Country', { maxLength: 100 })}
                {text('account_number', 'Account number', { maxLength: 100 })}
                <div style={{ marginBottom: '10px' }}>
                    <label style={labelStyle} htmlFor="supplier-status">Status</label>
                    <select id="supplier-status" style={field} value={draft.is_active} onChange={(e) => set({ is_active: Number(e.target.value) })}>
                        <option value={1}>Active</option>
                        <option value={0}>Inactive</option>
                    </select>
                </div>
            </div>
            <div style={{ marginBottom: '10px' }}>
                <label style={labelStyle} htmlFor="supplier-notes">Notes</label>
                <textarea id="supplier-notes" rows={3} style={field} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
            </div>
            {tags.length > 0 && (
                <div style={{ marginBottom: '10px' }}>
                    <span style={labelStyle}><HelpTip module="core" tab="suppliers" tipKey="tags">Tags: what does this supplier sell?</HelpTip></span>
                    {tags.map((tag) => (
                        <Pill key={tag.id} tag={tag} on={draft.tag_ids.includes(tag.id)}
                            onClick={() => set({ tag_ids: draft.tag_ids.includes(tag.id) ? draft.tag_ids.filter((t) => t !== tag.id) : [...draft.tag_ids, tag.id] })} />
                    ))}
                </div>
            )}
            <span style={labelStyle}>Contacts</span>
            {draft.contacts.map((contact, index) => (
                <fieldset key={contact.id || `new-${index}`} style={{ border: '1px solid var(--line)', borderRadius: '4px', marginBottom: '8px' }}>
                    <legend style={{ fontSize: '12px' }}>Contact {index + 1}</legend>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '8px' }}>
                        {[['contact_name', 'Name', 'text', 255], ['role', 'Role / title', 'text', 150], ['email', 'E-mail', 'email', 255], ['phone', 'Phone', 'text', 60], ['notes', 'Contact notes', 'text', 10000]]
                            .map(([key, label, type, max]) => (
                                <input key={key} type={type} maxLength={max} aria-label={`${label}, contact ${index + 1}`} placeholder={label} style={field}
                                    value={contact[key]} onChange={(e) => setContact(index, { [key]: e.target.value })} />
                            ))}
                    </div>
                    <div style={{ marginTop: '6px', display: 'flex', gap: '8px' }}>
                        <button type="button" style={contact.is_primary ? primary : button} aria-pressed={contact.is_primary}
                            onClick={() => set({ contacts: draft.contacts.map((c, i) => ({ ...c, is_primary: i === index ? !c.is_primary : false })) })}>
                            {contact.is_primary ? '★ Primary' : 'Set primary'}
                        </button>
                        <button type="button" style={button} onClick={() => set({ contacts: draft.contacts.filter((_, i) => i !== index) })}>Remove contact</button>
                    </div>
                </fieldset>
            ))}
            <button type="button" style={button} onClick={() => set({ contacts: [...draft.contacts, { ...EMPTY_CONTACT }] })}>+ Add contact</button>
            {error && <div role="alert" style={{ ...errorBox, marginTop: '12px' }}>{error}</div>}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', marginTop: '12px' }}>
                <button type="button" style={button} onClick={onCancel}>Cancel</button>
                <button type="submit" style={primary} disabled={saving || !draft.name.trim()}>Save supplier</button>
            </div>
        </form>
    );
}

export default function SuppliersTab({ userData }) {
    const { hasAnyRole } = useRoles(userData);
    const canWrite = hasAnyRole(KEEPERS);
    const canDelete = hasAnyRole(DELETERS);
    const [suppliers, setSuppliers] = useState(null);
    const [tags, setTags] = useState([]);
    const [error, setError] = useState('');
    const [formError, setFormError] = useState('');
    const [saving, setSaving] = useState(false);
    const [search, setSearch] = usePageState('core.suppliers.search', '');
    const [tagFilter, setTagFilter] = usePageState('core.suppliers.tag', 0);
    const [showInactive, setShowInactive] = usePageState('core.suppliers.inactive', false);
    // the open form and what is typed in it: { id: null for a new one, draft }
    const [form, setForm, closeForm] = usePageState('core.suppliers.form', null);

    const load = useCallback(async () => {
        if (!canWrite) return;
        try {
            const [list, tagList] = await Promise.all([api.get('/suppliers'), api.get('/suppliers/tags')]);
            setSuppliers(list.data || []);
            setTags(tagList.data || []);
        } catch (err) {
            setError(serverMessage(err, 'The suppliers could not be read'));
        }
    }, [canWrite]);
    useEffect(() => { load(); }, [load]);
    // the supplier being edited is gone: close the form quietly
    useEffect(() => {
        if (suppliers && form?.id && !suppliers.some((s) => s.id === form.id)) closeForm();
    }, [suppliers, form, closeForm]);

    const wanted = search.trim().toLowerCase();
    const chosenTag = tags.some((t) => t.id === tagFilter) ? tagFilter : 0;
    const filtered = (suppliers || []).filter((s) => (showInactive || s.is_active)
        && (!chosenTag || s.tags.some((t) => t.id === chosenTag))
        && (!wanted || searchText(s).includes(wanted)));
    const table = useSortedRows(filtered, COLUMNS, { rememberAs: 'core.suppliers.table', defaultSort: { column: 'name', direction: 'asc' } });

    const act = async (work, failed, after) => {
        try {
            await work();
            setError('');
            if (after) after();
        } catch (err) {
            setError(serverMessage(err, failed));
        }
        load();
    };
    const open = (value) => { setFormError(''); setForm(value); };
    const save = async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
            if (form.id) await api.put(`/suppliers/${form.id}`, form.draft);
            else await api.post('/suppliers', form.draft);
            closeForm();
            setFormError('');
            load();
        } catch (err) {
            setFormError(serverMessage(err, 'The supplier could not be saved'));
        }
        setSaving(false);
    };
    const remove = (supplier) => {
        if (window.confirm(`Delete "${supplier.name}" and its contacts? To keep it for old records, make it inactive instead.`)) {
            act(() => api.delete(`/suppliers/${supplier.id}`), 'The supplier could not be deleted');
        }
    };

    if (!canWrite) return <p>Supplier details are kept by the facility staff.</p>;

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h3 style={{ margin: 0 }}>Suppliers<HelpIcon module="core" page="suppliers" /></h3>
                {!form && <button type="button" style={primary} onClick={() => open({ id: null, draft: emptySupplier() })}>+ Add supplier</button>}
            </div>
            {error && <div role="alert" style={errorBox}>{error}</div>}
            {form && <SupplierForm form={form} tags={tags} onChange={setForm} onSave={save} onCancel={() => open(null)} saving={saving} error={formError} />}
            <TagManager tags={tags} canDelete={canDelete} act={act} />
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '8px' }}>
                <input aria-label="Search suppliers" type="search" placeholder="Search suppliers, contacts, e-mails…" style={{ ...field, width: '280px' }}
                    value={search} onChange={(e) => setSearch(e.target.value)} />
                <select aria-label="Filter by tag" style={{ ...field, width: '180px' }} value={chosenTag} onChange={(e) => setTagFilter(Number(e.target.value))}>
                    <option value={0}>All tags</option>
                    {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                <label style={{ fontSize: '14px' }}>
                    <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show inactive
                </label>
            </div>
            <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <SortHeader table={table} column="name" style={cell}>Name</SortHeader>
                            <SortHeader table={table} column="tags" style={cell}>Tags</SortHeader>
                            <SortHeader table={table} column="country" style={cell}>Country</SortHeader>
                            <SortHeader table={table} column="contacts" style={cell}>Contacts</SortHeader>
                            <SortHeader table={table} column="status" style={cell}>Status</SortHeader>
                            <th style={cell}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {table.rows.map((s) => (
                            <tr key={s.id} style={{ opacity: s.is_active ? 1 : 0.6 }}>
                                <td style={cell}>
                                    <strong>{s.name}</strong>{s.short_name ? ` (${s.short_name})` : ''}
                                    {s.website && (
                                        <div style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>
                                            {webLink(s.website) ? <a href={webLink(s.website)} rel="noreferrer">{s.website}</a> : s.website}
                                        </div>
                                    )}
                                    {s.account_number && <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>Account {s.account_number}</div>}
                                </td>
                                <td style={cell}>{s.tags.map((t) => <Pill key={t.id} tag={t} />)}</td>
                                <td style={cell}>{s.country}</td>
                                <td style={cell}>
                                    {s.contacts.map((c) => (
                                        <div key={c.id} style={{ fontSize: '13px', marginBottom: '4px' }}>
                                            {[c.contact_name, c.role].filter(Boolean).join(', ')}
                                            {c.is_primary && <strong style={{ marginLeft: '6px', color: 'var(--brand)' }}>Primary</strong>}
                                            <div style={{ color: 'var(--ink-muted)' }}>
                                                {c.email && <a href={`mailto:${c.email}`}>{c.email}</a>}{c.email && c.phone ? ' · ' : ''}{c.phone}
                                            </div>
                                        </div>
                                    ))}
                                </td>
                                <td style={cell}>{s.is_active ? 'Active' : 'Inactive'}</td>
                                <td style={cell}>
                                    <span style={{ display: 'inline-flex', gap: '6px' }}>
                                        <button type="button" style={button} onClick={() => open({ id: s.id, draft: draftOf(s) })}>Edit</button>
                                        {canDelete && <button type="button" style={danger} onClick={() => remove(s)}>Delete</button>}
                                    </span>
                                </td>
                            </tr>
                        ))}
                        {suppliers && !table.rows.length && (
                            <tr><td colSpan="6" style={{ ...cell, textAlign: 'center', color: 'var(--ink-muted)' }}>{suppliers.length ? 'No supplier matches.' : 'No suppliers yet.'}</td></tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
