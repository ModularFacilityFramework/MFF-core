// Who answers support: the tickets and the feedback of every user.
const SUPPORT_STAFF_ROLES = ['developer', 'administrator', 'facility_manager', 'facility_staff', 'facility_superuser'];
const isSupportStaff = (user) => (user?.roles || []).some((role) => SUPPORT_STAFF_ROLES.includes(role));

module.exports = { SUPPORT_STAFF_ROLES, isSupportStaff };
