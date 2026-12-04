// A QTreeWidget drawn from flat rows (a binding's "tree": {"key", "parent"}): who is under whom, in the order the
// rows are given, so sorting the rows sorts each branch. A row whose parent is not in the list is a root.
const text = (v) => (v === undefined || v === null ? null : String(v));

const links = (rows, { key = 'id', parent = 'parent_id' }) => {
  const keys = new Set(rows.map((r) => text(r && r[key])));
  const parentOf = (row) => {
    const up = text(row && row[parent]);
    return up !== null && up !== text(row[key]) && keys.has(up) ? up : null;
  };
  return { key, parentOf };
};

/** The rows that match, with every row above them. */
export function withAncestors(rows, spec, matches) {
  const { key, parentOf } = links(rows, spec);
  const byKey = new Map(rows.map((r) => [text(r[key]), r]));
  const keep = new Set();
  rows.filter(matches).forEach((row) => {
    for (let at = row; at && !keep.has(at); at = byKey.get(parentOf(at))) keep.add(at);
  });
  return rows.filter((r) => keep.has(r));
}

/** The keys above one row, nearest first. */
export function ancestorsOf(rows, spec, wanted) {
  const { key, parentOf } = links(rows, spec);
  const byKey = new Map(rows.map((r) => [text(r[key]), r]));
  const out = [];
  let at = byKey.get(text(wanted));
  while (at) {
    const up = parentOf(at);
    if (up === null || out.includes(up)) break;
    out.push(up);
    at = byKey.get(up);
  }
  return out;
}

/** The rows to draw: [{ row, key, depth, children, open }]. `isOpen(key)` says whether a branch is shown. */
export function visibleTree(rows, spec, isOpen) {
  const { key, parentOf } = links(rows, spec);
  const under = new Map();
  rows.forEach((row) => {
    const up = parentOf(row);
    if (!under.has(up)) under.set(up, []);
    under.get(up).push(row);
  });
  const out = [];
  const done = new Set();
  const walk = (up, depth) => (under.get(up) || []).forEach((row) => {
    if (done.has(row)) return;
    done.add(row);
    const own = text(row[key]);
    const children = (under.get(own) || []).length > 0;
    const open = children && isOpen(own);
    out.push({ row, key: own, depth, children, open });
    if (open) walk(own, depth + 1);
  });
  walk(null, 0);
  return out;
}
