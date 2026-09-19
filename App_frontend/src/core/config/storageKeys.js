// localStorage is scoped by ORIGIN only, never by path - two MFF-core
// deployments sharing one domain (e.g. /MFF-cloud and /pandda2-inspect on the
// same host, different backends/databases entirely) share the exact same
// localStorage bucket in the browser. Unprefixed keys meant logging into one
// deployment silently overwrote the other's session - a real, active bug,
// not theoretical. REACT_APP_BASENAME is already baked in per deployment at
// build time (scripts/build.js, the same value React Router's own basename
// uses) - reusing it here namespaces storage per deployment for free, no new
// config. Empty/unset (a deployment at the domain root) keeps the original
// unprefixed keys, so a single-app-per-origin deployment is unaffected.
//
// A standalone module (not exported from AuthContext.js/client.js directly)
// so both can import these constants without creating a circular dependency
// between the two.
const STORAGE_PREFIX = process.env.REACT_APP_BASENAME ? `${process.env.REACT_APP_BASENAME}:` : '';

// General-purpose helper for every OTHER localStorage key in the app (cached
// branding asset URLs, last-active-tab UI state, etc.) - same collision risk
// as the auth tokens, same fix. Use this instead of a bare string literal at
// any new localStorage.getItem/setItem/removeItem call site.
export function nsKey(key) {
    return `${STORAGE_PREFIX}${key}`;
}

export const ACCESS_TOKEN_KEY = nsKey('accessToken');
export const REFRESH_TOKEN_KEY = nsKey('refreshToken');
export const USER_DATA_KEY = nsKey('userData');
