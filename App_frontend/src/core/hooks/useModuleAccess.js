// Who may use this module right now, and which of its own declared pages
// (module.manifest.json's "pages") - the frontend half of per-page module
// access (see App_backend's requirePage() and docs/MFF-Core_module-access.md).
// A real hook (unlike useRoles.js) because the answer isn't known synchronously -
// it comes from GET /api/modules (./config/modules.js), fetched once and cached.
import { useEffect, useState } from 'react';
import { getModules, onModulesChanged } from '../config/modules';

// Not found at all (not installed, or this user has no access to it) = treated
// the same as "no pages": modules.js already resolves to [] on any fetch
// failure too, so there's no way to tell "fetch failed" from "legitimately not
// granted" here - and no need to, since the real boundary is requirePage() on
// the backend. This hook only decides what to render, never what to allow.
function deriveState(modules, moduleId) {
  const entry = modules.find((m) => m.id === moduleId);
  return entry ? { visible: true, pages: entry.pages } : { visible: false, pages: [] };
}

/**
 * @param {string} moduleId - your own module's id, exactly as in module.manifest.json
 * @returns {{ loading: boolean, visible: boolean, pages: string[] | null }}
 *   pages is null once loaded and nothing is restricted (show every page you have),
 *   or the array of allowed keys when it is. [] while loading.
 */
export function useModuleAccess(moduleId) {
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState({ visible: false, pages: [] });

  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      getModules().then((modules) => {
        if (cancelled) return;
        setResult(deriveState(modules, moduleId));
        setLoading(false);
      });
    };
    refresh();
    // Cache is thrown away on login/logout (resetModules()) - re-fetch then,
    // same as every other consumer of this module list.
    const unsubscribe = onModulesChanged(refresh);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [moduleId]);

  return { loading, visible: result.visible, pages: result.pages };
}

export default useModuleAccess;
