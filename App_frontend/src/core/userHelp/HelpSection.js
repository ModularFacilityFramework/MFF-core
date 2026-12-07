// What a "?" opens: its own section of the help and nothing around it (a "?" with no section: its page).
import React from 'react';
import { useHelpFeedback, useHelpPage, useModuleHelp } from './helpStore';
import HelpFeedback from './HelpFeedback';
import Markdown from './Markdown';
import styles from './help.module.css';

const HEADING = /^(#{1,6})\s+(.*?)(?:\s*\{#([a-z0-9-]+)\})?\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;
const STAFF_OPEN = '<!-- staff -->';
const STAFF_CLOSE = '<!-- /staff -->';

/** The part of a page under the heading {#anchor}, up to the next heading as high as it; null when there is none. */
export function sectionOf(markdown, anchor) {
  const out = [];
  let level = 0;
  let fenced = false;
  let staff = false;
  let open = false;     // a staff block is open in what was taken
  for (const line of String(markdown || '').split('\n')) {
    const mark = line.trim();
    if (!fenced && mark === STAFF_OPEN) staff = true;
    if (!fenced && mark === STAFF_CLOSE) staff = false;
    const heading = !fenced && HEADING.exec(line);
    if (FENCE.test(line)) fenced = !fenced;
    if (heading && level && heading[1].length <= level) break;
    if (heading && !level && anchor && heading[3] === anchor) {
      level = heading[1].length;
      if (staff) { out.push(STAFF_OPEN); open = true; }
    }
    if (!level) continue;
    out.push(line);
    if (mark === STAFF_OPEN) open = true;
    if (mark === STAFF_CLOSE) open = false;
  }
  if (!level) return null;
  if (open) out.push(STAFF_CLOSE);
  return out.join('\n');
}

export default function HelpSection({ module, page, anchor, go }) {
  const { data, loading } = useModuleHelp(module);
  const { data: shown, loading: pageLoading } = useHelpPage(data ? module : null, page);
  const feedback = useHelpFeedback();

  if (loading) return <div className={styles.note} role="status">Loading help...</div>;
  if (!data) return <div className={styles.note}>There is no help here for you yet.</div>;
  if (!shown || shown.page !== page || shown.module !== module) {
    return <div className={styles.note} role="status">{pageLoading ? 'Loading...' : 'This page could not be loaded just now.'}</div>;
  }
  const section = sectionOf(shown.markdown, anchor);
  return (
    <article className={`${styles.page} ${styles.sectionPage}`} data-testid="help-section">
      <h2>{shown.title}</h2>
      <p className={styles.meta}>
        {shown.updated ? `Updated ${shown.updated}` : ''}
        {shown.staff ? <span className={styles.staffTag}>Staff only</span> : null}
      </p>
      <Markdown text={section === null ? shown.markdown : section} here={{ module, page }} go={go} />
      {feedback && <HelpFeedback key={`${module}/${page}`} module={module} page={page} />}
    </article>
  );
}
