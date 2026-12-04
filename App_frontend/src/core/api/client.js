import axios from 'axios';
import { ACCESS_TOKEN_KEY, REFRESH_TOKEN_KEY } from '../config/storageKeys';

/**
 * Axios API client configured for the frontend application.
 * - Base URL configured via backend .env
 * - Injects Authorization header from localStorage
 * - Handles 401 by calling /auth/refresh and retries queued requests
 * - Optional in-memory GET cache when config.cache = true
 * @module api/client
 */
// Get base URL from runtime config or use default
export function getBaseURL() {
  if (typeof window !== 'undefined' && window._runtimeConfig?.apiBasePath) {
    return window._runtimeConfig.apiBasePath;
  }
  // Default fallback for initial config fetch
  return process.env.REACT_APP_API_BASE_PATH || '/api';
}

// Simple in-memory GET cache
const cache = new Map();
/**
 * Build a deterministic cache key for a GET request.
 * @param {string} url - Request URL path
 * @param {object} [params] - Query parameters
 * @returns {string}
 */
function getCacheKey(url, params) {
  const p = params ? JSON.stringify(params) : '';
  return `${url}?${p}`;
}

// Routes under /auth/ that never carry the normal access/refresh token pair - either no
// token at all (login, register, password reset, MFA verify/request-email - all pre-
// session) or a separate short-lived mfa_session_token (register-init/confirm). A 401 from
// any of these IS the direct answer to that specific request (wrong password, expired MFA
// code, closed logins, ...), never a signal that an existing session's access token expired
// - attempting a refresh-and-retry for one of these, as the interceptor below used to do
// unconditionally, replaces that real error with a confusing, unrelated "Refresh token
// expired or revoked" whenever this browser happens to still have a stale refresh token
// sitting in storage from an earlier session. /auth/me and /auth/logout are deliberately
// NOT here - those genuinely use the current access token and should still trigger a
// refresh-and-retry on 401.
const AUTH_REFRESH_RETRY_EXCLUDED_PATHS = [
  '/auth/login',
  '/auth/refresh',
  '/auth/register-smtp',
  '/auth/register-mail',
  '/auth/reset-password-request',
  '/auth/verify-reset-token/',
  '/auth/reset-password',
  '/auth/mfa/verify-totp',
  '/auth/mfa/verify-recovery',
  '/auth/mfa/verify-email',
  '/auth/mfa/request-email',
  '/auth/mfa/setup/register-init',
  '/auth/mfa/setup/register-confirm'
];

function isRefreshRetryExcluded(url) {
  if (!url) return false;
  return AUTH_REFRESH_RETRY_EXCLUDED_PATHS.some((p) => url === p || url.startsWith(p));
}

let isRefreshing = false;
let refreshQueue = [];

/**
 * Queue a request until token refresh completes.
 * @param {(token: string) => Promise<any>} cb - Callback to execute with new access token
 * @returns {Promise<any>}
 */
function queueUntilRefreshed(cb) {
  return new Promise((resolve, reject) => {
    refreshQueue.push({ resolve, reject, cb });
  });
}

/**
 * Resolve or reject all queued requests after refresh attempt.
 * @param {Error|null} error - Error if refresh failed
 * @param {string} [token] - New access token
 */
function flushQueue(error, token) {
  const queue = [...refreshQueue];
  refreshQueue = [];
  queue.forEach(({ resolve, reject, cb }) => {
    if (error) return reject(error);
    try { resolve(cb(token)); } catch (e) { reject(e); }
  });
}

/** Axios instance - baseURL is set dynamically in request interceptor */
const api = axios.create();

// For the self-reload after an update (appUpdate.js). A reload would cut off a change being sent or a download, so
// those are counted; and a "no such route" answer may mean this page is older than the server, so it is announced.
// These two are registered first: on the way out they see only what is really sent, on the way back they run first.
export const ROUTE_GONE_EVENT = 'app:api:route-gone';
let writes = 0;
export const writesInFlight = () => writes;
const matters = (config) => !!config && (!['get', 'head', 'options'].includes(String(config.method || 'get').toLowerCase()) || config.responseType === 'blob');
const finished = (config) => { if (config && config.__counted) { config.__counted = false; writes -= 1; } };
api.interceptors.request.use((config) => {
  if (matters(config) && !config.__counted) { config.__counted = true; writes += 1; }
  return config;
});
api.interceptors.response.use(
  (response) => { finished(response.config); return response; },
  (error) => {
    finished(error && error.config);
    const status = error && error.response && error.response.status;
    if ([404, 405, 410].includes(status) && typeof window !== 'undefined') window.dispatchEvent(new Event(ROUTE_GONE_EVENT));
    return Promise.reject(error);
  }
);

// "View as" (developer tool). While a developer is viewing as a user or role, every request carries a
// token the backend minted for exactly that (POST /auth/view-as), so the server answers as that user
// would be answered after a real login - module list, page grants, 403/404s, all of it. Held in memory
// only: a reload always returns to the developer's own view. The developer's real token stays in
// localStorage untouched and is used only to mint (config.__realToken) and to renew the preview.
let viewAsSpec = null;   // { userId } | { role } | null
let viewAsToken = null;
let viewAsLabel = '';    // human text for messages/banner, e.g. "Jane Doe (jane@x)" or "role facility_user"

// Developer/administrator tooling is not part of what the previewed person sees, so it keeps running as the
// developer even during a preview (the server still enforces the developer's own permissions on it): module
// install/update/sync/access, database tools, tester generation. Everything else goes out as the viewed identity.
const REAL_TOKEN_PREFIXES = ['/modules-management', '/database-management', '/predetermined-testers'];
function usesRealToken(config) {
  if (config && config.__realToken) return true;
  const url = (config && config.url) || '';
  return REAL_TOKEN_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`) || url.startsWith(`${p}?`));
}

const SAFE_METHODS = ['get', 'head', 'options'];

/** What a user should read when something they tried was refused because a preview is read-only. */
export function viewAsReadOnlyMessage() {
  return `Read-only while viewing as ${viewAsLabel || 'another user or role'}. Click "Reset view" in the orange bar to make changes.`;
}

/**
 * One readable message out of any request error: the server's `message`, else its `error`, else the
 * transport error. Never "undefined". When both a message and a distinct error exist (e.g. a failed git
 * command), both are shown.
 */
export function errorMessage(err, fallback = 'Request failed') {
  const data = err && err.response && err.response.data;
  if (data && typeof data === 'object') {
    const message = typeof data.message === 'string' ? data.message : '';
    const detail = typeof data.error === 'string' ? data.error : '';
    if (message && detail && message !== detail) return `${message}: ${detail}`;
    if (message || detail) return message || detail;
  } else if (typeof data === 'string' && data.trim()) {
    return data.trim().slice(0, 300);
  }
  return (err && err.message) || fallback;
}

export function getViewAsSpec() { return viewAsSpec; }

/** The token requests currently go out with: the view-as token while previewing, else the developer's/user's own. */
export function getEffectiveToken() {
  return viewAsToken || localStorage.getItem(ACCESS_TOKEN_KEY);
}

export function setViewAsLabel(label) { viewAsLabel = label || ''; }
export function getViewAsLabel() { return viewAsLabel; }

/** Start sending every request as `spec` ({ userId } or { role }). Throws if the server refuses. */
export async function startViewAs(spec, label = '') {
  const res = await api.post('/auth/view-as', spec, { __realToken: true });
  if (!res.data?.accessToken) throw new Error('View-as token missing from response');
  viewAsSpec = spec;
  viewAsToken = res.data.accessToken;
  viewAsLabel = label || (spec.role ? `role ${spec.role}` : `user #${spec.userId}`);
}

/** Back to the user's own identity. */
export function stopViewAs() {
  viewAsSpec = null;
  viewAsToken = null;
  viewAsLabel = '';
}

// A read (GET/HEAD) that fails because the server could not be reached (no response) or the web server answered 502/503/504
// - the backend restarting during a deploy, a brief network drop - is repeated a few times with a growing pause before
// any page sees an error. Writes are never repeated. Fixed once here so every page behaves the same (a screen opened
// during a restart used to show "Failed to load ..." until it was reloaded by hand).
const TRANSIENT_STATUS = [502, 503, 504];
const TRANSIENT_DELAYS_MS = [800, 2000, 4000];
function isTransientReadFailure(error) {
  const cfg = error && error.config;
  if (!cfg || !SAFE_METHODS.includes(String(cfg.method || 'get').toLowerCase())) return false;
  if (error.code === 'ERR_CANCELED' || error.__CANCEL__) return false;
  const status = error.response && error.response.status;
  return !error.response || TRANSIENT_STATUS.includes(status);
}

api.interceptors.request.use((config) => {
  // Set baseURL dynamically from runtime config
  const baseURL = getBaseURL();
  config.baseURL = baseURL;

  // Attach Authorization header: the view-as token while previewing (never for a call that needs the real one)
  const realToken = usesRealToken(config);
  // A preview never changes anything: say so right here, with no server round trip and no cryptic status.
  if (viewAsToken && !realToken && !SAFE_METHODS.includes(String(config.method || 'get').toLowerCase())) {
    const message = viewAsReadOnlyMessage();
    const err = new Error(message);
    err.isViewAsReadOnly = true;
    err.config = config;
    err.response = { status: 403, data: { success: false, message, error: message }, config };
    return Promise.reject(err);
  }
  const token = realToken ? localStorage.getItem(ACCESS_TOKEN_KEY) : getEffectiveToken();
  if (token) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  // Apply cache only for GET if requested
  if (config.method === 'get' && config.cache) {
    const key = getCacheKey(config.url, config.params);
    const entry = cache.get(key);
    const now = Date.now();
    if (entry && entry.exp > now) {
      return Promise.reject({ __fromCache: true, data: entry.data });
    }
  }
  return config;
});

api.interceptors.response.use(
  (response) => {
    // Populate cache if requested on GET
    const cfg = response.config || {};
    if (cfg.method === 'get' && cfg.cache) {
      const key = getCacheKey(cfg.url, cfg.params);
      const ttl = typeof cfg.ttl === 'number' ? cfg.ttl : 30000;
      cache.set(key, { data: response, exp: Date.now() + ttl });
    }
    return response;
  },
  async (error) => {
    // Serve from cache for GET if request interceptor short-circuited
    if (error && error.__fromCache) {
      return error.data;
    }

    // The server will not carry on until two-factor sign-in is set up: have the app ask for it (AuthContext).
    if (error.response?.status === 403 && error.response.data?.code === 'MFA_SETUP_REQUIRED') {
      window.dispatchEvent(new Event('app:mfa:required'));
    }

    if (isTransientReadFailure(error)) {
      const cfg = error.config;
      const tries = cfg.__transientTries || 0;
      const delays = cfg.__transientDelays || TRANSIENT_DELAYS_MS;
      if (tries < delays.length) {
        await new Promise((resolve) => setTimeout(resolve, delays[tries]));
        return api.request({ ...cfg, __transientTries: tries + 1 });
      }
    }

    const { response, config } = error || {};
    if (!response) return Promise.reject(error);

    // Some routes answer { error }, others { message }: give every reader a `message`, so no screen
    // ever prints "undefined" for the half it expected.
    const body = response.data;
    if (body && typeof body === 'object' && !Array.isArray(body) && body.message === undefined && typeof body.error === 'string') {
      body.message = body.error;
    }

    // If 401, attempt refresh once - but never for a pre-session auth request (see
    // AUTH_REFRESH_RETRY_EXCLUDED_PATHS above), where the 401 is already the real answer.
    if (response.status === 401 && !config.__isRetry && !isRefreshRetryExcluded(config.url)) {
      const refreshToken = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (!refreshToken) {
        // No refresh token available: clear any stale tokens and notify app to redirect to /login
        localStorage.removeItem(ACCESS_TOKEN_KEY);
        localStorage.removeItem(REFRESH_TOKEN_KEY);
        try {
          const evt = new Event('app:auth:cleared');
          window.dispatchEvent(evt);
        } catch (_) { /* ignore */ }
        return Promise.reject(error);
      }

      if (isRefreshing) {
        return queueUntilRefreshed((tokens) => {
          const retry = { ...config, __isRetry: true };
          retry.headers = retry.headers || {};
          retry.headers.Authorization = `Bearer ${usesRealToken(config) ? tokens.real : tokens.effective}`;
          return api.request(retry);
        });
      }

      try {
        isRefreshing = true;
        const baseURL = getBaseURL();
        const refreshRes = await axios.post(`${baseURL}/auth/refresh`, { refreshToken });
        const { accessToken, refreshToken: newRt } = refreshRes.data || {};
        if (accessToken) {
          localStorage.setItem(ACCESS_TOKEN_KEY, accessToken);
        }
        if (newRt) localStorage.setItem(REFRESH_TOKEN_KEY, newRt);
        // Previewing as someone else: the view-as token expired with the real one, so mint a fresh one
        // from the renewed real token and carry on as that user (the preview must not silently turn
        // back into the developer's own view mid-session).
        let effective = accessToken;
        if (viewAsSpec && accessToken) {
          const minted = await axios.post(`${baseURL}/auth/view-as`, viewAsSpec, { headers: { Authorization: `Bearer ${accessToken}` } });
          viewAsToken = minted.data?.accessToken || null;
          if (viewAsToken) effective = viewAsToken;
        }
        const tokens = { real: accessToken, effective };
        flushQueue(null, tokens);
        const retry = { ...config, __isRetry: true };
        retry.headers = retry.headers || {};
        retry.headers.Authorization = `Bearer ${usesRealToken(config) ? tokens.real : tokens.effective}`;
        return api.request(retry);
      } catch (e) {
        flushQueue(e);
        // Cleanup tokens on hard auth failure
        localStorage.removeItem(ACCESS_TOKEN_KEY);
        localStorage.removeItem(REFRESH_TOKEN_KEY);
        // Notify app that auth has been cleared so UI can redirect to /login
        try {
          const evt = new Event('app:auth:cleared');
          window.dispatchEvent(evt);
        } catch (_) { /* ignore */ }
        return Promise.reject(e);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

export default api;
export const apiGet = (url, config) => api.get(url, config);
export const apiPost = (url, data, config) => api.post(url, data, config);
export const apiPut = (url, data, config) => api.put(url, data, config);
export const apiDelete = (url, config) => api.delete(url, config);

/**
 * Build a URL for a private (authenticated) uploaded file — profile pictures,
 * announcement images, general documents. Appends the current access token as a
 * query param since <img>/<a> tags cannot send an Authorization header.
 * @param {string} pathOrFilename - A stored file_path/file_name, or bare filename
 * @returns {string}
 */
export function buildFileUrl(pathOrFilename) {
  if (!pathOrFilename) return '';
  const s = String(pathOrFilename).trim();
  if (!s || /^https?:\/\//i.test(s)) return s;
  // Only the file name matters: drop any query/hash, so a URL that was already built (and cached with its token)
  // can never get a second "?token=" appended.
  const filename = s.split(/[?#]/)[0].split('/').pop();
  const token = getEffectiveToken();
  const base = getBaseURL();
  return `${base}/files/${filename}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

/**
 * Build a URL for a public branding asset (favicon, login logo, faculty logo).
 * No authentication — served from the backend's public-uploads static directory, nested
 * under this deployment's own apiBasePath (see index.js's app.use for /public-files) so
 * it never collides with another MFF-core deployment sharing the same Apache vhost.
 * @param {string} pathOrFilename - A stored file_path/file_name, or bare filename
 * @returns {string}
 */
export function buildPublicAssetUrl(pathOrFilename) {
  if (!pathOrFilename) return '';
  const s = String(pathOrFilename).trim();
  if (!s || /^https?:\/\//i.test(s)) return s;
  const filename = s.split(/[?#]/)[0].split('/').pop();
  const base = getBaseURL();
  return `${base}/public-files/${filename}`;
}
