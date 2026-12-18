// Who answers support: the tickets and the feedback of every user. Staff (staffAccess.js) and facility superusers.
const { STAFF_ROLES } = require('./staffAccess');

const SUPPORT_STAFF_ROLES = [...STAFF_ROLES, 'facility_superuser'];
const isSupportStaff = (user) => (user?.roles || []).some((role) => SUPPORT_STAFF_ROLES.includes(role));

module.exports = { SUPPORT_STAFF_ROLES, isSupportStaff };
