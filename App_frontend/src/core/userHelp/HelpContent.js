// coreApi.ui.HelpContent: the text of a help page as GET /user-help/<module>/page/<page> answers it (Markdown, or html
// parts from the wiki), drawn as the help viewer draws it. The title is the caller's to show.
//   data: { markdown } or { parts }; a caller may build parts itself for a wiki page that is not MFF help.
//   onLink(module, page, anchor)  follows a link to a help page (default: it opens the help panel)
//   onWikiLink(title, anchor)     follows a link to a wiki page (default: the Help & documentation page)
import React from 'react';
import Markdown from './Markdown';
import HelpParts from './HelpHtml';
import { openHelp } from './helpStore';

export default function HelpContent({ module, page, data, onLink, onWikiLink }) {
  if (!data) return null;
  const follow = onLink || openHelp;
  const here = { module, page };
  const go = (to) => follow(to.module, to.page, to.anchor || '');
  return Array.isArray(data.parts)
    ? <HelpParts parts={data.parts} here={here} go={go} onWikiLink={onWikiLink} />
    : <Markdown text={data.markdown} here={here} go={go} />;
}
