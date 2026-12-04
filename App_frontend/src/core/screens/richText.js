// format "html": a program's rich text (Qt's own subset), rebuilt as React elements from a short list of harmless tags.
// Nothing of the program's markup reaches the page as it is: no attributes (but a cell's spans), no addresses, no
// scripts or styles; an unknown tag leaves its text.
import React from 'react';

const TAGS = new Set(['b', 'i', 'u', 's', 'em', 'strong', 'br', 'hr', 'p', 'div', 'span', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
  'sub', 'sup', 'code', 'pre', 'small', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tt', 'center']);
const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'head', 'title', 'meta', 'link', 'svg', 'math']);
const VOID = new Set(['br', 'hr']);

function toReact(node, key) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return null;
  const name = node.nodeName.toLowerCase();
  if (DROPPED.has(name)) return null;
  const children = VOID.has(name) ? undefined : Array.from(node.childNodes).map(toReact);
  if (!TAGS.has(name)) return <React.Fragment key={key}>{children}</React.Fragment>;
  const tag = name === 'tt' ? 'code' : (name === 'center' ? 'div' : name);
  const props = { key };
  if (tag === 'td' || tag === 'th') {
    const col = Number(node.getAttribute('colspan'));
    const row = Number(node.getAttribute('rowspan'));
    if (col > 1) props.colSpan = Math.min(col, 100);
    if (row > 1) props.rowSpan = Math.min(row, 100);
  }
  return React.createElement(tag, props, children && children.length ? children : undefined);
}

export function richText(html) {
  if (html === undefined || html === null || html === '') return null;
  // DOMParser builds an inert document: nothing in it runs or loads
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  return Array.from(doc.body.childNodes).map(toReact);
}

export default richText;
