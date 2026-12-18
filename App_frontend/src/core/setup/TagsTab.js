// Setup -> Tags: core's shared tag list (coreApi.tags). Everyone adds; the maker or the facility staff rename and delete.
// "Add a tag" above the list and "Rename" on the tag's own row each open a dialog over the page (the user's rule 4a):
// Save closes it; Cancel, the x and Escape close it and drop what was typed; a half-typed name is kept per user.
import React, { useCallback, useEffect, useState } from 'react';
import api from '../api/client';
import { formatDateTime } from '../dates';
import { usePageState } from '../hooks/usePageState';
import { useSortedRows } from '../tables/useSortedRows';
import { useSearchedRows } from '../tables/useSearchedRows';
import Dialog from '../components/Dialog';
import SearchBox from '../components/SearchBox';
import { SortHeader } from '../tables/SortHeader';
import { HelpIcon, HelpTip } from '../userHelp/HelpIcon';
import { errorBox, serverMessage } from '../components/plainStyles';

export const COLUMNS = {
    name: (t) => t.name,
    by: (t) => t.created_by_name,
    created: { value: (t) => t.created_at, type: 'date' }
};

export default function TagsTab() {
    const [tags, setTags] = useState(null);
    const [error, setError] = useState('');
    const [dialogError, setDialogError] = useState('');
    // Remembered per user (pageState.js): the add dialog open, the name typed in it, the rename in progress.
    const [adding, setAdding] = usePageState('core.tags.adding', false);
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
    // a tag being renamed that is gone is dropped quietly
    useEffect(() => {
        if (tags && editing && !tags.some((t) => t.id === editing.id)) resetEditing();
    }, [tags, editing, resetEditing]);

    const search = useSearchedRows(tags || [], { rememberAs: 'core.tags.table', fields: ['name', 'created_by_name', 'created_at'] });
    const table = useSortedRows(search.rows, COLUMNS, { rememberAs: 'core.tags.table', defaultSort: { column: 'name', direction: 'asc' } });

    const openAdd = () => { setDialogError(''); setAdding(true); };
    const closeAdd = () => { setDialogError(''); setAdding(false); resetName(); };
    const openRename = (tag) => { setDialogError(''); setEditing({ id: tag.id, name: tag.name }); };
    const closeRename = () => { setDialogError(''); resetEditing(); };

    // Save in a dialog: closes it when the server accepts, shows the server's refusal in it when not
    const submit = async (work, failed, close) => {
        try {
            await work();
        } catch (err) {
            setDialogError(serverMessage(err, failed));
            return;
        }
        setError('');
        close();
        load();
    };
    const add = (e) => {
        if (e) e.preventDefault();
        if (name.trim()) submit(() => api.post('/tags', { name }), 'The tag could not be added', closeAdd);
    };
    const save = (e) => {
        if (e) e.preventDefault();
        if (editing && editing.name.trim()) submit(() => api.put(`/tags/${editing.id}`, { name: editing.name }), 'The tag could not be renamed', closeRename);
    };
    const remove = async (tag) => {
        if (!window.confirm(`Delete the tag "${tag.name}"? It is removed wherever it was used.`)) return;
        try {
            await api.delete(`/tags/${tag.id}`);
            setError('');
        } catch (err) {
            setError(serverMessage(err, 'The tag could not be deleted'));
        }
        load();
    };
    const renaming = editing && tags ? tags.find((t) => t.id === editing.id) : null;

    return (
        <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <h3 style={{ margin: 0 }}>Tags<HelpIcon module="core" page="tags" /></h3>
                <button type="button" className="mff-btn mff-btn-primary" onClick={openAdd}>Add a tag</button>
            </div>
            {error && <div role="alert" style={errorBox}>{error}</div>}
            {tags && tags.length > 0 && <SearchBox search={search} placeholder="Search tags" />}
            <table className="mff-table">
                <thead>
                    <tr>
                        <SortHeader table={table} column="name">Tag name</SortHeader>
                        <SortHeader table={table} column="by">Created by</SortHeader>
                        <SortHeader table={table} column="created">Date created</SortHeader>
                        <th>Actions</th>
                    </tr>
                </thead>
                <tbody>
                    {table.rows.map((tag) => (
                        <tr key={tag.id}>
                            <td>{tag.name}</td>
                            <td>{tag.created_by_name || '—'}</td>
                            <td>{formatDateTime(tag.created_at)}</td>
                            <td>
                                {tag.can_change && (
                                    <span style={{ display: 'inline-flex', gap: '6px' }}>
                                        <button type="button" className="mff-btn mff-btn-small" aria-label={`Rename ${tag.name}`} onClick={() => openRename(tag)}>Rename</button>
                                        <button type="button" className="mff-btn mff-btn-danger mff-btn-small" aria-label={`Delete ${tag.name}`} onClick={() => remove(tag)}>Delete</button>
                                    </span>
                                )}
                            </td>
                        </tr>
                    ))}
                    {tags && !table.rows.length && (
                        <tr><td colSpan="4" style={{ textAlign: 'center', color: 'var(--ink-muted)' }}>{tags.length ? 'No tag matches.' : 'No tags yet.'}</td></tr>
                    )}
                </tbody>
            </table>

            {adding && (
                <Dialog title="New tag" onClose={closeAdd} width={460}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeAdd}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={add} disabled={!name.trim()}>Add</button>
                        </>
                    )}>
                    {dialogError && <div role="alert" style={errorBox}>{dialogError}</div>}
                    <form onSubmit={add}>
                        <label className="mff-toolbar"><HelpTip module="core" tab="tags" tipKey="name">Tag name</HelpTip>
                            <input aria-label="Tag name" className="mff-input" maxLength={255} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
                        </label>
                    </form>
                </Dialog>
            )}
            {editing && renaming && (
                <Dialog title={`Rename ${renaming.name}`} onClose={closeRename} width={460}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeRename}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={save} disabled={!editing.name.trim()}>Save</button>
                        </>
                    )}>
                    {dialogError && <div role="alert" style={errorBox}>{dialogError}</div>}
                    <form onSubmit={save}>
                        <label className="mff-toolbar">New name
                            <input aria-label={`New name of ${renaming.name}`} className="mff-input" maxLength={255} autoFocus value={editing.name}
                                onChange={(e) => setEditing({ id: renaming.id, name: e.target.value })} />
                        </label>
                    </form>
                </Dialog>
            )}
        </div>
    );
}
