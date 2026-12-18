import React, { useEffect, useState } from 'react';
import { userOptionLabel } from './userOptions';
import api from './api/client';
import { usePageState } from './hooks/usePageState';
import { HelpIcon } from './userHelp/HelpIcon';
import SearchBox from './components/SearchBox';

function SearchPage() {
  // Remembered per user (pageState.js): the search text and what is searched; the search is run again on return
  const [q, setQ] = usePageState('core.search.q', '');
  const [entity, setEntity] = usePageState('core.search.entity', 'all', ['all', 'users', 'files']);
  const [results, setResults] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const runSearch = async (e) => {
    if (e) e.preventDefault();
    if (!q.trim()) { setError('Enter a search query'); return; }
    setError('');
    setLoading(true);
    try {
      const res = await api.get('/search', { params: { q, entity, page: 1, limit: 10 } });
      setResults(res.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Search failed');
    } finally {
      setLoading(false);
    }
  };

  const saveCurrent = async () => {
    if (!q.trim()) return;
    try {
      await api.post('/search/saved-searches', { name: q.slice(0, 32), entity, query: { q, entity } });
      setError('');
      setMessage('Search saved');
      loadSaved();
    } catch (_) {
      setMessage('');
      setError('Failed to save search');
    }
  };

  const [saved, setSaved] = useState([]);
  const loadSaved = async () => {
    try {
      const res = await api.get('/search/saved-searches');
      setSaved(res.data?.items || []);
    } catch (_) {}
  };
  useEffect(() => { loadSaved(); }, []);
  useEffect(() => { if (q.trim()) runSearch(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  return (
    <div style={{ padding: 20 }}>
      <h2>Advanced Search<HelpIcon module="core" page="search" /></h2>
      <form onSubmit={runSearch} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
        {/* the server does the searching when Search is pressed, so core's search box is used with its own text, kept per user */}
        <div style={{ flex: 1 }}><SearchBox value={q} onChange={setQ} placeholder="Search keywords" /></div>
        <select className="mff-input" aria-label="What to search" value={entity} onChange={(e) => setEntity(e.target.value)}>
          <option value="all">All</option>
          <option value="users">Users</option>
          <option value="files">Files</option>
        </select>
        <button type="submit" className="mff-btn mff-btn-primary" disabled={loading}>{loading ? 'Searching...' : 'Search'}</button>
        <button type="button" className="mff-btn" onClick={saveCurrent}>Save</button>
      </form>
      {error && <div className="mff-error" role="alert" style={{ marginTop: 8 }}>{error}</div>}
      {message && <div className="mff-ok" role="status" style={{ marginTop: 8 }}>{message}</div>}

      {saved.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h4>Saved Searches</h4>
          <ul>
            {saved.map(s => (
              <li key={s.id}>
                <button type="button" className="mff-btn mff-btn-small" onClick={() => { setQ(s.query.q || ''); setEntity(s.entity || 'all'); }}>Load</button>
                <span style={{ marginLeft: 8 }}>{s.name} — {s.entity}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {results && (
        <div style={{ marginTop: 20 }}>
          {results.users && (
            <div style={{ marginBottom: 16 }}>
              <h3>Users ({results.users.total})</h3>
              <ul>
                {results.users.items.map(u => (
                  <li key={u.id}>{userOptionLabel(u)} — {u.email} — {u.status}</li>
                ))}
              </ul>
            </div>
          )}
          {results.files && (
            <div>
              <h3>Files ({results.files.total})</h3>
              <ul>
                {results.files.items.map(f => (
                  <li key={f.id}>{f.original_filename} — {f.mimetype} — {(f.size/1024).toFixed(1)} KB</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default SearchPage;
