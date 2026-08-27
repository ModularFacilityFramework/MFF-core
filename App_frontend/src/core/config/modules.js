// Fetches the active module list from the backend's module registry (GET /api/modules).
// Mirrors the caching pattern in ./appConfig.js. Returns [] on any failure or when
// no modules are installed — core must render correctly either way.
import { getConfigSync } from './appConfig';

let modulesCache = null;
let modulesPromise = null;

export async function getModules(forceRefresh = false) {
  if (modulesCache && !forceRefresh) return modulesCache;
  if (modulesPromise) return modulesPromise;

  const apiBasePath = getConfigSync().apiBasePath || '/api';
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  modulesPromise = fetch(`${apiBasePath}/modules`, { signal: controller.signal })
    .then(res => {
      clearTimeout(timeoutId);
      if (!res.ok) throw new Error(`Modules fetch failed: ${res.status}`);
      return res.json();
    })
    .then(data => {
      modulesCache = Array.isArray(data) ? data : [];
      return modulesCache;
    })
    .catch(err => {
      clearTimeout(timeoutId);
      console.error('Failed to fetch modules from backend, assuming none installed:', err.message);
      return [];
    })
    .finally(() => {
      modulesPromise = null;
    });

  return modulesPromise;
}

export function getModulesSync() {
  return modulesCache || [];
}

const modulesApi = { getModules, getModulesSync };
export default modulesApi;
