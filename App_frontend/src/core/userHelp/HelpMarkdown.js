// coreApi.ui.HelpMarkdown: text as the help viewer draws it, for a preview while an article is written. Staff blocks
// are shown marked; other comments are left out, as the server leaves them out; a link to a help page opens the panel.
import React from 'react';
import Markdown from './Markdown';
import { openHelp } from './helpStore';

const OTHER_COMMENTS = /<!--(?!\s*\/?\s*staff\s*-->)[\s\S]*?(?:-->|$)/g;
const here = { module: 'preview', page: 'preview' };

export default function HelpMarkdown({ text }) {
  return <Markdown text={String(text || '').replace(OTHER_COMMENTS, '')} here={here} go={(to) => openHelp(to.module, to.page, to.anchor)} />;
}
