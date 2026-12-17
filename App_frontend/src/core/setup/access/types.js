// Shared visual vocabulary for the access-control UI (AccessSummary, AccessEditor) -
// one emoji per subject type, consistent with this app's own emoji-prefixed labels
// elsewhere (e.g. "🔐 Access", "🧩 Modules"). Not a new icon system.
export const TYPE_ICON = { role: '🏷️', group: '👥', equipment: '🔬', user: '👤', link: '🔗' };
export const TYPE_LABEL = { role: 'Role', group: 'Group', equipment: 'Equipment group', user: 'User', link: 'Link' };
export const LOCK_ICON = '🔒';

// A page grant's level in plain words. A module without "accessLevels" only opens or does not.
export const levelLabel = (level, accessLevels) => {
    if (level === 'write') return accessLevels ? 'Change' : 'Open';
    return level === 'read' ? 'Look only' : 'None';
};

// What everyone with the module has on a page nobody is named on and nothing is stored for (the server's rule).
export const startingLevel = ({ admin, openByDefault, accessLevels }) => {
    if (admin && accessLevels) return 'none';
    if (openByDefault) return 'write';
    return accessLevels ? 'read' : 'none';
};
