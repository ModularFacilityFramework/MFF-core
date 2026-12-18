import React, { useState, useEffect } from 'react';
import api, { buildFileUrl } from './api/client';
import { announcementsChanged } from './config/announcementsEvents';
import { usePageState } from './hooks/usePageState';
import { useSearchedRows } from './tables/useSearchedRows';
import { HelpIcon } from './userHelp/HelpIcon';
import AttachmentList from './components/AttachmentList';
import Dialog from './components/Dialog';
import ImageCropper from './components/ImageCropper';
import SearchBox from './components/SearchBox';

// Announcements: "+ New Announcement" above the list and "Edit" on each announcement open one dialog over the page (the
// user's rule 4a). A picture is chosen from the computer, cropped in core's ImageCropper (the banner shows it small and
// wide, so 2 to 1) and uploaded; it shows as a small thumbnail beside the text. The search box above the list is core's
// (rule 4b); the text typed in it is kept per user.

const EMPTY_FORM = { title: '', content: '', image_file_id: null, image_file_name: null, weight: 5, status: 'active', attachments: [] };
// what the search box looks in
const SEARCH_FIELDS = ['title', 'content', 'status', (a) => (a.attachments || []).map((f) => f.original_name).join(' ')];

function AnnouncementsTab() {
    const [announcements, setAnnouncements] = useState([]);
    const [error, setError] = useState('');
    const [formError, setFormError] = useState('');
    const [notification, setNotification] = useState('');
    // Remembered per user (pageState.js): the form being open, which announcement it edits (just its id) and what is
    // typed in it - a draft that survives leaving the page or a reload, cleared on Create/Save/Cancel.
    const [editingAnnouncement, setEditingAnnouncement] = usePageState('core.announcements.editing', null);
    const [showForm, setShowForm] = usePageState('core.announcements.showForm', false);
    const [formData, setFormData, resetFormData] = usePageState('core.announcements.draft', EMPTY_FORM);

    const [uploading, setUploading] = useState(false);
    // the picture being cropped (a File cannot be remembered over a reload)
    const [cropping, setCropping] = useState(null);

    const search = useSearchedRows(announcements, { rememberAs: 'core.announcements.list', fields: SEARCH_FIELDS });

    useEffect(() => {
        fetchAnnouncements();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const fetchAnnouncements = async () => {
        try {
            const res = await api.get('/announcements/all');
            const list = res.data || [];
            setAnnouncements(list);
            // an announcement that was being edited and is gone now: close the form quietly
            if (editingAnnouncement && !list.some((a) => a.id === editingAnnouncement.id)) { setEditingAnnouncement(null); resetFormData(); setShowForm(false); }
            setError('');
        } catch (err) {
            console.error('Error fetching announcements:', err);
            setError('Failed to load announcements');
        }
    };

    const handleNew = () => {
        setEditingAnnouncement(null);
        resetFormData();
        setFormError('');
        setShowForm(true);
    };

    const handleEdit = (announcement) => {
        setEditingAnnouncement({ id: announcement.id });
        setFormData({
            title: announcement.title,
            content: announcement.content,
            image_file_id: announcement.image_file_id,
            image_file_name: announcement.file_name || null,
            weight: announcement.weight,
            status: announcement.status,
            attachments: announcement.attachments || []
        });
        setFormError('');
        setShowForm(true);
    };

    // Cancel, the x and Escape: close and drop what was typed
    const handleCancel = () => {
        setEditingAnnouncement(null);
        resetFormData();
        setFormError('');
        setCropping(null);
        setShowForm(false);
    };

    // A picked file is uploaded at once (so the draft keeps it over a reload) and attached when the form is saved.
    const attachFiles = async (e) => {
        const picked = Array.from(e.target.files || []);
        e.target.value = '';
        setUploading(true);
        setFormError('');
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
                setFormError(`${file.name} could not be uploaded. PDF, pictures and plain text files up to 50 MB can be attached.`);
            }
        }
        setUploading(false);
    };

    const removeAttachment = (id) => setFormData((draft) => ({ ...draft, attachments: (draft.attachments || []).filter((a) => a.id !== id) }));

    // The announcement's picture: chosen, cropped, then uploaded.
    const pickPicture = (e) => {
        const file = (e.target.files || [])[0];
        e.target.value = '';
        if (file) setCropping(file);
    };

    const uploadPicture = async (blob, fileName) => {
        setCropping(null);
        setUploading(true);
        setFormError('');
        try {
            const body = new FormData();
            body.append('file', blob, fileName);
            body.append('file_category', 'image');
            body.append('description', 'Announcement picture');
            const res = await api.post('/files/upload', body, { headers: { 'Content-Type': 'multipart/form-data' } });
            setFormData((draft) => ({ ...draft, image_file_id: res.data.fileId, image_file_name: res.data.file.filename }));
        } catch (err) {
            console.error('Error uploading picture:', err);
            setFormError('The picture could not be uploaded.');
        }
        setUploading(false);
    };

    const removePicture = () => setFormData((draft) => ({ ...draft, image_file_id: null, image_file_name: null }));

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (uploading) return;

        if (!formData.title || !formData.content) {
            setFormError('Title and content are required');
            return;
        }

        // eslint-disable-next-line no-unused-vars
        const { attachments = [], image_file_name, ...fields } = formData;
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
                setFormError(`${gone.join(', ')} no longer exists and was taken off. Save again.`);
            } else {
                setFormError(err.response?.data?.error || 'Failed to save announcement');
            }
        }
    };

    const handleDelete = async (id) => {
        // a permanent delete: the one thing that is asked about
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

    const editing = !!editingAnnouncement;

    return (
        <div style={{ padding: '20px' }}>
            <div className="mff-toolbar" style={{ justifyContent: 'space-between' }}>
                <h3 style={{ margin: 0 }}>Announcements Management<HelpIcon module="core" page="announcements" /></h3>
                <button type="button" className="mff-btn mff-btn-primary" onClick={handleNew}>+ New Announcement</button>
            </div>

            {error && <div className="mff-error" role="alert">{error}</div>}
            {notification && <div className="mff-ok" role="status">{notification}</div>}

            {announcements.length > 0 && <SearchBox search={search} placeholder="Search announcements" />}

            {/* Announcements List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                {announcements.length === 0 ? (
                    <div className="mff-box mff-muted" style={{ textAlign: 'center' }}>
                        No announcements yet. Create your first one!
                    </div>
                ) : !search.rows.length ? (
                    <div className="mff-muted">No announcement matches.</div>
                ) : (
                    search.rows.map((announcement) => (
                        <div key={announcement.id} className="mff-box" style={{ marginBottom: 0, opacity: announcement.status === 'suspended' ? 0.6 : 1 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
                                <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start', flex: 1, minWidth: '240px' }}>
                                    {announcement.image_file_id && announcement.file_name && (
                                        <img src={buildFileUrl(announcement.file_name)} alt={announcement.title}
                                            style={{ width: '80px', height: '40px', objectFit: 'cover', flexShrink: 0, border: '1px solid var(--line)', borderRadius: '4px' }} />
                                    )}
                                    <div style={{ flex: 1 }}>
                                        <h4 style={{ margin: '0 0 6px 0' }}>{announcement.title}</h4>
                                        <p style={{ margin: '0 0 6px 0', whiteSpace: 'pre-wrap' }}>{announcement.content}</p>
                                        <AttachmentList files={announcement.attachments || []} />
                                        <div className="mff-hint" style={{ margin: '6px 0 0' }}>
                                            Weight: {announcement.weight} | Status: {announcement.status}
                                        </div>
                                    </div>
                                </div>
                                <div className="mff-toolbar" style={{ margin: 0 }}>
                                    <button type="button" className="mff-btn mff-btn-small" aria-label={`Edit ${announcement.title}`} onClick={() => handleEdit(announcement)}>Edit</button>
                                    <button type="button" className="mff-btn mff-btn-small" onClick={() => toggleStatus(announcement)}>
                                        {announcement.status === 'active' ? 'Suspend' : 'Activate'}
                                    </button>
                                    <button type="button" className="mff-btn mff-btn-small mff-btn-danger" onClick={() => handleDelete(announcement.id)}>Delete</button>
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>

            {showForm && (
                <Dialog title={`${editing ? 'Edit' : 'Create'} Announcement`} onClose={handleCancel} width={620}
                    actions={(
                        <>
                            <button type="button" className="mff-btn" onClick={handleCancel}>Cancel</button>
                            <button type="button" className="mff-btn mff-btn-primary" disabled={uploading} onClick={handleSubmit}>{editing ? 'Save' : 'Create'}</button>
                        </>
                    )}>
                    <form onSubmit={handleSubmit}>
                        <div className="mff-field">
                            <label className="mff-label" htmlFor="announcement-title">Title *</label>
                            <input id="announcement-title" className="mff-input mff-input-block" type="text" value={formData.title}
                                onChange={(e) => setFormData({ ...formData, title: e.target.value })} required />
                        </div>

                        <div className="mff-field">
                            <label className="mff-label" htmlFor="announcement-content">Content *</label>
                            <textarea id="announcement-content" className="mff-input mff-input-block" rows={6} value={formData.content}
                                onChange={(e) => setFormData({ ...formData, content: e.target.value })} required />
                        </div>

                        <div className="mff-field">
                            <label className="mff-label" htmlFor="announcement-image">Image (optional)</label>
                            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                                {formData.image_file_id && formData.image_file_name && (
                                    <img src={buildFileUrl(formData.image_file_name)} alt="Chosen thumbnail"
                                        style={{ width: '80px', height: '40px', objectFit: 'cover', border: '1px solid var(--line)', borderRadius: '4px' }} />
                                )}
                                {formData.image_file_id && !formData.image_file_name && <span className="mff-muted">A picture is chosen.</span>}
                                <input id="announcement-image" type="file" accept="image/*" onChange={pickPicture} disabled={uploading} />
                                {formData.image_file_id && (
                                    <button type="button" className="mff-btn mff-btn-small" onClick={removePicture}>Remove picture</button>
                                )}
                            </div>
                        </div>

                        <div className="mff-field">
                            <label className="mff-label" htmlFor="announcement-attachments">Attachments (optional)</label>
                            <AttachmentList files={formData.attachments || []} onRemove={removeAttachment} />
                            <input id="announcement-attachments" type="file" multiple accept=".pdf,.txt,image/*" onChange={attachFiles} disabled={uploading} />
                            {uploading && <span className="mff-muted" style={{ marginLeft: '8px' }}>Uploading…</span>}
                        </div>

                        <div style={{ display: 'flex', gap: '15px' }}>
                            <div className="mff-field" style={{ flex: 1 }}>
                                <label className="mff-label" htmlFor="announcement-weight">Weight (1-10)</label>
                                <input id="announcement-weight" className="mff-input mff-input-block" type="number" min="1" max="10" value={formData.weight}
                                    onChange={(e) => setFormData({ ...formData, weight: parseInt(e.target.value, 10) })} />
                            </div>
                            <div className="mff-field" style={{ flex: 1 }}>
                                <label className="mff-label" htmlFor="announcement-status">Status</label>
                                <select id="announcement-status" className="mff-input mff-input-block" value={formData.status}
                                    onChange={(e) => setFormData({ ...formData, status: e.target.value })}>
                                    <option value="active">Active</option>
                                    <option value="suspended">Suspended</option>
                                </select>
                            </div>
                        </div>

                        {formError && <div className="mff-error" role="alert">{formError}</div>}
                    </form>
                </Dialog>
            )}

            {cropping && <ImageCropper file={cropping} aspect={2} maxWidth={1200} onDone={uploadPicture} onCancel={() => setCropping(null)} />}
        </div>
    );
}

export default AnnouncementsTab;
