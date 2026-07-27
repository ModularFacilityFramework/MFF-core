// Lightweight roles helper used by Dashboard and other components
// Not a React hook (no React imports); it derives capabilities from provided userData.

/**
 * Normalize roles from userData into a lowercased array of strings.
 * Supports both [{ role: 'admin' }, ...] and ['admin', ...] shapes.
 * @param {object|null|undefined} userData
 * @returns {string[]} roles (lowercased)
 */
function normalizeRoles(userData) {
  if (!userData) return [];
  const raw = Array.isArray(userData.roles) ? userData.roles : [];
  const roles = raw
    .map((r) => (typeof r === 'string' ? r : r && r.role))
    .filter(Boolean)
    .map((r) => String(r).toLowerCase());
  // Deduplicate while preserving order
  const seen = new Set();
  const out = [];
  for (const r of roles) {
    if (!seen.has(r)) {
      seen.add(r);
      out.push(r);
    }
  }
  return out;
}

const MANAGE_USERS_ROLES = new Set([
  'developer',
  'administrator',
  'facility_manager',
  'facility_staff',
]);

/**
 * Derive role helpers and capability flags from `userData`.
 * Usage: const { canManageUsers } = useRoles(userData)
 *
 * @param {object|null|undefined} userData - object that may contain `roles`
 * @returns {{
 *   roles: string[],
 *   hasRole: (role:string)=>boolean,
 *   hasAnyRole: (roles:string[])=>boolean,
 *   hasAllRoles: (roles:string[])=>boolean,
 *   canManageUsers: boolean,
 * }}
 */
export function useRoles(userData) {
  const roles = normalizeRoles(userData);
  const roleSet = new Set(roles);

  const hasRole = (role) => roleSet.has(String(role || '').toLowerCase());
  const hasAnyRole = (rs) => Array.isArray(rs) && rs.some((r) => hasRole(r));
  const hasAllRoles = (rs) => Array.isArray(rs) && rs.every((r) => hasRole(r));

  const canManageUsers = roles.some((r) => MANAGE_USERS_ROLES.has(r));

  return { roles, hasRole, hasAnyRole, hasAllRoles, canManageUsers };
}

// Optional default export for convenience (does not affect named import usage)
export default useRoles;
