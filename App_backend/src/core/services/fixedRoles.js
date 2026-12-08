// developer and administrator (and SUPERUSER_ROLE when set) always have access to every page of core and of every
// module. No grant, switch or module rule changes that, and a save that names one of them is refused.
const ALWAYS_ALLOWED_ROLES = ['developer', 'administrator'];

const fixedRoles = (superuserRole) => [...new Set([...ALWAYS_ALLOWED_ROLES, ...(superuserRole ? [superuserRole] : [])])];

const holdsFixedRole = (user, superuserRole) => {
    const fixed = fixedRoles(superuserRole);
    return ((user && user.roles) || []).some((r) => fixed.includes(r));
};

const FIXED_ACCESS_MESSAGE = 'developer and administrator always have access to every page: their access cannot be changed.';

module.exports = { fixedRoles, holdsFixedRole, FIXED_ACCESS_MESSAGE };
