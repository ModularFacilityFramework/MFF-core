// Setup -> Tags: core's shared tag list (coreApi.tags). Everyone adds; the maker or the facility staff rename and delete.
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { formatDateTime } from '../dates';
import { usePageState } from '../hooks/usePageState';
import { useSortedRows } from '../tables/useSortedRows';
import { SortHeader } from '../tables/SortHeader';
import { HelpIcon, HelpTip } from '../userHelp/HelpIcon';
import { button, cell, danger, errorBox, field, primary, serverMessage } from '../components/plainStyles';

export const COLUMNS = {
    name: (t) => t.name,
    by: (t) => t.created_by_name,
    created: { value: (t) => t.created_at, type: 'date' }
};

export default function TagsTab() {
    const [tags, setTags] = useState(null);
    const [error, setError] = useState('');
    const [search, setSearch] = usePageState('core.tags.search', '');
    const [name, setName, resetName] = usePageState('core.tags.new', '');
    const [editing, setEditing, resetEditing] = usePageState('core.tags.editing', null);

    const load = useCallback(async () => {
        try {
            const res = await api.get('/tags');
            setTags(res.data || []);
        } catch (err) {
            setError(serverMessage(err, 'The tags could not be read'));
        }
    }, []);
    useEffect(() => { load(); }, [load]);

    const wanted = search.trim().toLowerCase();
    const table = useSortedRows((tags || []).filter((t) => !wanted || t.name.toLowerCase().includes(wanted)), COLUMNS,
        { rememberAs: 'core.tags.table', defaultSort: { column: 'name', direction: 'asc' } });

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
    const add = (e) => {
        e.preventDefault();
        if (name.trim()) act(() => api.post('/tags', { name }), 'The tag could not be added', resetName);
    };
    const save = (e) => {
        e.preventDefault();
        act(() => api.put(`/tags/${editing.id}`, { name: editing.name }), 'The tag could not be renamed', resetEditing);
    };
    const remove = (tag) => {
        if (window.confirm(`Delete the tag "${tag.name}"? It is removed wherever it was used.`)) {
            act(() => api.delete(`/tags/${tag.id}`), 'The tag could not be deleted');
        }
    };

    return (
        <div>
            <h3 style={{ marginTop: 0 }}>Tags<HelpIcon module="core" page="tags" /></h3>
            {error && <div role="alert" style={errorBox}>{error}</div>}
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <form onSubmit={add} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <HelpTip module="core" tab="tags" tipKey="name">New tag</HelpTip>
                    <input aria-label="New tag" style={{ ...field, width: '220px' }} maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
                    <button type="submit" style={primary} disabled={!name.trim()}>Add</button>
                </form>
                <input aria-label="Search tags" type="search" placeholder="Search tags…" style={{ ...field, width: '220px', marginLeft: 'auto' }}
                    value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                    <tr>
                        <SortHeader table={table} column="name" style={cell}>Tag name</SortHeader>
                        <SortHeader table={table} column="by" style={cell}>Created by</SortHeader>
                        <SortHeader table={table} column="created" style={cell}>Date created</SortHeader>
                        <th style={cell}>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((tag) => (
                        <tr key={tag.id}>
                            <td style={cell}>
                                {editing?.id === tag.id ? (
                                    <form onSubmit={save} style={{ display: 'flex', gap: '6px' }}>
                                        <input aria-label={`New name of ${tag.name}`} style={field} maxLength={255} value={editing.name}
                                            onChange={(e) => setEditing({ id: tag.id, name: e.target.value })} />
                                        <button type="submit" style={primary} disabled={!editing.name.trim()}>Save</button>
                                        <button type="button" style={button} onClick={resetEditing}>Cancel</button>
                                    </form>
                                ) : tag.name}
                            </td>
                            <td style={cell}>{tag.created_by_name || '—'}</td>
                            <td style={cell}>{formatDateTime(tag.created_at)}</td>
                            <td style={cell}>
                                {tag.can_change && editing?.id !== tag.id && (
                                    <span style={{ display: 'inline-flex', gap: '6px' }}>
                                        <button type="button" style={button} onClick={() => setEditing({ id: tag.id, name: tag.name })}>Rename</button>
                                        <button type="button" style={danger} onClick={() => remove(tag)}>Delete</button>
                                    </span>
                                )}
                            </td>
                        </tr>
                    ))}
                    {tags && !table.rows.length && (
                        <tr><td colSpan="4" style={{ ...cell, textAlign: 'center', color: 'var(--ink-muted)' }}>{tags.length ? 'No tag matches.' : 'No tags yet.'}</td></tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}
