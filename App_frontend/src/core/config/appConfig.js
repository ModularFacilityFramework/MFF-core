// Centralized frontend app config
// ALL configuration is now served from backend .env via /api/config
// This eliminates the need for frontend .env files

let configCache = null;
let configPromise = null;

const DEFAULT_CONFIG = {
  appName: process.env.REACT_APP_NAME || 'Loading...',
  bannerTitle: process.env.REACT_APP_BANNER_TITLE || 'Loading...',
  apiBasePath: process.env.REACT_APP_API_BASE_PATH || '/api',
  deploymentMode: 'standard'
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchConfigOnce(timeoutMs) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const configUrl = `${DEFAULT_CONFIG.apiBasePath}/config`;
  try {
    const res = await fetch(configUrl, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`Config fetch failed: ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Fetch configuration from backend
 * @returns {Promise<{appName: string, bannerTitle: string, apiBasePath: string}>}
 */
async function fetchConfig() {
  // Return cached config immediately if available
  if (configCache) {
    return Promise.resolve(configCache);
  }

  // If already fetching, return existing promise
  if (configPromise) {
    return configPromise;
  }

  // Retried (a handful of short attempts, not one 5s shot) because
  // deploymentMode drives ProtectedRoute.js's MFA gate - DEFAULT_CONFIG below
  // defaults it to 'standard', and a single transient failure here (a tester
  // scanning a QR code over flaky venue wifi right after logging in, say)
  // used to be enough to silently force MFA enrollment onto a predetermined-
  // mode account that was never meant to need it. See
  // docs/MFF-Core_predetermined-mode.md.
  configPromise = (async () => {
    const timeoutsMs = [5000, 2000, 2000];
    let lastErr;
    for (let attempt = 0; attempt < timeoutsMs.length; attempt++) {
      if (attempt > 0) await sleep(300);
      try {
        const data = await fetchConfigOnce(timeoutsMs[attempt]);

        // Store ALL config values from backend, not just appName/bannerTitle/apiBasePath
        configCache = {
          appName: data.appName ? data.appName : DEFAULT_CONFIG.appName,
          bannerTitle: data.bannerTitle ? data.bannerTitle : (data.appName ? data.appName : DEFAULT_CONFIG.bannerTitle),
          apiBasePath: data.apiBasePath || DEFAULT_CONFIG.apiBasePath,
          // Include all other fields from backend response
          ...data
        };

        // Log warning if config values are missing
        if (!data.appName) {
          console.error('⚠ ERROR: APP_NAME not configured on backend - check .env file');
        }
        if (!data.bannerTitle) {
          console.error('⚠ ERROR: APP_BANNER_TITLE not configured on backend - check .env file');
        }

        return configCache;
      } catch (err) {
        lastErr = err;
      }
    }

    console.error(`Failed to fetch config from backend after ${timeoutsMs.length} attempts, using defaults:`, lastErr?.message);
    // Use defaults on error but don't cache them (allow retry)
    return { ...DEFAULT_CONFIG };
  })().finally(() => {
    configPromise = null;
  });

  return configPromise;
}

/**
 * Get configuration asynchronously
 * Use this in components with useEffect
 * ALWAYS returns a config object, never throws
 * @returns {Promise<{appName: string, bannerTitle: string, apiBasePath: string}>}
 */
export async function getConfig() {
  try {
    return await fetchConfig();
  } catch (err) {
    console.error('Error in getConfig:', err);
    return { ...DEFAULT_CONFIG };
  }
}

/**
 * Get cached config synchronously (returns defaults if not loaded yet)
 * @returns {{appName: string, bannerTitle: string, apiBasePath: string}}
 */
export function getConfigSync() {
  return configCache || { ...DEFAULT_CONFIG };
}

/**
 * Optional helper to build a page title with a suffix
 * @param {string} suffix
 * @returns {string}
 */
export function getPageTitle(suffix) {
  const config = getConfigSync();
  const title = config.bannerTitle;
  if (!suffix) return title;
  return `${suffix} — ${title}`;
}

const appConfigApi = {
  getConfig,
  getConfigSync,
  getPageTitle,
};
export default appConfigApi;
