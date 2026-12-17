import React, { useEffect, useState } from 'react';
import { formatDateTime } from './dates';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';
import ShareDialog from './components/ShareDialog';
import UserPicker from './components/UserPicker';

const SHARE_LEVELS = [{ value: 'view', label: 'View' }, { value: 'edit', label: 'Can edit' }];
const SHARE_WORDS = { current: 'Shared with', empty: 'Not shared with anyone yet.', add: 'Add people', added: 'Shared' };

// The stored shares as one line per person (a person shared with twice is still one), then any to a role or a link.
async function shareRows(items) {
  const ids = [...new Set(items.filter((s) => s.target_user_id).map((s) => Number(s.target_user_id)))];
  // without the names the shares are still listed, by number
  const found = ids.length ? await api.get('/directory', { params: { ids: ids.join(',') } }).then((r) => r.data?.users || [], () => []) : [];
  const nameOf = new Map(found.map((u) => [Number(u.id), u.label]));
  const people = ids.map((id) => {
    const mine = items.filter((s) => Number(s.target_user_id) === id);
    return { type: 'user', id, label: nameOf.get(id) || `User ${id}`, level: mine.some((s) => s.can_edit) ? 'edit' : 'view', shareIds: mine.map((s) => s.id) };
  });
  const others = items.filter((s) => !s.target_user_id).map((s) => ({
    type: s.target_role ? 'role' : 'link', id: s.id, label: `${s.target_role || `share ${s.id}`}${s.can_edit ? ' (can edit)' : ''}`, noLevel: true, shareIds: [s.id]
  }));
  return [...people, ...others];
}

function CollaborationPage() {
  // Remembered per user (pageState.js): the chosen item, the comment being typed and the share form
  const [entity, setEntity] = usePageState('core.collaboration.entity', 'files', ['files', 'users']);
  const [entityId, setEntityId] = usePageState('core.collaboration.entityId', '');

  const [comments, setComments] = useState([]);
  const [newComment, setNewComment, resetNewComment] = usePageState('core.collaboration.comment', '');
  const [shares, setShares] = useState([]);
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
      setShares(await shareRows(res.data?.items || []));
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

  const sharesOf = (type, id) => shares.find((s) => s.type === type && String(s.id) === String(id))?.shareIds || [];
  const removeShares = async (ids) => { for (const id of ids) await api.delete(`/shares/${id}`); };

  // Choosing a level for someone already listed replaces their share: the new one first, so they are never without one.
  const addShare = async ({ type, id, level }) => {
    if (!canLoad) return;
    const before = sharesOf(type, id);
    await api.post('/shares', { entity, entityId: Number(entityId), targetUserId: Number(id), canEdit: level === 'edit' });
    await removeShares(before);
    await loadShares();
  };

  const revokeShare = async ({ type, id }) => {
    try { await removeShares(sharesOf(type, id)); } finally { await loadShares(); }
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
        {entity === 'users' ? (
          <UserPicker value={Number(entityId) || null} includeNoLogin placeholder="Search people"
            onChange={(id) => setEntityId(id ? String(id) : '')} />
        ) : (
          <input type="number" min="1" placeholder="Entity ID" value={entityId} onChange={(e) => setEntityId(e.target.value)} />
        )}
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
            <ShareDialog inline title="Sharing" levels={SHARE_LEVELS} words={SHARE_WORDS} showGroups={false} includeNoLogin
              rememberAs="core.collaboration.share" grants={shares} onGrant={addShare} onRevoke={revokeShare} />
          </section>
        </div>
      )}
    </div>
  );
}

export default CollaborationPage;
