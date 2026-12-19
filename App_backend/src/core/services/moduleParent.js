// WHERE a module's entry sits in the menu and which page shows its tabs, decided here, in core, in ONE place (the
// user's order of 18/12/2026: a module never decides where it goes). It is ONLY that: never a dependency. A module
// listed under a parent that is not installed installs and works on its own; nothing is refused, ordered or kept
// because of it (Install, Update, Update all and Remove do not look at this list). Not "requires" either: it gives
// no right to call the parent. A module's own "parent" line in module.manifest.json decides nothing; core logs that
// it is ignored. To move a module, change this list. One level only: a parent is never itself in this list.
const MODULE_PLACES = Object.freeze({
    // under MX
    scouteum: 'mx',
    guidamx: 'mx',
    crystaleye: 'mx',
    ccp4i2: 'mx',
    xchem: 'mx',
    ccp4cloud: 'mx',
    // under CryoEM
    cremp: 'cryoem',
    temcontrol: 'cryoem',
    cryosparc: 'cryoem',
    doppio: 'cryoem'
});

/** The module `id` sits under (core's list above), or null for a module of its own. */
function parentOf(id) {
    return Object.prototype.hasOwnProperty.call(MODULE_PLACES, id) ? MODULE_PLACES[id] : null;
}

/** The "parent" a manifest still carries (ignored), or null. For a log line, never for a decision. */
function manifestParentLine(manifest) {
    const raw = manifest ? manifest.parent : undefined;
    return raw === undefined || raw === null || raw === '' ? null : raw;
}

module.exports = { MODULE_PLACES, parentOf, manifestParentLine };
