// Lightweight roles helper used by Dashboard and other components
// Not a React hook (no React imports); it derives capabilities from provided userData.

/**
 * Normalize roles from userData into an array of role-name strings, exactly as stored
 * in setup_roles (same spelling/case as coreApi.listRoles() / getAllRoles()), de-duplicated.
 * userData.roles itself is [{ role: 'facility_user' }, ...] (that is what GET /auth/me
 * returns); a plain ['facility_user', ...] is accepted too.
 * @param {object|null|undefined} userData
 * @returns {string[]} role names, [] when there are none - never undefined
 */
function normalizeRoles(userData) {
  if (!userData) return [];
  const raw = Array.isArray(userData.roles) ? userData.roles : [];
  const roles = raw
    .map((r) => (typeof r === 'string' ? r : r && r.role))
    .filter(Boolean)
    .map((r) => String(r));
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

// Staff: the one list (the backend's staffAccess.js, coreApi.isStaff). Administrator: the roles that always have every page.
const STAFF_ROLES = new Set([
  'developer',
  'administrator',
  'facility_manager',
  'facility_staff',
]);
const ADMINISTRATOR_ROLES = new Set(['developer', 'administrator']);

/**
 * May this user read the full list of accounts (GET /users)? The server says so (/auth/me, `user.can_list_users`,
 * which knows the superuser role); the role names are only the answer until it has been asked. Check this before
 * asking for the list: anyone else gets 403.
 * @param {object|null|undefined} userData
 * @returns {boolean}
 */
export function canListUsers(userData) {
  const told = userData?.user?.can_list_users;
  if (typeof told === 'boolean') return told;
  return normalizeRoles(userData).some((r) => ['developer', 'administrator'].includes(r.toLowerCase()));
}

/**
 * Derive role helpers and capability flags from `userData`.
 * Usage: const { canManageUsers } = useRoles(userData)
 *
 * @param {object|null|undefined} userData - object that may contain `roles`
 * @returns {{
 *   roles: string[],   // the user's role names, exact spelling of coreApi.listRoles(); [] if none
 *   hasRole: (role:string)=>boolean,
 *   hasAnyRole: (roles:string[])=>boolean,
 *   hasAllRoles: (roles:string[])=>boolean,
 *   isStaff: boolean,          // developer, administrator, facility_manager or facility_staff
 *   isAdministrator: boolean,  // developer or administrator
 *   canManageUsers: boolean,   // the same as isStaff
 * }}
 */
export function useRoles(userData) {
  const roles = normalizeRoles(userData);
  // Names are returned exactly as stored; the has*/can* checks ignore case.
  const roleSet = new Set(roles.map((r) => r.toLowerCase()));

  const hasRole = (role) => roleSet.has(String(role || '').toLowerCase());
  const hasAnyRole = (rs) => Array.isArray(rs) && rs.some((r) => hasRole(r));
  const hasAllRoles = (rs) => Array.isArray(rs) && rs.every((r) => hasRole(r));

  const isStaff = roles.some((r) => STAFF_ROLES.has(r.toLowerCase()));
  const isAdministrator = roles.some((r) => ADMINISTRATOR_ROLES.has(r.toLowerCase()));

  return { roles, hasRole, hasAnyRole, hasAllRoles, isStaff, isAdministrator, canManageUsers: isStaff };
}

// Optional default export for convenience (does not affect named import usage)
export default useRoles;
