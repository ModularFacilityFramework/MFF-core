// Under every help page, when the module `help` takes feedback: "Was this useful?" and "Report a problem". What is
// being typed is kept (per user, per page) until it is sent or cancelled.
import React, { useState } from 'react';
import api from '../api/client';
import { usePageState } from '../hooks/usePageState';
import styles from './help.module.css';

const isDraft = (v) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.text === 'string';
const EMPTY = { open: false, text: '' };

export default function HelpFeedback({ module, page }) {
  const [draft, setDraft] = usePageState(`core.help.problem:${module}.${page}`.slice(0, 110), EMPTY, isDraft);
  const [state, setState] = useState({ busy: false, thanks: '', error: '' });

  const send = (message, thanks) => {
    setState({ busy: true, thanks: '', error: '' });
    return api.post(`/user-help/${encodeURIComponent(module)}/page/${encodeURIComponent(page)}/feedback`, message)
      .then(() => {
        if (message.problem) setDraft(EMPTY);
        setState({ busy: false, thanks, error: '' });
      })
      .catch((err) => setState({ busy: false, thanks: '', error: (err.response && err.response.data && err.response.data.error) || 'It could not be sent just now.' }));
  };

  return (
    <div className={styles.feedback}>
      <div className={styles.feedbackRow}>
        <span>Was this useful?</span>
        <button type="button" disabled={state.busy} onClick={() => send({ useful: true }, 'Thank you.')}>Yes</button>
        <button type="button" disabled={state.busy} onClick={() => send({ useful: false }, 'Thank you.')}>No</button>
        <button type="button" className={styles.link} aria-expanded={draft.open} onClick={() => setDraft({ ...draft, open: !draft.open })}>Report a problem</button>
        {state.thanks && <span role="status">{state.thanks}</span>}
      </div>
      {draft.open && (
        <form onSubmit={(e) => { e.preventDefault(); if (draft.text.trim()) send({ problem: draft.text.trim() }, 'Sent. Thank you.'); }}>
          <textarea className={styles.search} rows={3} maxLength={2000} value={draft.text} aria-label="What is wrong or missing"
            placeholder="What is wrong or missing?" onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          <div className={styles.feedbackRow}>
            <button type="submit" disabled={state.busy || !draft.text.trim()}>Send</button>
            <button type="button" onClick={() => setDraft(EMPTY)}>Cancel</button>
          </div>
        </form>
      )}
      {state.error && <div role="alert" className={styles.feedbackError}>{state.error}</div>}
    </div>
  );
}
