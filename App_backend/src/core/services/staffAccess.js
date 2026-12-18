// The one answer to "is this person staff?" and "is this person an administrator?", for core and for every module
// (coreApi.isStaff, coreApi.isAdministrator, coreApi.staffRoles).
//   staff          developer, administrator, facility_manager, facility_staff
//   administrator  developer and administrator (and SUPERUSER_ROLE when set): the roles that always have every page
// `user` is req.user (roles as role names) or anything with a `roles` list of names or { role } objects.
const { fixedRoles } = require('./fixedRoles');

const STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff'];

const namesOf = (user) => ((user && user.roles) || []).map((r) => (r && typeof r === 'object' ? r.role : r)).filter(Boolean);

const isStaff = (user, superuserRole = '') => {
    const held = namesOf(user);
    return held.some((r) => STAFF_ROLES.includes(r)) || held.some((r) => fixedRoles(superuserRole).includes(r));
};

const isAdministrator = (user, superuserRole = '') => namesOf(user).some((r) => fixedRoles(superuserRole).includes(r));

module.exports = { STAFF_ROLES, isStaff, isAdministrator };
