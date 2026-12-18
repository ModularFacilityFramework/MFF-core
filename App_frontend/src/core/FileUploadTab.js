import React, { useState, useRef, useEffect } from 'react';
import { formatDate, formatDateTime } from './dates';
import api, { buildFileUrl } from './api/client';
import { useAuth } from './context/AuthContext';
import { usePageState } from './hooks/usePageState';
import SortHeader from './tables/SortHeader';
import { useSortedRows } from './tables/useSortedRows';
import { useSearchedRows } from './tables/useSearchedRows';
import { useHoldReload } from './hooks/useHoldReload';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';
import Dialog from './components/Dialog';
import SearchBox from './components/SearchBox';
import PeopleBoxes from './components/PeopleBoxes';

// What each sortable column of the file list sorts by: the raw size and time, not the formatted text.
export const FILE_COLUMNS = {
    name: { value: (f) => f.original_name, type: 'text' },
    description: { value: (f) => f.description, type: 'text' },
    category: { value: (f) => f.file_category, type: 'text' },
    roles: { value: (f) => f.roles, type: 'text' },
    size: { value: (f) => f.file_size, type: 'number' },
    uploadedBy: { value: (f) => `${f.first_name || ''} ${f.last_name || ''}`, type: 'text' },
    uploaded: { value: (f) => f.upload_timestamp, type: 'date' }
};

// Files. "Upload a file" above the list opens a dialog over the page (the user's rule 4a); "Edit" on each row opens
// another, with the who-can-open-it boxes. Cancel, the x and Escape close a dialog and drop what was typed; what is
// half-typed stays if the user leaves the page or reloads. The search box above the list is core's (rule 4b).
// What the search box looks in: the words shown in each row.
const SEARCH_FIELDS = ['original_name', 'description', 'file_category', (f) => (f.roles || []).join(' '), (f) => `${f.first_name || ''} ${f.last_name || ''}`, 'upload_timestamp'];

const CATEGORIES = [
    ['certificate', 'Certificate'], ['document', 'Document'], ['image', 'Image'], ['manual', 'Manual'], ['other', 'Other'],
    ['publication', 'Publication'], ['report', 'Report'], ['sop', 'SOP (Standard Operating Procedure)']
];
const CategoryOptions = () => CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>);

const formatFileSize = (bytes) => {
    if (!bytes) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const ROLE_BOXES = [{ key: 'in', title: 'Who can open it', empty: 'Everybody can open it.' }];

// Edit one file: category, description and who can open it. Save closes the dialog; Cancel, x and Escape close it and
// drop what was typed. What is typed stays if the user leaves the page or reloads (the dialog is still open then).
function EditFile({ file, availableRoles, onSaved, onClose }) {
    const saved = { category: file.file_category || 'document', description: file.description || '', roles: file.roles || [] };
    const [draft, setDraft, clearDraft] = usePageState(`core.files.editDraft:${file.id}`, null,
        (v) => v === null || (!!v && typeof v.category === 'string' && Array.isArray(v.roles)));
    const [error, setError] = useState('');
    const [saving, setSaving] = useState(false);
    const value = draft || saved;
    const set = (patch) => setDraft({ ...value, ...patch });
    const close = () => { clearDraft(); onClose(); };

    // the roles as the boxes of names want them: a number each
    const roleChoices = [...new Set([...availableRoles, ...value.roles])].map((name, i) => ({ type: 'role', id: i + 1, name }));
    const inBox = value.roles.map((name) => ({ type: 'role', id: roleChoices.find((c) => c.name === name).id, label: name }));

    const save = async () => {
        setSaving(true);
        setError('');
        try {
            const response = await api.patch(`/files/${file.id}`, { file_category: value.category, description: value.description });
            if (response.data.success) {
                const rolesToAdd = value.roles.filter((r) => !saved.roles.includes(r));
                const rolesToRemove = saved.roles.filter((r) => !value.roles.includes(r));
                if (rolesToAdd.length > 0) await api.post(`/files/${file.id}/roles`, { roles: rolesToAdd });
                for (const role of rolesToRemove) await api.delete(`/files/${file.id}/roles/${encodeURIComponent(role)}`);
                onSaved(file.id, { file_category: value.category, description: value.description, roles: value.roles });
                close();
            }
        } catch (err) {
            console.error('Error updating file:', err);
            setError(err.response?.data?.message || 'Failed to update file');
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog title="Edit File" onClose={close} width={620}
            actions={(
                <>
                    <button type="button" className="mff-btn" onClick={close}>Cancel</button>
                    <button type="button" className="mff-btn mff-btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving...' : 'Save Changes'}</button>
                </>
            )}>
            <div className="mff-field">
                <span className="mff-label">File Name:</span>
                <div className="mff-box mff-muted" style={{ marginBottom: 0, padding: '8px' }}>{file.original_name}</div>
            </div>
            <div className="mff-field">
                <label className="mff-label" htmlFor="edit-file-category">Category: <span style={{ color: 'var(--danger)' }}>*</span></label>
                <select id="edit-file-category" className="mff-input mff-input-block" value={value.category} onChange={(e) => set({ category: e.target.value })}>
                    <CategoryOptions />
                </select>
            </div>
            <div className="mff-field">
                <label className="mff-label" htmlFor="edit-file-description">Description:</label>
                <textarea id="edit-file-description" className="mff-input mff-input-block" rows={3} value={value.description}
                    placeholder="Brief description of the file" onChange={(e) => set({ description: e.target.value })} />
            </div>
            <div className="mff-field">
                <span className="mff-label">Access Roles:</span>
                <p className="mff-hint">Click or drag a role to choose who can open this file. With no role, everybody can.</p>
                <PeopleBoxes boxes={ROLE_BOXES} outTitle="Roles that cannot open it" outEmpty="Every role is in." choices={roleChoices}
                    value={{ in: inBox }} onChange={(next) => set({ roles: next.in.map((e) => e.label) })} />
            </div>
            {error && <div className="mff-error" role="alert">{error}</div>}
        </Dialog>
    );
}

function FileUploadTab() {
    const [selectedFiles, setSelectedFiles] = useState([]);
    useHoldReload(selectedFiles.length > 0, 'files are chosen but not uploaded');
    const [uploading, setUploading] = useState(false);
    const [uploadNotice, setUploadNotice] = useState(null);
    const [uploadError, setUploadError] = useState('');
    const [fileUploads, setFileUploads] = useState([]);
    const search = useSearchedRows(fileUploads, { rememberAs: 'core.files.table', fields: SEARCH_FIELDS });
    const table = useSortedRows(search.rows, FILE_COLUMNS, { rememberAs: 'core.files.table' });
    // Remembered per user (pageState.js): the upload dialog being open with the category and the description typed for
    // the next upload, and the file being edited
    const [uploadOpen, setUploadOpen] = usePageState('core.files.uploadOpen', false);
    const [fileCategory, setFileCategory, resetFileCategory] = usePageState('core.files.category', 'document');
    const [description, setDescription, resetDescription] = usePageState('core.files.description', '');
    const [editId, setEditId] = usePageState('core.files.editId', null, (v) => v === null || typeof v === 'number');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const fileInputRef = useRef(null);
    const { isAuthenticated, accessToken, userData } = useAuth();

    const [availableRoles, setAvailableRoles] = useState([]);

    // Fetch uploads only when authenticated, a token is present, and the profile was hydrated from server this runtime
    useEffect(() => {
        if (isAuthenticated && accessToken && userData && (typeof window !== 'undefined' && window.__profileHydrated === true)) {
            fetchFileUploads();
        } else {
            // Clear list in logged-out state and avoid 401 spam
            setFileUploads([]);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isAuthenticated, accessToken, userData]);

    const fetchFileUploads = async () => {
        // Guard: only attempt when authenticated and profile hydrated
        if (!isAuthenticated || !accessToken || !userData) return;
        setLoading(true);
        try {
            // Use shared API client so Authorization/refresh are handled centrally
            const response = await api.get('/files');
            setFileUploads(response.data || []);
            setError('');
        } catch (err) {
            setFileUploads([]);
            const status = err?.response?.status;
            if (status === 401) {
                // Auth interceptor will clear tokens and redirect; keep UI quiet here
                setError('');
            } else {
                console.error('Error fetching file uploads:', err);
                setError('Failed to fetch uploads.');
            }
        } finally {
            setLoading(false);
        }
    };

    // Fetch available roles
    const fetchAvailableRoles = async () => {
        try {
            const response = await api.get('/files/available-roles');
            if (response.data.success) {
                setAvailableRoles(response.data.roles || []);
            }
        } catch (err) {
            console.error('Error fetching available roles:', err);
        }
    };

    // Fetch available roles on mount
    useEffect(() => {
        if (isAuthenticated && accessToken) {
            fetchAvailableRoles();
        }
    }, [isAuthenticated, accessToken]);

    const fileSaved = (id, patch) => setFileUploads((prev) => prev.map((file) => (file.id === id ? { ...file, ...patch } : file)));

    const takeFile = (file) => {
        // Only take the first file
        setSelectedFiles(file ? [file] : []);
        setUploadError('');
    };

    const handleFileSelect = (e) => {
        const files = Array.from(e.target.files);
        if (files.length > 0) takeFile(files[0]);
    };

    const handleDragOver = (e) => {
        e.preventDefault();
        e.stopPropagation();
    };

    const handleDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) takeFile(files[0]);
    };

    // Cancel, the x and Escape: close and drop what was typed and chosen
    const closeUpload = () => {
        setUploadOpen(false);
        setSelectedFiles([]);
        setUploadError('');
        resetFileCategory();
        resetDescription();
        if (fileInputRef.current) fileInputRef.current.value = '';
    };

    const uploadFiles = async () => {
        if (selectedFiles.length === 0) {
            setUploadError('Please select a file to upload');
            return;
        }

        setUploading(true);
        setUploadError('');
        const file = selectedFiles[0];
        try {
            // Create FormData for file upload
            const formData = new FormData();
            formData.append('file', file);
            formData.append('file_category', fileCategory);
            formData.append('description', description);

            // Use shared API client for upload so interceptors (Authorization/refresh) apply
            await api.post(`/files/upload`, formData, { headers: { 'Content-Type': 'multipart/form-data' } });
            setUploadNotice({ fileName: file.name, size: file.size, uploadedAt: new Date().toISOString() });
            closeUpload();
            // Refresh file uploads list
            fetchFileUploads();
        } catch (err) {
            setUploadError(err.response?.data?.error || 'Upload failed');
        }
        setUploading(false);
    };

    const handleDeleteFile = async (fileId) => {
        try {
            // Use shared API client for delete so interceptors apply
            await api.delete(`/files/${fileId}`);

            // Refresh the file list
            fetchFileUploads();
        } catch (err) {
            console.error('Error deleting file:', err);
        }
    };

    const editing = fileUploads.find((f) => f.id === editId) || null;

    return (
        <div style={{ padding: '20px' }}>
            {error && <div className="mff-error" role="alert">{error}</div>}

            <div className="mff-toolbar" style={{ justifyContent: 'space-between' }}>
                <h4 style={{ margin: 0 }}>Uploaded Files<HelpIcon module="core" page="file-upload" /></h4>
                <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setUploadError(''); setUploadOpen(true); }}>Upload a file</button>
            </div>

            {/* what the last upload did */}
            {uploadNotice && (
                <div className="mff-ok" role="status">
                    <button type="button" className="mff-close" aria-label="Close the message" onClick={() => setUploadNotice(null)}>×</button>
                    <strong>{uploadNotice.fileName}</strong>: File uploaded successfully • {formatFileSize(uploadNotice.size)} • {formatDateTime(uploadNotice.uploadedAt)}
                </div>
            )}

            {loading ? (
                <div style={{ textAlign: 'center', padding: '20px' }}>Loading files...</div>
            ) : !fileUploads.length ? (
                <div className="mff-muted" style={{ padding: '20px', textAlign: 'center', fontStyle: 'italic' }}>No files uploaded yet</div>
            ) : (
                <>
                    <SearchBox search={search} placeholder="Search files" />
                    {!search.rows.length ? <div className="mff-muted">No file matches.</div> : (
                        <div className="mff-table-wrap">
                            <table className="mff-table">
                                <thead>
                                    <tr>
                                        <SortHeader table={table} column="name">File Name</SortHeader>
                                        <SortHeader table={table} column="description">Description</SortHeader>
                                        <SortHeader table={table} column="category">Category</SortHeader>
                                        <SortHeader table={table} column="roles" label="Roles"><HelpTip module="core" tab="file-upload" tipKey="roles" anchor="who-can-see">Roles</HelpTip></SortHeader>
                                        <SortHeader table={table} column="size">Size</SortHeader>
                                        <SortHeader table={table} column="uploadedBy">Uploaded By</SortHeader>
                                        <SortHeader table={table} column="uploaded">Upload Date</SortHeader>
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {table.rows.map((upload) => (
                                        <tr key={upload.id}>
                                            <td>
                                                <strong>
                                                    <a href={buildFileUrl(upload.file_name)} download={upload.original_name}>{upload.original_name}</a>
                                                </strong>
                                            </td>
                                            <td>{upload.description || <span className="mff-muted">-</span>}</td>
                                            <td><span className="mff-chip mff-chip-muted">{upload.file_category}</span></td>
                                            <td>
                                                {upload.roles && upload.roles.length > 0 ? (
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                        {upload.roles.map((role) => <span key={role} className="mff-chip mff-chip-brand">{role}</span>)}
                                                    </div>
                                                ) : (
                                                    <span className="mff-muted" style={{ fontStyle: 'italic' }}>All users</span>
                                                )}
                                            </td>
                                            <td>{formatFileSize(upload.file_size)}</td>
                                            <td>{upload.first_name} {upload.last_name}</td>
                                            <td>{formatDate(upload.upload_timestamp)}</td>
                                            <td>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    <button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${upload.original_name}`} title="Edit category, description and who can open it"
                                                        onClick={() => setEditId(upload.id)}>Edit</button>
                                                    <button type="button" className="mff-btn mff-btn-small mff-btn-danger" aria-label={`Delete ${upload.original_name}`}
                                                        onClick={() => handleDeleteFile(upload.id)}>Delete</button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </>
            )}

            {/* Upload a file */}
            {uploadOpen && (
                <Dialog title="Upload a file" onClose={closeUpload} width={620}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={closeUpload} disabled={uploading}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" onClick={uploadFiles} disabled={uploading || selectedFiles.length === 0}>
                                {uploading ? 'Uploading...' : 'Upload File'}
                            </button>
                        </>
                    )}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                        <div className="mff-field">
                            <label className="mff-label" htmlFor="upload-category"><HelpTip module="core" tab="file-upload" tipKey="category">File Category:</HelpTip></label>
                            <select id="upload-category" className="mff-input mff-input-block" value={fileCategory} onChange={(e) => setFileCategory(e.target.value)}>
                                <CategoryOptions />
                            </select>
                        </div>
                        <div className="mff-field">
                            <label className="mff-label" htmlFor="upload-description"><HelpTip module="core" tab="file-upload" tipKey="description">Description:</HelpTip></label>
                            <input id="upload-description" className="mff-input mff-input-block" type="text" value={description}
                                onChange={(e) => setDescription(e.target.value)} placeholder="Brief description of the file" />
                        </div>
                    </div>

                    <div role="button" tabIndex={0} aria-label="Choose a file" className="mff-box" onDragOver={handleDragOver} onDrop={handleDrop}
                        onClick={() => fileInputRef.current?.click()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInputRef.current?.click(); } }}
                        style={{ border: '2px dashed var(--line)', textAlign: 'center', cursor: 'pointer', background: 'var(--surface-alt)' }}>
                        {selectedFiles.length === 0 ? (
                            <>
                                <div style={{ fontSize: '32px', color: 'var(--ink-muted)' }}>📁</div>
                                <p style={{ margin: '6px 0' }}>Drag and drop a file here, or click to select a file</p>
                            </>
                        ) : (
                            <>
                                <div style={{ fontWeight: 'bold' }}>{selectedFiles[0].name}</div>
                                <div className="mff-hint" style={{ margin: '4px 0 0' }}>{formatFileSize(selectedFiles[0].size)} • {selectedFiles[0].type || 'Unknown type'}</div>
                            </>
                        )}
                        <input ref={fileInputRef} type="file" aria-label="File to upload" onChange={handleFileSelect} style={{ display: 'none' }}
                            onClick={(e) => e.stopPropagation()} accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.gif,.txt,.csv" />
                    </div>
                    <p className="mff-hint">
                        One file at a time, up to 50MB: PDF, DOC, DOCX, XLS, XLSX, PNG, JPG, JPEG, GIF, TXT or CSV. Choose the category carefully.
                    </p>
                    {uploadError && <div className="mff-error" role="alert">{uploadError}</div>}
                </Dialog>
            )}

            {/* Edit a file */}
            {editing && (
                <EditFile key={editing.id} file={editing} availableRoles={availableRoles} onSaved={fileSaved} onClose={() => setEditId(null)} />
            )}
        </div>
    );
}

export default FileUploadTab;
