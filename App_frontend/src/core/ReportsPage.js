import React, { useEffect, useState } from 'react';
import api from './api/client';
import { HelpIcon } from './userHelp/HelpIcon';

function Bar({ label, value, max }) {
  const width = max ? Math.max(5, Math.round((value / max) * 100)) : 0;
  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      <div style={{ background: 'var(--line)', height: 8, borderRadius: 4 }}>
        <div style={{ width: `${width}%`, background: 'var(--chart-5)', height: 8, borderRadius: 4 }} />
      </div>
    </div>
  );
}

function ReportsPage() {
  const [usersSummary, setUsersSummary] = useState(null);
  const [filesSummary, setFilesSummary] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [exportError, setExportError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [u, f] = await Promise.all([
        api.get('/reports/users-summary'),
        api.get('/reports/files-summary')
      ]);
      setUsersSummary(u.data);
      setFilesSummary(f.data);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load reports');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const exportCsv = async (name) => {
    setExportError('');
    try {
      const res = await api.get(`/reports/${name}.csv`, { responseType: 'blob' });
      const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url; a.download = `${name}.csv`; a.click();
      URL.revokeObjectURL(url);
    } catch (_) {
      setExportError('Export failed');
    }
  };

  return (
    <div style={{ padding: 20 }}>
      <h2>Reports<HelpIcon module="core" page="reports" /></h2>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {exportError && <div className="mff-error" role="alert">{exportError}</div>}
      {loading && <div>Loading...</div>}

      {usersSummary && (
        <section style={{ marginTop: 16 }}>
          <h3>Users Summary</h3>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div>
              <h4>By Status</h4>
              {(() => {
                const max = Math.max(1, ...usersSummary.usersByStatus.map(r => Number(r.count)));
                return usersSummary.usersByStatus.map((r, idx) => (
                  <Bar key={idx} label={r.status || 'unknown'} value={Number(r.count)} max={max} />
                ));
              })()}
            </div>
            <div>
              <h4>By Role</h4>
              {(() => {
                const max = Math.max(1, ...usersSummary.usersByRole.map(r => Number(r.count)));
                return usersSummary.usersByRole.map((r, idx) => (
                  <Bar key={idx} label={r.role} value={Number(r.count)} max={max} />
                ));
              })()}
            </div>
          </div>
          <div style={{ marginTop: 8 }}>
            <button type="button" className="mff-btn" onClick={() => exportCsv('users')}>Export Users CSV</button>
          </div>
        </section>
      )}

      {filesSummary && (
        <section style={{ marginTop: 24 }}>
          <h3>Files Summary</h3>
          <div>
            <h4>By Type</h4>
            {(() => {
              const max = Math.max(1, ...filesSummary.filesByType.map(r => Number(r.count)));
              return filesSummary.filesByType.map((r, idx) => (
                <Bar key={idx} label={r.mimetype || 'unknown'} value={Number(r.count)} max={max} />
              ));
            })()}
          </div>
          <div style={{ marginTop: 8 }}>
            <button type="button" className="mff-btn" onClick={() => exportCsv('files')}>Export Files CSV</button>
          </div>
        </section>
      )}
    </div>
  );
}

export default ReportsPage;
