import React, { useState, useRef, useEffect } from 'react';
import { formatDate, formatDateTime } from './dates';
import api, { buildFileUrl } from './api/client';
import { useAuth } from './context/AuthContext';
import { usePageState } from './hooks/usePageState';
import SortHeader from './tables/SortHeader';
import { useSortedRows } from './tables/useSortedRows';
import { useHoldReload } from './hooks/useHoldReload';
import { HelpIcon, HelpTip } from './userHelp/HelpIcon';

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

function FileUploadTab() {
    const [selectedFiles, setSelectedFiles] = useState([]);
    useHoldReload(selectedFiles.length > 0, 'files are chosen but not uploaded');
    const [uploading, setUploading] = useState(false);
    const [uploadProgress, setUploadProgress] = useState({});
    const [uploadResults, setUploadResults] = useState([]);
    const [fileUploads, setFileUploads] = useState([]);
    const table = useSortedRows(fileUploads, FILE_COLUMNS, { rememberAs: 'core.files.table' });
    // Remembered per user (pageState.js): the category and the description typed for the next upload
    const [fileCategory, setFileCategory] = usePageState('core.files.category', 'document');
    const [description, setDescription, resetDescription] = usePageState('core.files.description', '');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const fileInputRef = useRef(null);
    const { isAuthenticated, accessToken, userData } = useAuth();

    // Edit modal state
    const [editingFile, setEditingFile] = useState(null);
    const [editCategory, setEditCategory] = useState('');
    const [editDescription, setEditDescription] = useState('');
    const [editError, setEditError] = useState('');
    const [saving, setSaving] = useState(false);

    // Role management state
    const [availableRoles, setAvailableRoles] = useState([]);
    const [selectedRoles, setSelectedRoles] = useState([]);
    const [roleToAdd, setRoleToAdd] = useState('');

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

    const handleEditFile = (file) => {
        setEditingFile(file);
        setEditCategory(file.file_category || 'document');
        setEditDescription(file.description || '');
        setSelectedRoles(file.roles || []);
        setRoleToAdd('');
        setEditError('');
    };

    const handleCancelEdit = () => {
        setEditingFile(null);
        setEditCategory('');
        setEditDescription('');
        setSelectedRoles([]);
        setRoleToAdd('');
        setEditError('');
    };

    const handleAddRole = () => {
        if (roleToAdd && !selectedRoles.includes(roleToAdd)) {
            setSelectedRoles([...selectedRoles, roleToAdd]);
            setRoleToAdd('');
        }
    };

    const handleRemoveRole = (roleToRemove) => {
        setSelectedRoles(selectedRoles.filter(r => r !== roleToRemove));
    };

    const handleSaveEdit = async () => {
        if (!editingFile) return;

        setSaving(true);
        setEditError('');

        try {
            // Update file metadata
            const response = await api.patch(`/files/${editingFile.id}`, {
                file_category: editCategory,
                description: editDescription
            });

            if (response.data.success) {
                // Update roles
                const originalRoles = editingFile.roles || [];
                const rolesToAdd = selectedRoles.filter(r => !originalRoles.includes(r));
                const rolesToRemove = originalRoles.filter(r => !selectedRoles.includes(r));

                // Add new roles
                if (rolesToAdd.length > 0) {
                    await api.post(`/files/${editingFile.id}/roles`, { roles: rolesToAdd });
                }

                // Remove old roles
                for (const role of rolesToRemove) {
                    await api.delete(`/files/${editingFile.id}/roles/${encodeURIComponent(role)}`);
                }

                // Update the file in the list
                setFileUploads(prev => prev.map(file =>
                    file.id === editingFile.id
                        ? { ...file, file_category: editCategory, description: editDescription, roles: selectedRoles }
                        : file
                ));
                handleCancelEdit();
            }
        } catch (err) {
            console.error('Error updating file:', err);
            setEditError(err.response?.data?.message || 'Failed to update file');
        } finally {
            setSaving(false);
        }
    };

    const handleFileSelect = (e) => {
        const files = Array.from(e.target.files);
        if (files.length > 0) {
            // Only take the first file
            setSelectedFiles([files[0]]);
            setUploadResults([]);
            setError('');

            // Check if the file is an image, and if so, make sure it's properly handled
            if (files[0].type.startsWith('image/')) {
                // Image file selected; ensure proper handling if needed
                }
        }
    };

    const handleDragOver = (e) => {
        e.preventDefault();
        e.stopPropagation();
    };

    const handleDrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) {
            // Only take the first file
            setSelectedFiles([files[0]]);
            setUploadResults([]);
            setError('');
        }
    };

    const formatFileSize = (bytes) => {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    const removeFile = (index) => {
        const newFiles = selectedFiles.filter((_, i) => i !== index);
        setSelectedFiles(newFiles);
    };

    const uploadFiles = async () => {
        if (selectedFiles.length === 0) {
            setError('Please select files to upload');
            return;
        }

        setUploading(true);
        setError('');
        const results = [];

        for (let i = 0; i < selectedFiles.length; i++) {
            const file = selectedFiles[i];

            try {
                // Initialize upload progress
                setUploadProgress(prev => ({
                    ...prev,
                    [file.name]: 0
                }));

                // Create FormData for file upload
                const formData = new FormData();
                formData.append('file', file);
                formData.append('file_category', fileCategory);
                formData.append('description', description);

                // Use shared API client for upload so interceptors (Authorization/refresh) apply
                const response = await api.post(`/files/upload`, formData, {
                    headers: { 'Content-Type': 'multipart/form-data' }
                });
                results.push({
                    fileName: file.name,
                    status: 'success',
                    message: 'File uploaded successfully',
                    size: file.size,
                    uploadedAt: new Date().toISOString(),
                    fileId: response.data.fileId
                });

            } catch (err) {
                results.push({
                    fileName: file.name,
                    status: 'error',
                    message: err.response?.data?.error || 'Upload failed',
                    size: file.size
                });
            }
        }

        setUploadResults(results);
        setUploading(false);
        setSelectedFiles([]);
        setUploadProgress({});
        resetDescription();

        if (fileInputRef.current) {
            fileInputRef.current.value = '';
        }

        // Refresh file uploads list
        fetchFileUploads();
    };

    const handleDeleteFile = async (fileId, fileName) => {
        try {
            // Use shared API client for delete so interceptors apply
            await api.delete(`/files/${fileId}`);

            // Refresh the file list
            fetchFileUploads();
        } catch (err) {
            console.error('Error deleting file:', err);
        }
    };

    return (
        <div style={{ padding: '20px' }}>
            {error && <div style={{ color: 'var(--danger)', marginBottom: '15px' }}>{error}</div>}

            {/* Upload Configuration */}
            <div style={{
                marginBottom: '20px',
                padding: '15px',
                border: '1px solid var(--line)',
                borderRadius: '4px',
                backgroundColor: 'var(--surface-alt)'
            }}>
                <h4>Upload Configuration<HelpIcon module="core" page="file-upload" /></h4>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '15px', marginBottom: '15px' }}>
                    <div>
                        <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                            <HelpTip module="core" tab="file-upload" tipKey="category">File Category:</HelpTip>
                        </label>
                        <select
                            value={fileCategory}
                            onChange={(e) => setFileCategory(e.target.value)}
                            style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid var(--line)' }}
                        >
                            <option value="certificate">Certificate</option>
                            <option value="document">Document</option>
                            <option value="image">Image</option>
                            <option value="manual">Manual</option>
                            <option value="other">Other</option>
                            <option value="publication">Publication</option>
                            <option value="report">Report</option>
                            <option value="sop">SOP (Standard Operating Procedure)</option>
                        </select>
                    </div>
                    <div>
                        <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                            <HelpTip module="core" tab="file-upload" tipKey="description">Description:</HelpTip>
                        </label>
                        <input
                            type="text"
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Brief description of the file"
                            style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid var(--line)' }}
                        />
                    </div>
                </div>
            </div>

            {/* Upload Area and Guidelines Container */}
            <div style={{ display: 'flex', gap: '20px', marginBottom: '20px' }}>
                {/* Upload Area - Half Width */}
                <div style={{ flex: '1' }}>
                    <div
                        onDragOver={handleDragOver}
                        onDrop={handleDrop}
                        style={{
                            border: '2px dashed var(--line)',
                            borderRadius: '8px',
                            padding: '40px',
                            textAlign: 'center',
                            backgroundColor: 'var(--surface-alt)',
                            cursor: 'pointer',
                            height: 'auto',
                            minHeight: '200px',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'center'
                        }}
                        onClick={() => fileInputRef.current?.click()}
                    >
                        <div style={{ fontSize: '48px', marginBottom: '10px', color: 'var(--ink-muted)' }}>📁</div>
                        <p style={{ fontSize: '18px', marginBottom: '10px' }}>
                            Drag and drop a file here, or click to select a file
                        </p>
                        <p style={{ fontSize: '14px', color: 'var(--ink-muted)' }}>
                            Upload one file at a time to ensure proper categorization
                        </p>
                        <p style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
                            Supported formats: Documents, Images, PDFs, Spreadsheets
                        </p>
                        <input
                            ref={fileInputRef}
                            type="file"
                            onChange={handleFileSelect}
                            style={{ display: 'none' }}
                            accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg,.gif,.txt,.csv"
                        />
                    </div>
                </div>

                {/* Guidelines - Half Width */}
                <div style={{ flex: '1' }}>
                    <div style={{
                        padding: '20px',
                        backgroundColor: 'var(--line)',
                        borderRadius: '8px',
                        border: '1px solid var(--line)',
                        height: 'auto'
                    }}>
                        <h4 style={{ marginTop: '0', marginBottom: '15px', color: 'var(--ink-muted)' }}>File Upload Guidelines</h4>
                        <ul style={{ marginBottom: '15px', paddingLeft: '20px' }}>
                            <li style={{ marginBottom: '8px' }}>Maximum file size: 50MB per file</li>
                            <li style={{ marginBottom: '8px' }}>Supported formats: PDF, DOC, DOCX, XLS, XLSX, PNG, JPG, JPEG, GIF, TXT, CSV</li>
                            <li style={{ marginBottom: '8px' }}>Files are automatically scanned for viruses</li>
                            <li style={{ marginBottom: '8px' }}>Uploaded files are stored securely and backed up daily</li>
                            <li style={{ marginBottom: '8px' }}>Only one file can be uploaded at a time</li>
                            <li style={{ marginBottom: '8px' }}>Ensure proper category selection</li>
                        </ul>
                    </div>
                </div>
            </div>

            {/* Selected File */}
            {selectedFiles.length > 0 && (
                <div style={{ marginBottom: '20px' }}>
                    <h4>Selected File</h4>
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px' }}>
                        {selectedFiles.map((file, index) => (
                            <div key={index} style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '15px'
                            }}>
                                <div style={{ flex: 1 }}>
                                    <div style={{ fontWeight: 'bold', fontSize: '16px' }}>{file.name}</div>
                                    <div style={{ fontSize: '14px', color: 'var(--ink-muted)', marginTop: '5px' }}>
                                        {formatFileSize(file.size)} • {file.type || 'Unknown type'}
                                    </div>
                                    {uploadProgress[file.name] !== undefined && (
                                        <div style={{ marginTop: '10px' }}>
                                            <div style={{
                                                width: '100%',
                                                height: '6px',
                                                backgroundColor: 'var(--line)',
                                                borderRadius: '3px',
                                                overflow: 'hidden'
                                            }}>
                                                <div style={{
                                                    width: `${uploadProgress[file.name]}%`,
                                                    height: '100%',
                                                    backgroundColor: 'var(--brand)',
                                                    transition: 'width 0.3s ease'
                                                }}></div>
                                            </div>
                                            <div style={{ fontSize: '12px', color: 'var(--ink-muted)', marginTop: '5px' }}>
                                                Upload Progress: {uploadProgress[file.name]}%
                                            </div>
                                        </div>
                                    )}
                                </div>
                                {!uploading && (
                                    <button
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            removeFile(index);
                                        }}
                                        style={{
                                            backgroundColor: 'var(--danger)',
                                            color: 'var(--on-chrome)',
                                            border: 'none',
                                            borderRadius: '4px',
                                            padding: '8px 15px',
                                            cursor: 'pointer',
                                            fontSize: '14px'
                                        }}
                                    >
                                        Remove
                                    </button>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Upload Button */}
            {selectedFiles.length > 0 && (
                <div style={{ marginBottom: '20px' }}>
                    <button
                        onClick={uploadFiles}
                        disabled={uploading}
                        style={{
                            backgroundColor: uploading ? 'var(--neutral)' : 'var(--brand)',
                            color: 'var(--on-chrome)',
                            border: 'none',
                            borderRadius: '4px',
                            padding: '10px 20px',
                            cursor: uploading ? 'not-allowed' : 'pointer',
                            fontSize: '16px'
                        }}
                    >
                        {uploading ? 'Uploading...' : 'Upload File'}
                    </button>
                </div>
            )}

            {/* Upload Results */}
            {uploadResults.length > 0 && (
                <div style={{ marginBottom: '30px' }}>
                    <h4>Upload Results</h4>
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px' }}>
                        {uploadResults.map((result, index) => (
                            <div key={index} style={{
                                padding: '10px',
                                borderBottom: index < uploadResults.length - 1 ? '1px solid var(--line)' : 'none',
                                backgroundColor: result.status === 'success' ? 'var(--ok-soft)' : 'var(--danger-soft)'
                            }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <div>
                                        <div style={{ fontWeight: 'bold', color: result.status === 'success' ? 'var(--status-ok)' : 'var(--danger)' }}>
                                            {result.fileName}
                                        </div>
                                        <div style={{ fontSize: '12px', color: result.status === 'success' ? 'var(--status-ok)' : 'var(--danger)' }}>
                                            {result.message} • {formatFileSize(result.size)}
                                            {result.uploadedAt && ` • ${formatDateTime(result.uploadedAt)}`}
                                        </div>
                                    </div>
                                    <div style={{
                                        fontSize: '16px',
                                        color: result.status === 'success' ? 'var(--status-ok)' : 'var(--danger)'
                                    }}>
                                        {result.status === 'success' ? '✅' : '❌'}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Uploaded Files List */}
            <div style={{ marginBottom: '30px' }}>
                <h4>Uploaded Files</h4>
                {loading ? (
                    <div style={{ textAlign: 'center', padding: '20px' }}>Loading files...</div>
                ) : (
                    <div style={{ border: '1px solid var(--line)', borderRadius: '4px', overflow: 'hidden' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead style={{ backgroundColor: 'var(--surface-alt)' }}>
                                <tr>
                                    <SortHeader table={table} column="name" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>File Name</SortHeader>
                                    <SortHeader table={table} column="description" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Description</SortHeader>
                                    <SortHeader table={table} column="category" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Category</SortHeader>
                                    <SortHeader table={table} column="roles" label="Roles" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}><HelpTip module="core" tab="file-upload" tipKey="roles" anchor="who-can-see">Roles</HelpTip></SortHeader>
                                    <SortHeader table={table} column="size" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Size</SortHeader>
                                    <SortHeader table={table} column="uploadedBy" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Uploaded By</SortHeader>
                                    <SortHeader table={table} column="uploaded" style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Upload Date</SortHeader>
                                    <th style={{ padding: '12px', textAlign: 'left', borderBottom: '1px solid var(--line)' }}>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {fileUploads.length === 0 ? (
                                    <tr>
                                        <td colSpan="8" style={{
                                            padding: '20px',
                                            textAlign: 'center',
                                            color: 'var(--ink-muted)',
                                            fontStyle: 'italic',
                                            borderBottom: 'none'
                                        }}>
                                            No files uploaded yet
                                        </td>
                                    </tr>
                                ) : (
                                    table.rows.map((upload, index) => {
                                        return (
                                        <tr key={upload.id} style={{ backgroundColor: index % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)' }}>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                <div style={{ fontWeight: 'bold' }}>
                                                    <a href={buildFileUrl(upload.file_name)} download={upload.original_name}>
                                                        {upload.original_name}
                                                    </a>
                                                </div>
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {upload.description ? (
                                                    <span style={{ fontSize: '13px', color: 'var(--ink)' }}>{upload.description}</span>
                                                ) : (
                                                    <span style={{ fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic' }}>-</span>
                                                )}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                <span style={{
                                                    padding: '4px 8px',
                                                    borderRadius: '12px',
                                                    fontSize: '12px',
                                                    backgroundColor: 'var(--line)',
                                                    color: 'var(--ink-muted)'
                                                }}>
                                                    {upload.file_category}
                                                </span>
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {upload.roles && upload.roles.length > 0 ? (
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                        {upload.roles.map(role => (
                                                            <span
                                                                key={role}
                                                                style={{
                                                                    padding: '2px 6px',
                                                                    borderRadius: '8px',
                                                                    fontSize: '11px',
                                                                    backgroundColor: 'var(--brand)',
                                                                    color: 'var(--on-chrome)'
                                                                }}
                                                            >
                                                                {role}
                                                            </span>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <span style={{ fontSize: '12px', color: 'var(--ink-muted)', fontStyle: 'italic' }}>All users</span>
                                                )}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {formatFileSize(upload.file_size)}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {upload.first_name} {upload.last_name}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                {formatDate(upload.upload_timestamp)}
                                            </td>
                                            <td style={{ padding: '12px', borderBottom: '1px solid var(--line)' }}>
                                                <div style={{ display: 'flex', gap: '8px' }}>
                                                    <button
                                                        onClick={() => handleEditFile(upload)}
                                                        style={{
                                                            padding: '6px 12px',
                                                            backgroundColor: 'var(--brand)',
                                                            color: 'var(--on-chrome)',
                                                            border: 'none',
                                                            borderRadius: '4px',
                                                            cursor: 'pointer',
                                                            fontSize: '12px'
                                                        }}
                                                        onMouseOver={(e) => e.target.style.backgroundColor = 'var(--brand-dark)'}
                                                        onMouseOut={(e) => e.target.style.backgroundColor = 'var(--brand)'}
                                                        title="Edit category and description"
                                                    >
                                                        Edit
                                                    </button>
                                                    <button
                                                        onClick={() => handleDeleteFile(upload.id, upload.original_name)}
                                                        style={{
                                                            padding: '6px 12px',
                                                            backgroundColor: 'var(--danger)',
                                                            color: 'var(--on-chrome)',
                                                            border: 'none',
                                                            borderRadius: '4px',
                                                            cursor: 'pointer',
                                                            fontSize: '12px'
                                                        }}
                                                        onMouseOver={(e) => e.target.style.backgroundColor = 'var(--danger)'}
                                                        onMouseOut={(e) => e.target.style.backgroundColor = 'var(--danger)'}
                                                    >
                                                        Delete
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Edit File Modal */}
            {editingFile && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'var(--shade)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    zIndex: 1000
                }}>
                    <div style={{
                        backgroundColor: 'var(--surface)',
                        borderRadius: '8px',
                        padding: '30px',
                        maxWidth: '500px',
                        width: '90%',
                        maxHeight: '90vh',
                        overflow: 'auto'
                    }}>
                        <h3 style={{ marginTop: 0, marginBottom: '20px' }}>Edit File</h3>

                        {editError && (
                            <div style={{
                                padding: '10px',
                                backgroundColor: 'var(--danger-soft)',
                                color: 'var(--danger)',
                                borderRadius: '4px',
                                marginBottom: '15px'
                            }}>
                                {editError}
                            </div>
                        )}

                        <div style={{ marginBottom: '15px' }}>
                            <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                File Name:
                            </label>
                            <div style={{
                                padding: '8px',
                                backgroundColor: 'var(--surface-alt)',
                                borderRadius: '4px',
                                color: 'var(--ink-muted)'
                            }}>
                                {editingFile.original_name}
                            </div>
                        </div>

                        <div style={{ marginBottom: '15px' }}>
                            <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                Category: <span style={{ color: 'var(--danger)' }}>*</span>
                            </label>
                            <select
                                value={editCategory}
                                onChange={(e) => setEditCategory(e.target.value)}
                                style={{
                                    width: '100%',
                                    padding: '8px',
                                    borderRadius: '4px',
                                    border: '1px solid var(--line)'
                                }}
                            >
                                <option value="certificate">Certificate</option>
                                <option value="document">Document</option>
                                <option value="image">Image</option>
                                <option value="manual">Manual</option>
                                <option value="other">Other</option>
                                <option value="publication">Publication</option>
                                <option value="report">Report</option>
                                <option value="sop">SOP (Standard Operating Procedure)</option>
                            </select>
                        </div>

                        <div style={{ marginBottom: '20px' }}>
                            <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                Description:
                            </label>
                            <textarea
                                value={editDescription}
                                onChange={(e) => setEditDescription(e.target.value)}
                                placeholder="Brief description of the file"
                                rows={3}
                                style={{
                                    width: '100%',
                                    padding: '8px',
                                    borderRadius: '4px',
                                    border: '1px solid var(--line)',
                                    resize: 'vertical'
                                }}
                            />
                        </div>

                        {/* Role Management Section */}
                        <div style={{ marginBottom: '20px', padding: '15px', border: '1px solid var(--line)', borderRadius: '4px', backgroundColor: 'var(--surface-alt)' }}>
                            <label style={{ display: 'block', marginBottom: '10px', fontWeight: 'bold' }}>
                                Access Roles:
                            </label>
                            <p style={{ fontSize: '12px', color: 'var(--ink-muted)', marginBottom: '10px' }}>
                                Assign roles to control which users can access this file
                            </p>

                            {/* Add Role Interface */}
                            <div style={{ display: 'flex', gap: '8px', marginBottom: '10px' }}>
                                <select
                                    value={roleToAdd}
                                    onChange={(e) => setRoleToAdd(e.target.value)}
                                    style={{
                                        flex: 1,
                                        padding: '6px',
                                        borderRadius: '4px',
                                        border: '1px solid var(--line)',
                                        fontSize: '13px'
                                    }}
                                >
                                    <option value="">Select a role to add...</option>
                                    {availableRoles.filter(r => !selectedRoles.includes(r)).map(role => (
                                        <option key={role} value={role}>{role}</option>
                                    ))}
                                </select>
                                <button
                                    onClick={handleAddRole}
                                    disabled={!roleToAdd}
                                    style={{
                                        padding: '6px 12px',
                                        backgroundColor: roleToAdd ? 'var(--status-ok)' : 'var(--line)',
                                        color: 'var(--on-chrome)',
                                        border: 'none',
                                        borderRadius: '4px',
                                        cursor: roleToAdd ? 'pointer' : 'not-allowed',
                                        fontSize: '13px'
                                    }}
                                >
                                    Add
                                </button>
                            </div>

                            {/* Selected Roles Display */}
                            {selectedRoles.length === 0 ? (
                                <div style={{ fontSize: '13px', color: 'var(--ink-muted)', fontStyle: 'italic', padding: '8px' }}>
                                    No roles assigned (file accessible to all users)
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                    {selectedRoles.map(role => (
                                        <div
                                            key={role}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '6px',
                                                padding: '4px 8px',
                                                backgroundColor: 'var(--brand)',
                                                color: 'var(--on-chrome)',
                                                borderRadius: '12px',
                                                fontSize: '12px'
                                            }}
                                        >
                                            <span>{role}</span>
                                            <button
                                                onClick={() => handleRemoveRole(role)}
                                                style={{
                                                    background: 'transparent',
                                                    border: 'none',
                                                    color: 'var(--on-chrome)',
                                                    cursor: 'pointer',
                                                    fontSize: '14px',
                                                    padding: 0,
                                                    lineHeight: '1'
                                                }}
                                                title="Remove role"
                                            >
                                                ×
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                            <button
                                onClick={handleCancelEdit}
                                disabled={saving}
                                style={{
                                    padding: '10px 20px',
                                    backgroundColor: 'var(--neutral)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: saving ? 'not-allowed' : 'pointer',
                                    fontSize: '14px'
                                }}
                            >
                                Cancel
                            </button>
                            <button
                                onClick={handleSaveEdit}
                                disabled={saving}
                                style={{
                                    padding: '10px 20px',
                                    backgroundColor: 'var(--status-ok)',
                                    color: 'var(--on-chrome)',
                                    border: 'none',
                                    borderRadius: '4px',
                                    cursor: saving ? 'not-allowed' : 'pointer',
                                    fontSize: '14px'
                                }}
                            >
                                {saving ? 'Saving...' : 'Save Changes'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

export default FileUploadTab;
