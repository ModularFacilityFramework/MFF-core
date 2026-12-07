// coreApi.ui.HelpMarkdown: text as the help viewer draws it, for a preview while an article is written. Staff blocks
// are shown marked; other comments are left out, as the server leaves them out. A link to a help page opens the panel,
// or goes to `onLink(module, page, anchor)` when the caller reads help itself; `module` and `page` say whose text this
// is, so that a "#section" link inside it can be followed.
import React from 'react';
import Markdown from './Markdown';
import { openHelp } from './helpStore';

const OTHER_COMMENTS = /<!--(?!\s*\/?\s*staff\s*-->)[\s\S]*?(?:-->|$)/g;
export default function HelpMarkdown({ text, module = 'preview', page = 'preview', onLink }) {
  const follow = onLink || openHelp;
  return <Markdown text={String(text || '').replace(OTHER_COMMENTS, '')} here={{ module, page }} go={(to) => follow(to.module, to.page, to.anchor || '')} />;
}
