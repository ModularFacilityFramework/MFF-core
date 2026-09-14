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

  // Start new fetch with timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000); // 5 second timeout

  // Use the API base path from config
  const configUrl = `${DEFAULT_CONFIG.apiBasePath}/config`;

  configPromise = fetch(configUrl, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json'
    },
    signal: controller.signal
  })
    .then(res => {
      clearTimeout(timeoutId);
      if (!res.ok) {
        throw new Error(`Config fetch failed: ${res.status}`);
      }
      return res.json();
    })
    .then(data => {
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

      // console.log('Config loaded from backend:', configCache);
      return configCache;
    })
    .catch(err => {
      clearTimeout(timeoutId);
      console.error('Failed to fetch config from backend, using defaults:', err.message);
      // Use defaults on error but don't cache them (allow retry)
      return { ...DEFAULT_CONFIG };
    })
    .finally(() => {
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
