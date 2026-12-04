// The Markdown help pages may use (docs/help/README.md), drawn as React elements - never as HTML, so nothing written
// in a page can run: headings with {#anchors}, paragraphs, lists, bold, italic, code, tables, links, and the two
// staff comments the server leaves in for staff.
import React from 'react';
import useSortedRows from '../tables/useSortedRows';
import SortHeader from '../tables/SortHeader';
import styles from './help.module.css';

const STAFF_OPEN = '<!-- staff -->';
const STAFF_CLOSE = '<!-- /staff -->';
const HELP_LINK = /^([a-z0-9][a-z0-9_-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*?)(?:\.md)?(?:#([a-z0-9-]+))?$/;

/** What a link points at: { help: { module, page, anchor } } | { url } | null (shown as plain text). */
export function linkTarget(href, here) {
  const to = String(href || '').trim();
  if (/^https?:\/\//i.test(to)) return { url: to };
  if (to.startsWith('#')) return here ? { help: { ...here, anchor: to.slice(1) } } : null;
  const m = HELP_LINK.exec(to);
  return m ? { help: { module: m[1], page: m[2].toLowerCase(), anchor: m[3] || '' } } : null;
}

const INLINE = /\\([\\`*_[\]()#|<>!.+-])|(`+)([^`]|[^`][\s\S]*?[^`])\2(?!`)|\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\s*\)|\*\*(?=\S)([\s\S]*?\S)\*\*|(?<![A-Za-z0-9_])__(?=\S)([\s\S]*?\S)__(?![A-Za-z0-9_])|\*(?=[^\s*])([\s\S]*?[^\s*])\*|(?<![A-Za-z0-9_])_(?=[^\s_])([\s\S]*?[^\s_])_(?![A-Za-z0-9_])/;

function inline(text, ctx) {
  const out = [];
  let rest = text;
  let key = 0;
  while (rest) {
    const m = INLINE.exec(rest);
    if (!m) { out.push(rest); break; }
    if (m.index) out.push(rest.slice(0, m.index));
    const [all, escaped, , code, label, href, strong1, strong2, em1, em2] = m;
    key += 1;
    if (escaped !== undefined) out.push(escaped);
    else if (code !== undefined) out.push(<code key={key}>{code}</code>);
    else if (href !== undefined) {
      const target = linkTarget(href, ctx.here);
      const inner = inline(label, ctx);
      if (target && target.url) out.push(<a key={key} href={target.url} target="_blank" rel="noopener noreferrer">{inner}</a>);
      else if (target) out.push(<button key={key} type="button" className={styles.link} onClick={() => ctx.go(target.help)}>{inner}</button>);
      else out.push(<React.Fragment key={key}>{inner}</React.Fragment>);
    } else if (strong1 !== undefined || strong2 !== undefined) out.push(<strong key={key}>{inline(strong1 ?? strong2, ctx)}</strong>);
    else out.push(<em key={key}>{inline(em1 ?? em2, ctx)}</em>);
    rest = rest.slice(m.index + all.length);
  }
  return out;
}

const HEADING = /^(#{1,6})\s+(.*?)(?:\s*\{#([a-z0-9-]+)\})?\s*#*\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') && TABLE_SEP.test(lines[i + 1]);
const startsBlock = (lines, i) => HEADING.test(lines[i]) || ITEM.test(lines[i]) || FENCE.test(lines[i]) || RULE.test(lines[i])
  || lines[i].trim() === STAFF_OPEN || lines[i].trim() === STAFF_CLOSE || isTableStart(lines, i);
const cells = (line) => line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const indentOf = (line) => line.length - line.trimStart().length;

// The list that starts at lines[i]. [{ ordered, start, items: [{ text, children: [list] }] }, next line]
function list(lines, i) {
  const first = ITEM.exec(lines[i]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const found = { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] };
  let at = i;
  while (at < lines.length) {
    const line = lines[at];
    if (!line.trim()) {
      let next = at + 1;
      while (next < lines.length && !lines[next].trim()) next += 1;
      const goesOn = next < lines.length && (indentOf(lines[next]) > base
        || (ITEM.test(lines[next]) && indentOf(lines[next]) === base && /\d/.test(ITEM.exec(lines[next])[2]) === ordered));
      if (!goesOn) break;
      at = next;
      continue;
    }
    const m = ITEM.exec(line);
    if (m && m[1].length <= base + 1) {
      if (m[1].length < base || /\d/.test(m[2]) !== ordered) break;
      found.items.push({ text: m[3], children: [] });
      at += 1;
    } else if (m) {
      const [child, next] = list(lines, at);
      found.items[found.items.length - 1].children.push(child);
      at = next;
    } else if (indentOf(line) > base || !startsBlock(lines, at)) {
      const item = found.items[found.items.length - 1];
      item.text += ` ${line.trim()}`;
      at += 1;
    } else break;
  }
  return [found, at];
}

/** The page as a list of blocks. */
export function parseBlocks(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const root = [];
  let out = root;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (line.trim() === STAFF_OPEN) {
      const staff = { type: 'staff', blocks: [] };
      root.push(staff);
      out = staff.blocks;
      i += 1;
    } else if (line.trim() === STAFF_CLOSE) {
      out = root;
      i += 1;
    } else if (FENCE.test(line)) {
      const mark = FENCE.exec(line)[1];
      const code = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(mark)) { code.push(lines[i]); i += 1; }
      i += 1;
      out.push({ type: 'code', text: code.join('\n') });
    } else if (HEADING.test(line)) {
      const [, hashes, text, anchor] = HEADING.exec(line);
      out.push({ type: 'heading', level: hashes.length, text, anchor: anchor || '' });
      i += 1;
    } else if (RULE.test(line)) {
      out.push({ type: 'rule' });
      i += 1;
    } else if (isTableStart(lines, i)) {
      const table = { type: 'table', head: cells(line), rows: [] };
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { table.rows.push(cells(lines[i])); i += 1; }
      out.push(table);
    } else if (ITEM.test(line)) {
      const [found, next] = list(lines, i);
      out.push(found);
      i = next;
    } else {
      const text = [line.trim()];
      i += 1;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) { text.push(lines[i].trim()); i += 1; }
      out.push({ type: 'paragraph', text: text.join(' ') });
    }
  }
  return root;
}

function List({ block, ctx }) {
  const Tag = block.ordered ? 'ol' : 'ul';
  return (
    <Tag start={block.ordered && block.start !== 1 ? block.start : undefined}>
      {block.items.map((item, i) => (
        <li key={i}>
          {inline(item.text, ctx)}
          {item.children.map((child, c) => <List key={c} block={child} ctx={ctx} />)}
        </li>
      ))}
    </Tag>
  );
}

const DMY = /^(\d{2})\/(\d{2})\/(\d{4})(.*)$/;
// day month year text sorts by date
const sortValue = (text) => { const m = DMY.exec(text || ''); return m ? `${m[3]}-${m[2]}-${m[1]}${m[4]}` : text || ''; };

// A table of a help page sorts like every other table, and remembers it.
function Table({ block, ctx, name }) {
  const columns = Object.fromEntries(block.head.map((_, n) => [`c${n}`, (row) => sortValue(row[n])]));
  const here = ctx.here || {};
  const table = useSortedRows(block.rows, columns, { rememberAs: `core.help.table:${here.module}.${here.page}.${name}`.slice(0, 110) });
  return (
    <div className={styles.tableWrap}>
      <table>
        <thead><tr>{block.head.map((c, n) => <SortHeader key={n} table={table} column={`c${n}`} label={c || `column ${n + 1}`}>{inline(c, ctx)}</SortHeader>)}</tr></thead>
        <tbody>{table.rows.map((row, r) => <tr key={r}>{block.head.map((_, n) => <td key={n}>{inline(row[n] || '', ctx)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Blocks({ blocks, ctx }) {
  return blocks.map((block, i) => {
    if (block.type === 'heading') {
      // the page's own title is the h2 of the viewer: "##" in a page is the level below it
      const Tag = `h${Math.min(6, Math.max(3, block.level + 1))}`;
      return <Tag key={i} data-anchor={block.anchor || undefined}>{inline(block.text, ctx)}</Tag>;
    }
    if (block.type === 'paragraph') return <p key={i}>{inline(block.text, ctx)}</p>;
    if (block.type === 'code') return <pre key={i}><code>{block.text}</code></pre>;
    if (block.type === 'rule') return <hr key={i} />;
    if (block.type === 'list') return <List key={i} block={block} ctx={ctx} />;
    if (block.type === 'table') return <Table key={`${i}-${ctx.here && ctx.here.page}`} block={block} ctx={ctx} name={i} />;
    return block.blocks.length ? (
      <aside key={i} className={styles.staff} aria-label="Staff only">
        <span className={styles.staffTag}>Staff only</span>
        <Blocks blocks={block.blocks} ctx={ctx} />
      </aside>
    ) : null;
  });
}

/** here: { module, page } of this text; go({ module, page, anchor }) follows a link to another help page. */
export default function Markdown({ text, here, go }) {
  return <div className={styles.markdown}><Blocks blocks={parseBlocks(text)} ctx={{ here, go }} /></div>;
}
