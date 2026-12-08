// Who may use this module right now, and which of its own declared pages
// (module.manifest.json's "pages") - the frontend half of per-page module
// access (see App_backend's requirePage() and docs/MFF-Core_module-access.md).
// A real hook (unlike useRoles.js) because the answer isn't known synchronously -
// it comes from GET /api/modules (./config/modules.js), fetched once and cached.
import { useEffect, useState } from 'react';
import { getModules, onModulesChanged, onModulesReset } from '../config/modules';
import { useModulesUnreachable } from './useModulesStatus';

// Not found in a list the backend really answered with (not installed, or this user has no
// access to it) = treated the same as "no pages". A FAILED fetch (backend restarting, timeout)
// is not an answer: loading stays true (or the last known result stays) and `unreachable` is
// set, so a module never renders "no access" just because the server was briefly away. The real
// boundary is requirePage() on the backend; this hook only decides what to render, never what
// to allow.
function deriveState(modules, moduleId) {
  const entry = modules.find((m) => m.id === moduleId);
  return entry ? { visible: true, pages: entry.pages, levels: entry.pageLevels || null } : { visible: false, pages: [], levels: null };
}

/** May the person change things on this page? (read = look only). pages / levels as useModuleAccess gives them. */
export function canWritePage(pages, levels, pageKey) {
  if (levels) return levels[pageKey] === 'write';
  return pages === null || (Array.isArray(pages) && pages.includes(pageKey));
}

/**
 * @param {string} moduleId - your own module's id, exactly as in module.manifest.json
 * @returns {{ loading: boolean, visible: boolean, pages: string[] | null, levels: object | null, unreachable: boolean, canWrite: (pageKey: string) => boolean }}
 *   canWrite(pageKey): false for someone who may only look at that page - hide its edit buttons.
 *   unreachable: the server could not be reached (loading stays true until the first answer; core retries by itself)
 *   pages is null once loaded and nothing is restricted (show every page you have),
 *   or the array of allowed keys when it is. [] while loading.
 */
export function useModuleAccess(moduleId) {
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState({ visible: false, pages: [], levels: null });

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      getModules().then((modules) => {
        if (cancelled) return;
        setResult(deriveState(modules, moduleId));
        setLoading(false);
      }).catch(() => { /* unknown, not "none": keep what we have; the retry in modules.js re-triggers refresh */ });
    };
    refresh();
    // Cache is thrown away on login/logout (resetModules()) - forget the old user's answer
    // and re-fetch then, same as every other consumer of this module list.
    const offReset = onModulesReset(() => {
      setResult({ visible: false, pages: [], levels: null });
      setLoading(true);
    });
    const offChanged = onModulesChanged(refresh);
    return () => {
      cancelled = true;
      offReset();
      offChanged();
    };
  }, [moduleId]);

  const unreachable = useModulesUnreachable();
  const canWrite = (pageKey) => !loading && result.visible && canWritePage(result.pages, result.levels, pageKey);
  return { loading, visible: result.visible, pages: result.pages, levels: result.levels, unreachable, canWrite };
}

export default useModuleAccess;
