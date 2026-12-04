// The expression language of generated screens (grammar 1; nucleo owns the grammar and the shared test cases).
// No JavaScript and no eval: a small parser and an evaluator over a scope, written for this one language.
//
//   expr   := or
//   or     := and ("or" and)*
//   and    := not ("and" not)*
//   not    := "not" not | cmp
//   cmp    := atom (("=="|"!="|"<"|">"|"<="|">=") atom | "in" list)?
//   atom   := "$"name ("." name)* | path | number | string | true | false | null | "(" expr ")" | func
//   path   := ("reads"|"state"|"lease"|"vars"|"program") ("." name | "[" number "]")*
//   func   := ("isEmpty"|"count"|"len"|"first"|"last") "(" expr ("," expr)* ")"
//   list   := "[" (expr ("," expr)*)? "]"
//
// A path that does not resolve is undefined: false as a condition, empty on a page, and equal to null.

const ROOTS = ['reads', 'state', 'lease', 'vars', 'program'];
const FUNCS = ['isEmpty', 'count', 'len', 'first', 'last'];

export class ExpressionError extends Error {}

function tokenize(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i += 1; continue; }
    const two = text.slice(i, i + 2);
    if (['==', '!=', '<=', '>='].includes(two)) { tokens.push({ t: 'op', v: two }); i += 2; continue; }
    if (['<', '>', '(', ')', '[', ']', ',', '.'].includes(c)) { tokens.push({ t: 'op', v: c }); i += 1; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let out = '';
      while (j < text.length && text[j] !== c) {
        if (text[j] === '\\' && j + 1 < text.length) { out += text[j + 1]; j += 2; } else { out += text[j]; j += 1; }
      }
      if (j >= text.length) throw new ExpressionError('A string is not closed');
      tokens.push({ t: 'str', v: out });
      i = j + 1;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(text[i + 1] || ''))) {
      const m = /^-?[0-9]+(\.[0-9]+)?/.exec(text.slice(i));
      tokens.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '$') {
      const m = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
      if (!m) throw new ExpressionError('"$" must be followed by a name');
      tokens.push({ t: 'var', v: m[0].slice(1) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
      tokens.push({ t: 'word', v: m[0] });
      i += m[0].length;
      continue;
    }
    throw new ExpressionError(`Unexpected "${c}"`);
  }
  return tokens;
}

function parse(text) {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
  const isWord = (v) => peek() && peek().t === 'word' && peek().v === v;
  const take = () => tokens[pos++];
  const expectOp = (v) => { if (!isOp(v)) throw new ExpressionError(`Expected "${v}"`); take(); };

  function memberChain(base) {
    // .name and [n] after a variable or a path root
    const steps = [];
    for (;;) {
      if (isOp('.') && tokens[pos + 1] && tokens[pos + 1].t === 'word') { take(); steps.push(take().v); } else if (isOp('[') && tokens[pos + 1] && tokens[pos + 1].t === 'num') {
        take(); const n = take().v; expectOp(']'); steps.push(n);
      } else break;
    }
    return { ...base, steps };
  }

  function atom() {
    const tok = peek();
    if (!tok) throw new ExpressionError('The expression ends too soon');
    if (tok.t === 'num' || tok.t === 'str') { take(); return { k: 'lit', v: tok.v }; }
    if (tok.t === 'var') { take(); return memberChain({ k: 'var', name: tok.v }); }
    if (isOp('(')) { take(); const e = or(); expectOp(')'); return e; }
    if (tok.t === 'word') {
      if (tok.v === 'true') { take(); return { k: 'lit', v: true }; }
      if (tok.v === 'false') { take(); return { k: 'lit', v: false }; }
      if (tok.v === 'null') { take(); return { k: 'lit', v: null }; }
      if (FUNCS.includes(tok.v) && tokens[pos + 1] && tokens[pos + 1].v === '(') {
        take(); take();
        const args = [];
        if (!isOp(')')) { args.push(or()); while (isOp(',')) { take(); args.push(or()); } }
        expectOp(')');
        return { k: 'fn', name: tok.v, args };
      }
      if (ROOTS.includes(tok.v)) { take(); return memberChain({ k: 'path', root: tok.v }); }
    }
    throw new ExpressionError(`Unexpected "${tok.v}"`);
  }
  function list() {
    expectOp('[');
    const items = [];
    if (!isOp(']')) { items.push(or()); while (isOp(',')) { take(); items.push(or()); } }
    expectOp(']');
    return { k: 'list', items };
  }
  function cmp() {
    const left = atom();
    const tok = peek();
    if (tok && tok.t === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(tok.v)) { take(); return { k: 'cmp', op: tok.v, a: left, b: atom() }; }
    if (isWord('in')) { take(); return { k: 'in', a: left, list: list() }; }
    return left;
  }
  function not() { if (isWord('not')) { take(); return { k: 'not', a: not() }; } return cmp(); }
  function and() { let left = not(); while (isWord('and')) { take(); left = { k: 'and', a: left, b: not() }; } return left; }
  function or() { let left = and(); while (isWord('or')) { take(); left = { k: 'or', a: left, b: and() }; } return left; }

  const tree = or();
  if (pos < tokens.length) throw new ExpressionError(`Unexpected "${peek().v}"`);
  return tree;
}

const cache = new Map();
export function parseExpression(text) {
  if (!cache.has(text)) cache.set(text, parse(text));
  return cache.get(text);
}

const nullish = (v) => v === undefined || v === null;
const same = (a, b) => (nullish(a) && nullish(b)) || a === b || (typeof a !== 'object' && typeof b !== 'object' && !nullish(a) && !nullish(b) && String(a) === String(b));
const truthy = (v) => !(nullish(v) || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length === 0));

function walk(value, steps) {
  let cur = value;
  for (const s of steps) {
    if (nullish(cur) || typeof cur !== 'object') return undefined;
    // own properties only: a binding must never reach __proto__ or constructor
    if (!Object.prototype.hasOwnProperty.call(cur, s)) return undefined;
    cur = cur[s];
  }
  return cur;
}

// scope: { vars, reads, state, lease, it, names } - names are the repeat variables ($level) and the widgets' values by objectName
function resolveVar(node, scope) {
  const { name, steps } = node;
  if (name === 'it') return walk(scope.it, steps);
  const names = scope.names || {};
  if (Object.prototype.hasOwnProperty.call(names, name)) return walk(names[name], steps);
  const vars = scope.vars || {};
  if (Object.prototype.hasOwnProperty.call(vars, name)) return walk(vars[name], steps);
  const widgets = scope.widgets || {};
  if (Object.prototype.hasOwnProperty.call(widgets, name)) return walk(widgets[name], steps);
  return undefined;
}

function fieldOf(item, key) { return item !== null && typeof item === 'object' ? item[key] : undefined; }

function callFn(name, args) {
  const [a, b, c] = args;
  switch (name) {
    case 'isEmpty': return nullish(a) || a === '' || (Array.isArray(a) && a.length === 0) || (typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length === 0);
    case 'count':
    case 'len': return Array.isArray(a) ? a.length : (typeof a === 'string' ? a.length : (a && typeof a === 'object' ? Object.keys(a).length : 0));
    case 'first':
    case 'last': {
      // first(list) is the first item; first(value, list, "key") is true when value is the list's first item by that key
      if (args.length === 1) return Array.isArray(a) && a.length ? (name === 'first' ? a[0] : a[a.length - 1]) : undefined;
      if (!Array.isArray(b) || !b.length) return false;
      const edge = name === 'first' ? b[0] : b[b.length - 1];
      return same(c ? fieldOf(edge, c) : edge, a);
    }
    default: return undefined;
  }
}

function run(node, scope) {
  switch (node.k) {
    case 'lit': return node.v;
    case 'var': return resolveVar(node, scope);
    case 'path': return walk(scope[node.root], node.steps);
    case 'list': return node.items.map((n) => run(n, scope));
    case 'fn': return callFn(node.name, node.args.map((n) => run(n, scope)));
    case 'not': return !truthy(run(node.a, scope));
    case 'and': return truthy(run(node.a, scope)) && truthy(run(node.b, scope));
    case 'or': return truthy(run(node.a, scope)) || truthy(run(node.b, scope));
    case 'in': { const v = run(node.a, scope); return run(node.list, scope).some((x) => same(x, v)); }
    case 'cmp': {
      const a = run(node.a, scope);
      const b = run(node.b, scope);
      if (node.op === '==') return same(a, b);
      if (node.op === '!=') return !same(a, b);
      if (nullish(a) || nullish(b)) return false;
      const na = typeof a === 'number' && typeof b === 'number';
      const x = na ? a : String(a);
      const y = na ? b : String(b);
      if (node.op === '<') return x < y;
      if (node.op === '>') return x > y;
      if (node.op === '<=') return x <= y;
      return x >= y;
    }
    default: return undefined;
  }
}

/** The value of an expression. A text that does not parse gives undefined (the build check refuses those). */
export function evalExpr(text, scope) {
  if (typeof text !== 'string') return text;
  let tree;
  try { tree = parseExpression(text); } catch (_) { return undefined; }
  return run(tree, scope || {});
}

/** An expression used as a condition (enabled, visible, checked, when, where). A missing condition is true. */
export function evalCondition(text, scope, whenMissing = true) {
  if (text === undefined || text === null) return whenMissing;
  if (typeof text === 'boolean') return text;
  return truthy(evalExpr(text, scope));
}

// "program" only with a dot, so that a text beginning with the word stays a text
const LOOKS_LIKE_EXPRESSION = /^\s*(\$[A-Za-z_]|(reads|state|lease|vars)\b|program\.[A-Za-z_])/;

/**
 * A value in a binding: an argument, a prop, a "shows". A string that starts with $ or with reads/state/lease/vars is
 * an expression; a string with ${...} builds text; any other string, number, boolean or null is itself; objects and
 * lists are evaluated member by member.
 */
export function evalValue(value, scope) {
  if (typeof value === 'string') {
    if (value.includes('${')) return interpolate(value, scope);
    if (LOOKS_LIKE_EXPRESSION.test(value)) return evalExpr(value, scope);
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => evalValue(v, scope));
  if (value !== null && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach((k) => { out[k] = evalValue(value[k], scope); });
    return out;
  }
  return value;
}

/** "P${$plate}" -> text. A part that does not resolve is empty. */
export function interpolate(text, scope, show = String) {
  return String(text).replace(/\$\{([^}]*)\}/g, (_, inner) => {
    const v = evalExpr(inner, scope);
    return nullish(v) ? '' : show(v);
  });
}

/** Does this text parse? For the tests and for a dev warning. */
export function checkExpression(text) {
  try { parseExpression(text); return null; } catch (err) { return err.message; }
}

export { truthy };
