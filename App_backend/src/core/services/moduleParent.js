// A module that installs INTO another one: module.manifest.json "parent": "<module id>" (crystaleye into mx, cremp into
// cryoem). The child stays a module of its own - own repo, version, database, Update, Remove and Access grants - and
// the web app shows its pages inside the parent's page. The parent needs nothing and works without it.
//
// "parent" is not "requires": it gives the child no right to call the parent for a user. It only decides where the
// child is shown, and that it cannot be installed without the parent (nor the parent removed while a child is there).
// One level only: a child has no children.
const ID = /^[a-z][a-z0-9_]{0,63}$/;

/** The manifest's parent id, or null. Throws when "parent" is there but unusable. */
function normalizeParent(manifest, selfId) {
    const raw = manifest ? manifest.parent : undefined;
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string' || !ID.test(raw)) throw new Error(`"parent" must be a module id, got ${JSON.stringify(raw)}`);
    if (raw === selfId) throw new Error('"parent" cannot be the module itself');
    return raw;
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

module.exports = { normalizeParent, parentProblem, withParent };
