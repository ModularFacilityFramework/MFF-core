import React, { useEffect, useState } from 'react';
import { formatDateTime } from './dates';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';

function CollaborationPage() {
  // Remembered per user (pageState.js): the chosen item, the comment being typed and the share form
  const [entity, setEntity] = usePageState('core.collaboration.entity', 'files', ['files', 'users']);
  const [entityId, setEntityId] = usePageState('core.collaboration.entityId', '');

  const [comments, setComments] = useState([]);
  const [newComment, setNewComment, resetNewComment] = usePageState('core.collaboration.comment', '');
  const [shares, setShares] = useState([]);
  const [shareTargetUserId, setShareTargetUserId, resetShareTarget] = usePageState('core.collaboration.shareTarget', '');
  const [shareCanEdit, setShareCanEdit, resetShareCanEdit] = usePageState('core.collaboration.shareCanEdit', false);
  const [error, setError] = useState('');

  const canLoad = entity && parseInt(entityId, 10) > 0;

  const loadComments = async () => {
    if (!canLoad) return;
    try {
      const res = await api.get('/comments', { params: { entity, entityId: Number(entityId) } });
      setComments(res.data?.items || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load comments');
    }
  };

  const loadShares = async () => {
    if (!canLoad) return;
    try {
      const res = await api.get('/shares', { params: { entity, entityId: Number(entityId) } });
      setShares(res.data?.items || []);
    } catch (err) {
      // non-fatal
    }
  };

  useEffect(() => { setComments([]); setShares([]); }, [entity, entityId]);

  // Back on the page with an item remembered: show its comments and shares again without pressing Load.
  useEffect(() => {
    if (canLoad) { loadComments(); loadShares(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onLoad = async (e) => {
    e.preventDefault();
    setError('');
    await Promise.all([loadComments(), loadShares()]);
  };

  const addComment = async () => {
    if (!newComment.trim() || !canLoad) return;
    try {
      await api.post('/comments', { entity, entityId: Number(entityId), body: newComment.trim() });
      resetNewComment();
      await loadComments();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to add comment');
    }
  };

  const addShare = async () => {
    if (!canLoad) return;
    try {
      await api.post('/shares', {
        entity,
        entityId: Number(entityId),
        targetUserId: shareTargetUserId ? Number(shareTargetUserId) : undefined,
        canEdit: !!shareCanEdit
      });
      resetShareTarget();
      resetShareCanEdit();
      await loadShares();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create share');
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <h2>Collaboration<HelpIcon module="core" page="collaboration" /></h2>
      {error && <div style={{ color: 'red' }}>{error}</div>}
      <form onSubmit={onLoad} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <select value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="files">Files</option>
          <option value="users">Users</option>
        </select>
        <input type="number" min="1" placeholder="Entity ID" value={entityId} onChange={(e) => setEntityId(e.target.value)} />
        <button type="submit">Load</button>
      </form>

      {canLoad && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <section>
            <h3>Comments</h3>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <input value={newComment} onChange={(e) => setNewComment(e.target.value)} placeholder="Write a comment" />
              <button onClick={addComment}>Add</button>
            </div>
            <ul>
              {comments.map(c => (
                <li key={c.id}>
                  <div><strong>{c.username}</strong> <small>{formatDateTime(c.created_at)}</small></div>
                  <div>{c.body}</div>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Sharing</h3>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
              <input type="number" min="1" placeholder="Target user ID" value={shareTargetUserId} onChange={(e) => setShareTargetUserId(e.target.value)} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input type="checkbox" checked={shareCanEdit} onChange={(e) => setShareCanEdit(e.target.checked)} /> Can edit
              </label>
              <button onClick={addShare}>Share</button>
            </div>
            <ul>
              {shares.map(s => (
                <li key={s.id}>share #{s.id} — {s.target_user_id ? `to user ${s.target_user_id}` : (s.target_role ? `to role ${s.target_role}` : 'link')} {s.can_edit ? '(edit)' : ''}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

export default CollaborationPage;
