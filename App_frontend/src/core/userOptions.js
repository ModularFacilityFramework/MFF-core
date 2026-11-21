// One way to show a user in every drop-down: "First Last (username)", sorted alphabetically by first name, then last
// name (then username), case-insensitive. Use these instead of building labels or sorting by hand.
const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

// "First Last", or the username (or `name`) when no name is known.
export function userDisplayName(user) {
    if (!user) return '';
    const full = `${user.first_name || ''} ${user.last_name || ''}`.trim();
    return full || user.name || user.username || '';
}

// "First Last (username)"; just the name when there is no username.
export function userOptionLabel(user) {
    const name = userDisplayName(user);
    return user && user.username && user.username !== name ? `${name} (${user.username})` : name;
}

// A new array sorted by first name, last name, username. A user without first_name/last_name sorts by `name`.
export function sortUsersByName(users) {
    const keyFirst = (u) => u.first_name || (u.last_name ? '' : String(u.name || u.username || '').split(' ')[0]);
    const keyLast = (u) => u.last_name || (u.first_name ? '' : String(u.name || '').split(' ').slice(1).join(' '));
    return [...(users || [])].sort((a, b) =>
        collator.compare(keyFirst(a) || '', keyFirst(b) || '')
        || collator.compare(keyLast(a) || '', keyLast(b) || '')
        || collator.compare(a.username || '', b.username || ''));
}
