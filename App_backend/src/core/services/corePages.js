// The app's own pages (setup_page_access) are limited by role: developer/administrator always; anyone else only
// while the page is enabled, and then by its role list (none = everyone).
const splitRoles = (text) => String(text || '').split(',').map((r) => r.trim()).filter(Boolean);

function mayOpenCorePage(page, roleNames, lockedRoles) {
    if (roleNames.some((r) => lockedRoles.includes(r))) return true;
    if (!page.is_enabled) return false;
    const allowed = splitRoles(page.allowed_roles);
    return allowed.length === 0 || roleNames.some((r) => allowed.includes(r));
}

module.exports = { splitRoles, mayOpenCorePage };
