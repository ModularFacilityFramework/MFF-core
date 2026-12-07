// A help page that comes as html parts (from the facility wiki). The html is never put on the page as it is: it is read
// into a document that runs and loads nothing, and only the elements and attributes named here are built again as
// React elements. Links: "help:<module>/<page>#<anchor>", "wiki:<page title>#<anchor>", "#<anchor>", http(s), mailto.
import React from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import useSortedRows from '../tables/useSortedRows';
import SortHeader from '../tables/SortHeader';
import { useDocumentationPage, wikiPath } from './documentationPage';
import styles from './help.module.css';

const KEPT = new Set(['p', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption',
  'code', 'pre', 'kbd', 'samp', 'var', 'strong', 'em', 'b', 'i', 'u', 's', 'sub', 'sup', 'small', 'br', 'hr', 'blockquote',
  'div', 'span', 'figure', 'figcaption', 'abbr', 'cite', 'q', 'mark']);
// left out together with what is inside them
const DROPPED = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button',
  'select', 'option', 'textarea', 'link', 'meta', 'base', 'title', 'svg', 'math', 'template', 'noscript', 'audio', 'video', 'source', 'canvas']);
const VOID = new Set(['br', 'hr']);
const PICTURE = /^(data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$|\/(?![/\\]))/i;
const HELP = /^help:([a-z0-9][a-z0-9_-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)(?:#([a-z0-9-]+))?$/;
const WIKI = /^wiki:([^#]+)(?:#(.*))?$/;

const decoded = (text) => { try { return decodeURIComponent(text); } catch (_) { return text; } };

function link(element, children, ctx, key) {
  const href = String(element.getAttribute('href') || '').trim();
  const help = HELP.exec(href);
  const to = help ? { module: help[1], page: help[2].toLowerCase(), anchor: help[3] || '' }
    : href.startsWith('#') && ctx.here ? { ...ctx.here, anchor: href.slice(1) } : null;
  const button = (go) => <button key={key} type="button" className={styles.link} onClick={go}>{children}</button>;
  if (to) return ctx.go ? button(() => ctx.go(to)) : <React.Fragment key={key}>{children}</React.Fragment>;
  const wiki = WIKI.exec(href);
  if (wiki) {
    const title = decoded(wiki[1]);
    const anchor = decoded(wiki[2] || '');
    if (ctx.onWikiLink) return button(() => ctx.onWikiLink(title, anchor));
    if (ctx.reader) return <Link key={key} to={wikiPath(title, anchor)} className={styles.link}>{children}</Link>;
  } else if (/^(https?:\/\/|mailto:)/i.test(href)) {
    return <a key={key} href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
  }
  return <React.Fragment key={key}>{children}</React.Fragment>;
}

const span = (element, name) => {
  const n = parseInt(element.getAttribute(name), 10);
  return n > 1 && n <= 100 ? n : undefined;
};

const childrenOf = (node, ctx) => Array.from(node.childNodes).map((child, i) => draw(child, ctx, i));

function draw(node, ctx, key) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1) return null;
  const tag = node.localName;
  if (DROPPED.has(tag) || node.classList.contains('mw-editsection')) return null;
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) {
    // the page's own title is the h2 of the viewer: a heading of the page is the level below it
    const Tag = `h${Math.min(6, Math.max(3, Number(heading[1]) + 1))}`;
    return <Tag key={key}>{childrenOf(node, ctx)}</Tag>;
  }
  if (tag === 'img') {
    const src = String(node.getAttribute('src') || '');
    const alt = node.getAttribute('alt') || '';
    if (!PICTURE.test(src)) return alt || null;
    return <img key={key} src={src} alt={alt} width={span(node, 'width') || undefined} style={{ maxWidth: '100%', height: 'auto' }} />;
  }
  if (tag === 'a') return link(node, childrenOf(node, ctx), ctx, key);
  if (tag === 'table') return <HelpTable key={key} table={node} ctx={ctx} />;
  if (!KEPT.has(tag)) return <React.Fragment key={key}>{childrenOf(node, ctx)}</React.Fragment>;
  const Tag = tag;
  const props = { key };
  if (tag === 'td' || tag === 'th') Object.assign(props, { colSpan: span(node, 'colspan'), rowSpan: span(node, 'rowspan') });
  if (tag === 'ol') props.start = span(node, 'start');
  if (tag === 'abbr') props.title = node.getAttribute('title') || undefined;
  if (VOID.has(tag)) return <Tag {...props} />;
  // white space between the rows and cells of a table is not text React accepts there
  const inside = ['thead', 'tbody', 'tfoot', 'tr'].includes(tag)
    ? Array.from(node.children).map((child, i) => draw(child, ctx, i)) : childrenOf(node, ctx);
  return <Tag {...props}>{inside}</Tag>;
}

const DMY = /^(\d{2})\/(\d{2})\/(\d{4})(.*)$/;
// day month year text sorts by date
const sortValue = (text) => { const m = DMY.exec(text); return m ? `${m[3]}-${m[2]}-${m[1]}${m[4]}` : text; };

// A table with a row of headings sorts like every other table, and remembers it. One without, or with cells that span
// rows or columns (they cannot be put in another order), is drawn as it is written.
function HelpTable({ table, ctx }) {
  const rows = Array.from(table.rows);
  const cells = (row) => Array.from(row.cells);
  const head = rows.length > 1 && cells(rows[0]).length && cells(rows[0]).every((c) => c.localName === 'th') ? cells(rows[0]) : null;
  const plain = !head || rows.some((row) => cells(row).some((c) => span(c, 'colspan') || span(c, 'rowspan')));
  const columns = Object.fromEntries((plain ? [] : head).map((_, n) => [`c${n}`, (row) => sortValue((row.cells[n]?.textContent || '').trim())]));
  const number = Array.from(table.ownerDocument.getElementsByTagName('table')).indexOf(table);
  const here = ctx.here || {};
  const name = `core.help.table:${here.module}.${here.page}.${ctx.part}.${number}`.replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 110);
  const sorted = useSortedRows(plain ? [] : rows.slice(1), columns, { rememberAs: name });
  const caption = table.querySelector(':scope > caption');
  const cell = (c, i) => draw(c, ctx, i);
  return (
    <div className={styles.tableWrap}>
      <table>
        {caption && <caption>{childrenOf(caption, ctx)}</caption>}
        {!plain && (
          <thead><tr>{head.map((c, n) => <SortHeader key={n} table={sorted} column={`c${n}`} label={c.textContent.trim() || `column ${n + 1}`}>{childrenOf(c, ctx)}</SortHeader>)}</tr></thead>
        )}
        <tbody>
          {(plain ? rows : sorted.rows).map((row) => <tr key={rows.indexOf(row)}>{cells(row).map(cell)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

function Part({ html, ctx }) {
  const body = new DOMParser().parseFromString(String(html || ''), 'text/html').body;
  return childrenOf(body, ctx);
}

/**
 * parts: [{ anchor, level, html, staff }] as GET /user-help/<module>/page/<page> answers. here: { module, page };
 * go({ module, page, anchor }) follows a link to help; onWikiLink(title, anchor), when given, one to a wiki page.
 */
export default function HelpParts({ parts, here, go, onWikiLink }) {
  const inRouter = useInRouterContext();
  const documentation = useDocumentationPage();
  const ctx = { here, go, onWikiLink, reader: inRouter && documentation };
  const groups = [];   // neighbouring staff parts share one box
  (parts || []).forEach((part, i) => {
    const last = groups[groups.length - 1];
    if (last && last.staff === !!part.staff) last.items.push({ part, i });
    else groups.push({ staff: !!part.staff, items: [{ part, i }] });
  });
  return (
    <div className={styles.markdown}>
      {groups.map((group, g) => {
        const drawn = group.items.map(({ part, i }) => (
          <div key={`${here && here.page}-${i}`} data-anchor={part.anchor || undefined}>
            <Part html={part.html} ctx={{ ...ctx, part: i }} />
          </div>
        ));
        return group.staff ? (
          <aside key={g} className={styles.staff} aria-label="Staff only">
            <span className={styles.staffTag}>Staff only</span>
            {drawn}
          </aside>
        ) : <React.Fragment key={g}>{drawn}</React.Fragment>;
      })}
    </div>
  );
}
