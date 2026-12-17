import React, { useState, useEffect } from 'react';
import api, { buildFileUrl } from './api/client';
import { announcementsChanged } from './config/announcementsEvents';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';
import AttachmentList from './components/AttachmentList';

function AnnouncementsTab({ userData }) {
    const [announcements, setAnnouncements] = useState([]);
    const [userFiles, setUserFiles] = useState([]);
    const [error, setError] = useState('');
    const [notification, setNotification] = useState('');
    // Remembered per user (pageState.js): the form being open, which announcement it edits (just its id) and what is
    // typed in it - a draft that survives leaving the page or a reload, cleared on Create/Update/Cancel.
    const EMPTY_FORM = { title: '', content: '', image_file_id: null, weight: 5, status: 'active', attachments: [] };
    const [editingAnnouncement, setEditingAnnouncement] = usePageState('core.announcements.editing', null);
    const [showForm, setShowForm] = usePageState('core.announcements.showForm', false);
    const [formData, setFormData, resetFormData] = usePageState('core.announcements.draft', EMPTY_FORM);

    const [uploading, setUploading] = useState(false);

    useEffect(() => {
        fetchAnnouncements();
        fetchUserFiles();
    }, []);

    const fetchAnnouncements = async () => {
        try {
            const res = await api.get('/announcements/all');
            setAnnouncements(res.data || []);
            // an announcement that was being edited and is gone now: close the form quietly
            const list = res.data || [];
            if (editingAnnouncement && !list.some((a) => a.id === editingAnnouncement.id)) { setEditingAnnouncement(null); resetFormData(); setShowForm(false); }
            setError('');
        } catch (err) {
            console.error('Error fetching announcements:', err);
            setError('Failed to load announcements');
        }
    };

    const fetchUserFiles = async () => {
        try {
            const response = await api.get('/files', { cache: true, ttl: 60000 });
            const imageFiles = (response.data || []).filter(file =>
                file.file_category === 'image' &&
                file.file_type && file.file_type.startsWith('image/')
            );
            setUserFiles(imageFiles);
        } catch (err) {
            console.error('Error fetching user files:', err);
            setUserFiles([]);
        }
    };

    const handleEdit = (announcement) => {
        setEditingAnnouncement({ id: announcement.id });
        setFormData({
            title: announcement.title,
            content: announcement.content,
            image_file_id: announcement.image_file_id,
            weight: announcement.weight,
            status: announcement.status,
            attachments: announcement.attachments || []
        });
        setShowForm(true);
    };

    const handleCancel = () => {
        setEditingAnnouncement(null);
        resetFormData();
        setShowForm(false);
    };

    // A picked file is uploaded at once (so the draft keeps it over a reload) and attached when the form is saved.
    const attachFiles = async (e) => {
        const picked = Array.from(e.target.files || []);
        e.target.value = '';
        setUploading(true);
        setError('');
        for (const file of picked) {
            try {
                const body = new FormData();
                body.append('file', file);
                body.append('file_category', 'document');
                body.append('description', 'Announcement attachment');
                const res = await api.post('/files/upload', body, { headers: { 'Content-Type': 'multipart/form-data' } });
                const added = { id: res.data.fileId, file_name: res.data.file.filename, original_name: res.data.file.originalName, file_size: res.data.file.size };
                setFormData((draft) => ({ ...draft, attachments: [...(draft.attachments || []), added] }));
            } catch (err) {
                console.error('Error uploading attachment:', err);
                setError(`${file.name} could not be uploaded. PDF, pictures and plain text files up to 50 MB can be attached.`);
            }
        }
        setUploading(false);
    };

    const removeAttachment = (id) => setFormData((draft) => ({ ...draft, attachments: (draft.attachments || []).filter((a) => a.id !== id) }));

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (!formData.title || !formData.content) {
            setError('Title and content are required');
            return;
        }

        const { attachments = [], ...fields } = formData;
        const body = { ...fields, attachment_ids: attachments.map((a) => a.id) };
        try {
            if (editingAnnouncement) {
                await api.put(`/announcements/${editingAnnouncement.id}`, body);
                setNotification('✅ Announcement updated successfully');
            } else {
                await api.post('/announcements', body);
                setNotification('✅ Announcement created successfully');
            }
            setTimeout(() => setNotification(''), 5000);
            handleCancel();
            fetchAnnouncements();
            announcementsChanged();
        } catch (err) {
            console.error('Error saving announcement:', err);
            const missing = err.response?.data?.missing;
            if (missing) {
                // a file was deleted since it was attached (or since the draft was kept): take it off and say which
                const gone = attachments.filter((a) => missing.includes(a.id)).map((a) => a.original_name);
                missing.forEach(removeAttachment);
                setError(`${gone.join(', ')} no longer exists and was taken off. Save again.`);
            } else {
                setError(err.response?.data?.error || 'Failed to save announcement');
            }
        }
    };

    const handleDelete = async (id) => {
        if (!window.confirm('Are you sure you want to delete this announcement?')) {
            return;
        }

        try {
            await api.delete(`/announcements/${id}`);
            setNotification('✅ Announcement deleted successfully');
            setTimeout(() => setNotification(''), 5000);
            fetchAnnouncements();
            announcementsChanged();
        } catch (err) {
            console.error('Error deleting announcement:', err);
            setError('Failed to delete announcement');
        }
    };

    const toggleStatus = async (announcement) => {
        try {
            const newStatus = announcement.status === 'active' ? 'suspended' : 'active';
            await api.put(`/announcements/${announcement.id}`, {
                ...announcement,
                status: newStatus
            });
            setNotification(`✅ Announcement ${newStatus === 'active' ? 'activated' : 'suspended'}`);
            setTimeout(() => setNotification(''), 5000);
            fetchAnnouncements();
            announcementsChanged();
        } catch (err) {
            console.error('Error toggling status:', err);
            setError('Failed to update status');
        }
    };

    return (
        <div style={{ padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <h3 style={{ margin: 0 }}>Announcements Management<HelpIcon module="core" page="announcements" /></h3>
                <button
                    onClick={() => setShowForm(true)}
                    style={{
                        padding: '10px 20px',
                        backgroundColor: 'var(--brand)',
                        color: 'var(--on-chrome)',
                        border: 'none',
                        borderRadius: '4px',
                        cursor: 'pointer'
                    }}
                >
                    + New Announcement
                </button>
            </div>

            {error && (
                <div style={{
                    backgroundColor: 'var(--danger-soft)',
                    border: '1px solid var(--danger)',
                    color: 'var(--danger)',
                    padding: '12px 20px',
                    borderRadius: '6px',
                    marginBottom: '20px'
                }}>
                    {error}
                </div>
            )}

            {notification && (
                <div style={{
                    backgroundColor: 'var(--ok-soft)',
                    border: '1px solid var(--status-ok)',
                    color: 'var(--status-ok)',
                    padding: '12px 20px',
                    borderRadius: '6px',
                    marginBottom: '20px'
                }}>
                    {notification}
                </div>
            )}

            {/* Form Modal */}
            {showForm && (
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    backgroundColor: 'var(--shade)',
                    display: 'flex',
                    justifyContent: 'center',
                    alignItems: 'center',
                    zIndex: 1000
                }}>
                    <div style={{
                        backgroundColor: 'var(--surface)',
                        padding: '30px',
                        borderRadius: '8px',
                        width: '90%',
                        maxWidth: '600px',
                        maxHeight: '80vh',
                        overflowY: 'auto'
                    }}>
                        <h3 style={{ marginTop: 0 }}>{editingAnnouncement ? 'Edit' : 'Create'} Announcement</h3>
                        <form onSubmit={handleSubmit}>
                            <div style={{ marginBottom: '15px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Title *
                                </label>
                                <input
                                    type="text"
                                    value={formData.title}
                                    onChange={(e) => setFormData({...formData, title: e.target.value})}
                                    style={{
                                        width: '100%',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px'
                                    }}
                                    required
                                />
                            </div>

                            <div style={{ marginBottom: '15px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Content *
                                </label>
                                <textarea
                                    value={formData.content}
                                    onChange={(e) => setFormData({...formData, content: e.target.value})}
                                    style={{
                                        width: '100%',
                                        height: '150px',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px',
                                        resize: 'vertical'
                                    }}
                                    required
                                />
                            </div>

                            <div style={{ marginBottom: '15px' }}>
                                <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Image (optional)
                                </label>
                                <select
                                    value={formData.image_file_id || ''}
                                    onChange={(e) => setFormData({...formData, image_file_id: e.target.value ? parseInt(e.target.value) : null})}
                                    style={{
                                        width: '100%',
                                        padding: '8px',
                                        border: '1px solid var(--line)',
                                        borderRadius: '4px'
                                    }}
                                >
                                    <option value="">No image</option>
                                    {userFiles.map(file => (
                                        <option key={file.id} value={file.id}>
                                            {file.original_name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div style={{ marginBottom: '15px' }}>
                                <label htmlFor="announcement-attachments" style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                    Attachments (optional)
                                </label>
                                <AttachmentList files={formData.attachments || []} onRemove={removeAttachment} />
                                <input id="announcement-attachments" type="file" multiple accept=".pdf,.txt,image/*" onChange={attachFiles} disabled={uploading} />
                                {uploading && <span style={{ marginLeft: '8px', color: 'var(--ink-muted)' }}>Uploading…</span>}
                            </div>

                            <div style={{ display: 'flex', gap: '15px', marginBottom: '15px' }}>
                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        Weight (1-10)
                                    </label>
                                    <input
                                        type="number"
                                        min="1"
                                        max="10"
                                        value={formData.weight}
                                        onChange={(e) => setFormData({...formData, weight: parseInt(e.target.value)})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px'
                                        }}
                                    />
                                </div>

                                <div style={{ flex: 1 }}>
                                    <label style={{ display: 'block', marginBottom: '5px', fontWeight: 'bold' }}>
                                        Status
                                    </label>
                                    <select
                                        value={formData.status}
                                        onChange={(e) => setFormData({...formData, status: e.target.value})}
                                        style={{
                                            width: '100%',
                                            padding: '8px',
                                            border: '1px solid var(--line)',
                                            borderRadius: '4px'
                                        }}
                                    >
                                        <option value="active">Active</option>
                                        <option value="suspended">Suspended</option>
                                    </select>
                                </div>
                            </div>

                            {error && <div role="alert" style={{ color: 'var(--danger)', marginBottom: '10px' }}>{error}</div>}
                            <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                                <button
                                    type="button"
                                    onClick={handleCancel}
                                    style={{
                                        padding: '10px 20px',
                                        backgroundColor: 'var(--neutral)',
                                        color: 'var(--on-chrome)',
                                        border: 'none',
                                        borderRadius: '4px',
                                        cursor: 'pointer'
                                    }}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={uploading}
                                    style={{
                                        padding: '10px 20px',
                                        backgroundColor: 'var(--brand)',
                                        color: 'var(--on-chrome)',
                                        border: 'none',
                                        borderRadius: '4px',
                                        cursor: 'pointer'
                                    }}
                                >
                                    {editingAnnouncement ? 'Update' : 'Create'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Announcements List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '15px' }}>
                {announcements.length === 0 ? (
                    <div style={{
                        textAlign: 'center',
                        padding: '40px',
                        backgroundColor: 'var(--surface-alt)',
                        borderRadius: '8px',
                        color: 'var(--ink-muted)'
                    }}>
                        No announcements yet. Create your first one!
                    </div>
                ) : (
                    announcements.map(announcement => (
                        <div
                            key={announcement.id}
                            style={{
                                backgroundColor: 'var(--surface)',
                                border: '1px solid var(--line)',
                                borderRadius: '8px',
                                padding: '20px',
                                opacity: announcement.status === 'suspended' ? 0.6 : 1
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                <div style={{ flex: 1 }}>
                                    <h4 style={{ margin: '0 0 10px 0' }}>{announcement.title}</h4>
                                    <p style={{ margin: '0 0 10px 0', whiteSpace: 'pre-wrap' }}>{announcement.content}</p>
                                    {announcement.image_file_id && announcement.file_name && (
                                        <img
                                            src={buildFileUrl(announcement.file_name)}
                                            alt={announcement.title}
                                            style={{
                                                maxWidth: '200px',
                                                maxHeight: '150px',
                                                objectFit: 'contain',
                                                marginTop: '10px',
                                                border: '1px solid var(--line)',
                                                borderRadius: '4px'
                                            }}
                                        />
                                    )}
                                    <AttachmentList files={announcement.attachments || []} />
                                    <div style={{ fontSize: '12px', color: 'var(--ink-muted)', marginTop: '10px' }}>
                                        Weight: {announcement.weight} | Status: {announcement.status}
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: '10px' }}>
                                    <button
                                        onClick={() => handleEdit(announcement)}
                                        style={{
                                            padding: '5px 10px',
                                            backgroundColor: 'var(--info)',
                                            color: 'var(--on-chrome)',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            fontSize: '12px'
                                        }}
                                    >
                                        Edit
                                    </button>
                                    <button
                                        onClick={() => toggleStatus(announcement)}
                                        style={{
                                            padding: '5px 10px',
                                            backgroundColor: announcement.status === 'active' ? 'var(--status-warn)' : 'var(--status-ok)',
                                            color: 'var(--on-chrome)',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            fontSize: '12px'
                                        }}
                                    >
                                        {announcement.status === 'active' ? 'Suspend' : 'Activate'}
                                    </button>
                                    <button
                                        onClick={() => handleDelete(announcement.id)}
                                        style={{
                                            padding: '5px 10px',
                                            backgroundColor: 'var(--danger)',
                                            color: 'var(--on-chrome)',
                                            border: 'none',
                                            borderRadius: '4px',
                                            cursor: 'pointer',
                                            fontSize: '12px'
                                        }}
                                    >
                                        Delete
                                    </button>
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
}

export default AnnouncementsTab;
