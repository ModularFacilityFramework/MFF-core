import React, { createContext, useContext, useEffect, useMemo, useState, useCallback } from 'react';
import api, { startViewAs as clientStartViewAs, stopViewAs as clientStopViewAs, setViewAsLabel } from '../api/client';
import { ACCESS_TOKEN_KEY, REFRESH_TOKEN_KEY, USER_DATA_KEY } from '../config/storageKeys';
import { resetModules } from '../config/modules';
import { setPageStateUser, flushPageState } from '../pageState';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [accessToken, setAccessToken] = useState(() => localStorage.getItem(ACCESS_TOKEN_KEY));
  const [refreshToken, setRefreshToken] = useState(() => localStorage.getItem(REFRESH_TOKEN_KEY));
  const [userData, setUserData] = useState(() => {
    const raw = localStorage.getItem(USER_DATA_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  });
  // True only after profile is confirmed from server in this runtime (avoids using stale cached user)
  const [profileHydrated, setProfileHydrated] = useState(false);

  // Developer "view as" (see api/client.js): the selection, and the profile the server returns for it.
  // `userData` handed to the rest of the app is the VIEWED identity while previewing, so every screen
  // (tabs, modules calling useAuth(), admin sections) renders from the same facts the server answers
  // with; `realUserData` is always the logged-in person (needed for the MFA gate and the controls).
  const [viewAs, setViewAs] = useState(null);           // { role } | { userId } | null
  const [viewedUserData, setViewedUserData] = useState(null);
  const viewAsSeq = React.useRef(0);

  // Persist access token in localStorage
  const persistAccessToken = useCallback((token) => {
    if (token) {
      localStorage.setItem(ACCESS_TOKEN_KEY, token);
    } else {
      localStorage.removeItem(ACCESS_TOKEN_KEY);
    }
    setAccessToken(token || null);
  }, []);

  const persistRefreshToken = useCallback((token) => {
    if (token) localStorage.setItem(REFRESH_TOKEN_KEY, token);
    else localStorage.removeItem(REFRESH_TOKEN_KEY);
    setRefreshToken(token || null);
  }, []);

  const persistUserData = useCallback((data) => {
    if (data) localStorage.setItem(USER_DATA_KEY, JSON.stringify(data));
    else localStorage.removeItem(USER_DATA_KEY);
    setUserData(data || null);
  }, []);

  const login = useCallback(async (username, password) => {
    const res = await api.post('/auth/login', { username: username.trim(), password });
    if (!res.data?.success) throw new Error(res.data?.message || 'Login failed');
    // MFA required — return challenge data without storing tokens
    if (res.data.mfa_required) return res.data;
    const { accessToken: at, refreshToken: rt, user } = res.data;
    persistAccessToken(at);
    persistRefreshToken(rt);
    // Ensure roles is always an array; backend /auth/login may not return roles.
    // After login, fetch /auth/me to load roles and full profile; fall back gracefully.
    let roles = [];
    try {
      const me = await api.get('/auth/me');
      roles = Array.isArray(me.data?.roles) ? me.data.roles : [];
      // Prefer server-returned user object if present
      const userFromMe = me.data?.user || user;
      persistUserData({ user: userFromMe, roles });
      setProfileHydrated(true);
    } catch (_) {
      // If /auth/me fails (e.g., timing), proceed with basic user and empty roles
      persistUserData({ user, roles });
      setProfileHydrated(false);
    }
    // login succeeded - the module list is per user, fetch this user's
    resetModules();
    return res.data;
  }, [persistAccessToken, persistRefreshToken, persistUserData]);

  // Called after a successful MFA verification to finalise the login
  const finalizeLogin = useCallback(async (accessToken, refreshToken, user) => {
    persistAccessToken(accessToken);
    persistRefreshToken(refreshToken);
    let roles = [];
    try {
      const me = await api.get('/auth/me');
      roles = Array.isArray(me.data?.roles) ? me.data.roles : [];
      const userFromMe = me.data?.user || user;
      persistUserData({ user: userFromMe, roles });
      setProfileHydrated(true);
    } catch (_) {
      persistUserData({ user: user || {}, roles });
      setProfileHydrated(false);
    }
    resetModules();
  }, [persistAccessToken, persistRefreshToken, persistUserData]);

  const stopViewAs = useCallback(() => {
    viewAsSeq.current += 1;
    clientStopViewAs();
    setViewAs(null);
    setViewedUserData(null);
    resetModules();
  }, []);

  const startViewAs = useCallback(async (spec) => {
    const seq = ++viewAsSeq.current;
    setViewAs(spec);
    try {
      await clientStartViewAs(spec);
      if (seq !== viewAsSeq.current) return;
      const me = await api.get('/auth/me');
      if (seq !== viewAsSeq.current) return;
      const viewedUser = me.data?.user || null;
      // What the orange bar and every "read-only" message call the preview: who or what is being viewed.
      setViewAsLabel(spec.role
        ? `role ${spec.role}`
        : [[viewedUser?.first_name, viewedUser?.last_name].filter(Boolean).join(' ') || viewedUser?.username, viewedUser?.email && `(${viewedUser.email})`].filter(Boolean).join(' '));
      setViewedUserData({ user: viewedUser, roles: Array.isArray(me.data?.roles) ? me.data.roles : [] });
      resetModules();
    } catch (err) {
      if (seq !== viewAsSeq.current) return;
      console.error('[AuthContext] Could not view as', spec, err?.response?.data?.message || err?.message);
      clientStopViewAs();
      setViewAs(null);
      setViewedUserData(null);
      resetModules();
    }
  }, []);

  const logout = useCallback(async () => {
    // Page state still waiting to be saved goes to the server first, while the token is still valid.
    try { await flushPageState(); } catch (_) { /* silent */ }
    viewAsSeq.current += 1;
    clientStopViewAs();
    setViewAs(null);
    setViewedUserData(null);
    try {
      const rt = localStorage.getItem(REFRESH_TOKEN_KEY);
      if (rt) {
        // Best-effort revoke on server
        await api.post('/auth/logout', { refreshToken: rt });
      }
    } catch (_) { /* ignore */ }
    persistUserData(null);
    persistAccessToken(null);
    persistRefreshToken(null);
    setProfileHydrated(false);
    resetModules();
  }, [persistAccessToken, persistRefreshToken, persistUserData]);

  // Expose a way for interceptors to update tokens after refresh
  const setTokens = useCallback((at, rt) => {
    if (typeof at !== 'undefined') persistAccessToken(at);
    if (typeof rt !== 'undefined') persistRefreshToken(rt);
  }, [persistAccessToken, persistRefreshToken]);

  // Re-fetch /auth/me and update userData — used after an action that changes the
  // user's own record server-side but isn't reflected in the cached profile yet
  // (e.g. completing mandatory MFA enrollment sets totp_enabled).
  const refreshProfile = useCallback(async () => {
    const me = await api.get('/auth/me', { __realToken: true });
    const roles = Array.isArray(me.data?.roles) ? me.data.roles : [];
    persistUserData({ user: me.data?.user || null, roles });
  }, [persistUserData]);

  const value = useMemo(() => ({
    accessToken,
    refreshToken,
    userData: viewAs && viewedUserData ? viewedUserData : userData,
    realUserData: userData,
    viewAs,
    viewAsReady: !!(viewAs && viewedUserData),
    startViewAs,
    stopViewAs,
    setUserData: persistUserData,
    isAuthenticated: !!accessToken,
    profileHydrated,
    login,
    finalizeLogin,
    logout,
    setTokens,
    refreshProfile,
  }), [accessToken, refreshToken, userData, viewAs, viewedUserData, startViewAs, stopViewAs, persistUserData, login, finalizeLogin, logout, setTokens, profileHydrated, refreshProfile]);

  // Per-user page state (tabs, filters, drafts - pageState.js) belongs to the REAL logged-in user, never to a
  // developer's "view as" preview.
  const realUserId = userData && userData.user ? userData.user.id : null;
  useEffect(() => { setPageStateUser(realUserId == null ? null : realUserId); }, [realUserId]);

  // Sync hydration flag to window for components that need a non-hook check
  useEffect(() => {
    try { window.__profileHydrated = profileHydrated; } catch (_) { /* no-op */ }
  }, [profileHydrated]);

  // On app load or when accessToken changes: if authenticated but userData is missing,
  // fetch current user profile to avoid the app being stuck on "Initializing session...".
  useEffect(() => {
    let cancelled = false;
    async function hydrateUser() {
      if (!accessToken) return;
      try {
        // Hydrating user from /auth/me
        const res = await api.get('/auth/me', { __realToken: true });
        if (cancelled) return;
        const roles = Array.isArray(res.data?.roles) ? res.data.roles : [];
        persistUserData({ user: res.data?.user || null, roles });
        setProfileHydrated(true);
      } catch (err) {
        // If unauthorized, clear tokens to force re-login rather than hanging in init
        const status = err?.response?.status;
        console.error('[AuthContext] Failed to hydrate /auth/me', status, err?.message);
        if (status === 401) {
          await logout();
        }
        setProfileHydrated(false);
      }
    }
    hydrateUser();
    return () => { cancelled = true; };
  }, [accessToken, persistUserData, logout]);

  // Listen for global auth-cleared events from the API client and force logout/redirect
  useEffect(() => {
    function handleAuthCleared() {
      // Ensure state and storage are cleared; ProtectedRoute will redirect to /login
      logout();
    }
    window.addEventListener('app:auth:cleared', handleAuthCleared);
    return () => window.removeEventListener('app:auth:cleared', handleAuthCleared);
  }, [logout]);

  // The server asked for two-factor sign-in: reading the profile again brings up its setup screen (ProtectedRoute).
  useEffect(() => {
    const ask = () => { refreshProfile().catch(() => {}); };
    window.addEventListener('app:mfa:required', ask);
    return () => window.removeEventListener('app:mfa:required', ask);
  }, [refreshProfile]);

  return (
    <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}

// Side-effect placed after exports to avoid changing the component signature order.
// Populate userData on app start if we already have an access token (page refresh scenario).
// Note: hooks must run inside the component; we attach another effect inside AuthProvider below.
