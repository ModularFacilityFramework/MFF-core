// One module's help: contents on the left, the page on the right, a search box over the contents. `compact` is the
// side panel: the contents fold away above the page. The caller keeps `view` ({ module, page, anchor, at }).
import React, { useEffect, useRef } from 'react';
import { usePageState } from '../hooks/usePageState';
import { useHelpFeedback, useHelpPage, useHelpSearch, useModuleHelp, useModuleLabel } from './helpStore';
import HelpFeedback from './HelpFeedback';
import HelpContent from './HelpContent';
import styles from './help.module.css';

/** The page to show: the one asked for, else the first of `fallbacks` that exists, else the first page. */
export function pickPage(pages, asked, fallbacks = []) {
  const names = (pages || []).map((p) => p.page);
  return [asked, ...fallbacks, 'overview'].map((p) => String(p || '').toLowerCase()).find((p) => names.includes(p)) || names[0] || '';
}

export default function HelpViewer({ home, view, onView, fallbacks, compact, fill }) {
  const moduleId = (view && view.module) || home;
  const labelOf = useModuleLabel();
  const { data, loading } = useModuleHelp(moduleId);
  const pages = data ? data.pages : [];
  const page = pickPage(pages, view && view.page, moduleId === home ? fallbacks : []);
  const { data: shown, loading: pageLoading } = useHelpPage(data ? moduleId : null, page);
  const [query, setQuery] = usePageState(`core.help.search:${moduleId}`, '', (v) => typeof v === 'string');
  const [contentsOpen, setContentsOpen] = usePageState('core.help.panelContents', false, (v) => typeof v === 'boolean');
  const { results, loading: searching } = useHelpSearch(data ? moduleId : null, query);
  const feedback = useHelpFeedback();
  const body = useRef(null);
  const anchor = (view && view.anchor) || '';
  const at = view && view.at;

  const go = (next) => {
    onView({ module: next.module, page: next.page, anchor: next.anchor || '', at: Date.now() });
    if (compact) setContentsOpen(false);
  };

  // to the section asked for, or the top of a newly opened page
  const ready = !!(shown && shown.page === page && shown.module === moduleId);
  useEffect(() => {
    const box = body.current;
    if (!box || !ready) return;
    const heading = anchor && box.querySelector(`[data-anchor="${anchor.replace(/[^a-z0-9-]/g, '')}"]`);
    box.scrollTop = heading ? box.scrollTop + heading.getBoundingClientRect().top - box.getBoundingClientRect().top - 4 : 0;
  }, [ready, moduleId, page, anchor, at]);

  if (loading) return <div className={styles.note} role="status">Loading help...</div>;

  const current = pages.find((p) => p.page === page);
  const searchBox = (
    <input type="search" className={styles.search} value={query} onChange={(e) => setQuery(e.target.value)}
      placeholder="Search the help" aria-label={`Search the help of ${labelOf(moduleId)}`} />
  );
  const found = query.trim() ? (
    <ul className={styles.results} aria-label="Search results">
      {results.map((r, i) => (
        <li key={i}>
          <button type="button" className={styles.result} onClick={() => go({ module: moduleId, page: r.page, anchor: r.anchor })}>
            <strong>{r.heading && r.heading !== r.title ? `${r.title} › ${r.heading}` : r.title}</strong>
            <span>{r.snippet}</span>
          </button>
        </li>
      ))}
      {!results.length && <li className={styles.note}>{searching ? 'Searching...' : 'Nothing found.'}</li>}
    </ul>
  ) : null;
  const contents = (
    <ul className={styles.contents}>
      {pages.map((p) => (
        <li key={p.page}>
          <button type="button" className={`${styles.entry} ${p.page === page ? styles.entryOn : ''}`} aria-current={p.page === page ? 'page' : undefined}
            onClick={() => go({ module: moduleId, page: p.page })}>
            {p.title}{p.staff ? <span className={styles.staffTag}>Staff</span> : null}
          </button>
          {p.page === page && p.anchors.length > 0 && (
            <ul>
              {p.anchors.map((a) => (
                <li key={a.id}>
                  <button type="button" className={`${styles.entry} ${styles.sub}`} onClick={() => go({ module: moduleId, page: p.page, anchor: a.id })}>{a.title}</button>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <div className={`${styles.viewer} ${compact ? styles.compact : ''} ${fill ? styles.fill : ''}`} data-testid="help-viewer">
      {data && (
        <nav className={styles.side} aria-label="Help contents">
          {moduleId !== home && home && (
            <button type="button" className={styles.link} onClick={() => go({ module: home, page: '' })}>← {labelOf(home)} help</button>
          )}
          {searchBox}
          {compact && (
            <button type="button" className={styles.toggle} aria-expanded={contentsOpen} onClick={() => setContentsOpen(!contentsOpen)}>
              {contentsOpen ? '▾' : '▸'} Contents
            </button>
          )}
          {found || (!compact || contentsOpen ? contents : null)}
        </nav>
      )}
      <article className={styles.page} ref={body} tabIndex={-1}>
        {!data && (
          <>
            <p className={styles.note}>There is no help here for you yet.</p>
            {moduleId !== home && home && <button type="button" className={styles.link} onClick={() => go({ module: home, page: '' })}>← {labelOf(home)} help</button>}
          </>
        )}
        {data && ready && (
          <>
            <h2>{shown.title}</h2>
            <p className={styles.meta}>
              {labelOf(moduleId)}{shown.updated ? ` · updated ${shown.updated}` : ''}
              {shown.staff ? <span className={styles.staffTag}>Staff only</span> : null}
            </p>
            <HelpContent module={moduleId} page={page} data={shown} onLink={(m, p, a) => go({ module: m, page: p, anchor: a })} />
            {feedback && <HelpFeedback key={`${moduleId}/${page}`} module={moduleId} page={page} />}
          </>
        )}
        {data && !ready && (
          <p className={styles.note} role="status">{pageLoading ? 'Loading...' : current ? 'This page could not be loaded just now.' : 'There is no page here.'}</p>
        )}
      </article>
    </div>
  );
}
