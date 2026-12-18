import React, { useEffect, useState } from 'react';
import { formatDateTime } from './dates';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';
import PeopleBoxes from './components/PeopleBoxes';
import UserPicker from './components/UserPicker';
import Dialog from './components/Dialog';
import SearchBox from './components/SearchBox';
import { useSearchedRows } from './tables/useSearchedRows';

// Sharing is the boxes of names: the small one can edit, the big one can look. A change is saved at once.
const SHARE_BOXES = [{ key: 'edit', title: 'Can edit', empty: 'Nobody' }, { key: 'view', title: 'Can look', main: true, empty: 'Not shared with anyone yet.' }];

// The stored shares as one name per person (a person shared with twice is still one), then any to a role or a link,
// which stay where they are.
async function shareRows(items) {
  const ids = [...new Set(items.filter((s) => s.target_user_id).map((s) => Number(s.target_user_id)))];
  // without the names the shares are still listed, by number
  const found = ids.length ? await api.get('/directory', { params: { ids: ids.join(',') } }).then((r) => r.data?.users || [], () => []) : [];
  const nameOf = new Map(found.map((u) => [Number(u.id), u.label]));
  const people = ids.map((id) => {
    const mine = items.filter((s) => Number(s.target_user_id) === id);
    return { type: 'user', id, label: nameOf.get(id) || `User ${id}`, box: mine.some((s) => s.can_edit) ? 'edit' : 'view', shareIds: mine.map((s) => s.id) };
  });
  const others = items.filter((s) => !s.target_user_id).map((s) => ({
    type: s.target_role ? 'role' : 'link', id: s.id, label: s.target_role || `share ${s.id}`, box: s.can_edit ? 'edit' : 'view', fixed: true, shareIds: [s.id]
  }));
  return [...people, ...others];
}

// A new comment is written in a dialog over the page ("Add a comment" above the list, the user's rule 4a); the search box
// above the comments is core's (rule 4b).
const COMMENT_FIELDS = ['username', 'body', 'created_at'];

function CollaborationPage() {
  // Remembered per user (pageState.js): the chosen item, the comment being typed (and whether its dialog is open) and the share form
  const [entity, setEntity] = usePageState('core.collaboration.entity', 'files', ['files', 'users']);
  const [entityId, setEntityId] = usePageState('core.collaboration.entityId', '');

  const [comments, setComments] = useState([]);
  const [newComment, setNewComment, resetNewComment] = usePageState('core.collaboration.comment', '');
  const [commenting, setCommenting] = usePageState('core.collaboration.commenting', false);
  const [commentError, setCommentError] = useState('');
  const [shares, setShares] = useState([]);
  const [error, setError] = useState('');

  const canLoad = entity && parseInt(entityId, 10) > 0;
  const found = useSearchedRows(comments, { rememberAs: 'core.collaboration.comments', fields: COMMENT_FIELDS });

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

  // Cancel, the x and Escape: close and drop what was typed
  const closeComment = () => { resetNewComment(); setCommenting(false); setCommentError(''); };

  const addComment = async () => {
    if (!newComment.trim() || !canLoad) return;
    try {
      await api.post('/comments', { entity, entityId: Number(entityId), body: newComment.trim() });
      closeComment();
      await loadComments();
    } catch (err) {
      setCommentError(err.response?.data?.message || 'Failed to add comment');
    }
  };

  // Into a box, or out. A new box replaces the person's share: the new one first, so they are never without one.
  const moveShare = async (value, { item, to }) => {
    const before = shares.find((s) => s.type === item.type && s.id === item.id)?.shareIds || [];
    try {
      if (to) await api.post('/shares', { entity, entityId: Number(entityId), targetUserId: Number(item.id), canEdit: to === 'edit' });
      for (const id of before) await api.delete(`/shares/${id}`);
    } finally {
      await loadShares();
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <h2>Collaboration<HelpIcon module="core" page="collaboration" /></h2>
      {error && <div className="mff-error" role="alert">{error}</div>}
      <form onSubmit={onLoad} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <select className="mff-input" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="files">Files</option>
          <option value="users">Users</option>
        </select>
        {entity === 'users' ? (
          <UserPicker value={Number(entityId) || null} includeNoLogin placeholder="Search people"
            onChange={(id) => setEntityId(id ? String(id) : '')} />
        ) : (
          <input className="mff-input" type="number" min="1" placeholder="Entity ID" value={entityId} onChange={(e) => setEntityId(e.target.value)} />
        )}
        <button className="mff-btn mff-btn-primary" type="submit">Load</button>
      </form>

      {canLoad && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <section>
            <h3>Comments</h3>
            <div className="mff-toolbar">
              <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setCommentError(''); setCommenting(true); }}>Add a comment</button>
            </div>
            {comments.length > 0 && <SearchBox search={found} placeholder="Search comments" />}
            {comments.length > 0 && !found.rows.length && <div className="mff-muted">No comment matches.</div>}
            <ul>
              {found.rows.map(c => (
                <li key={c.id}>
                  <div><strong>{c.username}</strong> <small>{formatDateTime(c.created_at)}</small></div>
                  <div>{c.body}</div>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h3>Sharing</h3>
            <PeopleBoxes boxes={SHARE_BOXES} outTitle="Not shared with" includeNoLogin onChange={moveShare}
              value={{ edit: shares.filter((s) => s.box === 'edit'), view: shares.filter((s) => s.box === 'view') }} />
          </section>
        </div>
      )}

      {canLoad && commenting && (
        <Dialog title="Add a comment" onClose={closeComment} width={520}
          actions={(
            <>
              <button type="button" className="mff-btn" onClick={closeComment}>Cancel</button>
              <button type="button" className="mff-btn mff-btn-primary" disabled={!newComment.trim()} onClick={addComment}>Add</button>
            </>
          )}>
          <label className="mff-label" htmlFor="collaboration-comment">Comment</label>
          <textarea id="collaboration-comment" className="mff-input mff-input-block" rows={5} value={newComment}
            onChange={(e) => setNewComment(e.target.value)} placeholder="Write a comment" />
          {commentError && <div className="mff-error" role="alert">{commentError}</div>}
        </Dialog>
      )}
    </div>
  );
}

export default CollaborationPage;
