// A module that installs INTO another one (crystaleye into mx, cremp into cryoem), as listed in MODULE_PLACES below. The child stays a module of its own - own repo, version, database, Update, Remove and Access grants - and
// the web app shows its pages inside the parent's page. The parent needs nothing and works without it.
//
// "parent" is not "requires": it gives the child no right to call the parent for a user. It only decides where the
// child is shown, and that it cannot be installed without the parent (nor the parent removed while a child is there).
// One level only: a child has no children.
// WHERE a module sits is decided here, in core, in ONE place (the user's order of 18/12/2026: a module never decides
// where it goes). A module's own "parent" line in module.manifest.json decides nothing; core logs that it is ignored.
// To move a module, change this list. One level only: a parent is never itself in this list.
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
    cryosparc: 'cryoem'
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

/** Why `id` cannot be installed into `parent` given the installed modules ([{ id, parent }]), or null. */
function parentProblem(id, parent, installed) {
    if (!parent) return null;
    const found = installed.find((m) => m.id === parent);
    if (!found) return `'${id}' installs into the module '${parent}', which is not installed. Install '${parent}' first, then retry.`;
    if (found.parent) return `'${id}' cannot install into '${parent}': '${parent}' is itself a part of '${found.parent}', and a part cannot have parts of its own.`;
    const own = installed.filter((m) => m.parent === id);
    if (own.length) return `'${id}' cannot become a part of '${parent}': other modules (${own.map((m) => m.id).join(', ')}) are parts of it.`;
    return null;
}

/** `requires` plus the parent: what must be there before this module (install gate, and the order of Update all). */
function withParent(requires, parent) {
    const list = Array.isArray(requires) ? requires : [];
    return parent && !list.includes(parent) ? [...list, parent] : list;
}

module.exports = { MODULE_PLACES, parentOf, manifestParentLine, parentProblem, withParent };
