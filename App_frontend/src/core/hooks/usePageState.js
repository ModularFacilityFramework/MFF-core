// usePageState(key, defaultValue, options?) -> [value, setValue, reset]
// A drop-in for useState whose value is remembered per user (see ../pageState.js): it is still there when the user
// leaves the page and comes back, reloads the browser, logs out and in, or opens another browser.
//
//   const [tab, setTab] = usePageState('finance.invoices.tab', 'open', { validate: ['open', 'paid', 'all'] });
//   const [year, setYear] = usePageState('finance.invoices.year', thisYear, { validate: (y) => years.includes(y) });
//   const [draft, setDraft, clearDraft] = usePageState('finance.invoice.draft', EMPTY_FORM);   // clearDraft() after saving
//
// key: 'moduleId.page.what' (core's own: 'core.<page>.<what>'), characters A-Za-z0-9 _ . : -, at most 120. Use
//   a suffix like ':42' for state that belongs to one item ('finance.grant.draft:42').
// defaultValue: any JSON value, used when nothing is saved or the saved value is not valid any more.
// options: { validate } - or pass the validate function / array directly as the third argument.
// options.validate: function (saved) => boolean, or an array of allowed values. A saved value that fails it is
//   ignored silently (the default is used; nothing is deleted until the user picks something else): a deleted
//   item, a hidden year, a removed tab.
// setValue(next | prev => next): updates the screen at once and saves in the background. reset(): back to the
//   default and forget the saved value.
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { getPageState, setPageState, resetPageState, subscribePageState } from '../pageState';

function isValid(saved, validate) {
  if (!validate) return true;
  try { return Array.isArray(validate) ? validate.includes(saved) : !!validate(saved); } catch (_) { return false; }
}

export function usePageState(key, defaultValue, options) {
  // the third argument is { validate }, or the validate function / array of allowed values itself
  const validateRef = useRef(null);
  validateRef.current = Array.isArray(options) || typeof options === 'function' ? options : (options && options.validate);
  // keep one stable default object while its content is unchanged (callers often pass an inline literal)
  const defRef = useRef(defaultValue);
  if (JSON.stringify(defRef.current) !== JSON.stringify(defaultValue)) defRef.current = defaultValue;
  const [, force] = useReducer((n) => n + 1, 0);

  useEffect(() => subscribePageState((changed) => { if (changed == null || changed === key) force(); }), [key]);

  const saved = getPageState(key);
  const value = saved !== undefined && isValid(saved, validateRef.current) ? saved : defRef.current;
  const valueRef = useRef(value);
  valueRef.current = value;

  const setValue = useCallback((next) => {
    const base = (() => { const s = getPageState(key); return s !== undefined && isValid(s, validateRef.current) ? s : defRef.current; })();
    setPageState(key, typeof next === 'function' ? next(base) : next);
  }, [key]);
  const reset = useCallback(() => resetPageState(key), [key]);
  return [value, setValue, reset];
}

export default usePageState;
