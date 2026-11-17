'use strict';
// Database and database-user names for the installer: a default built from the deployment's
// name (the checkout folder) so one MariaDB server can host several MFF-core installs and the
// names say which is which, plus a lookup of the names that already exist on the server so a
// clash is warned about and a free name suggested.

const { spawnSync } = require('child_process');

const MAX_LEN = 32; // same limit as the identifier rule in validators.js

// "MFF-core-EAST" -> "mff_core_east". Lowercased on purpose: database names are directories on
// disk, so on a case-insensitive filesystem "East" and "east" would be the same database, and
// user names are case-sensitive - one spelling everywhere means no mix-ups. Anything that is not
// a letter or digit becomes one underscore. Always starts with "mff_" so the name is recognisable.
function slugify(text) {
    const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (!s) return '';
    return /^mff(_|$)/.test(s) ? s : `mff_${s}`;
}

function baseDbName(folderName) {
    const s = slugify(folderName) || 'mff_core';
    return s.slice(0, MAX_LEN).replace(/_+$/, '');
}

// First of base, base_2, base_3 ... that is not in `taken` (a Set) and fits `max` characters.
function freeName(base, taken, max = MAX_LEN) {
    const fit = (name) => name.slice(0, max).replace(/_+$/, '');
    if (!taken.has(base) && base.length <= max) return base;
    for (let i = 2; i < 1000; i++) {
        const suffix = `_${i}`;
        const name = fit(base.slice(0, max - suffix.length)) + suffix;
        if (!taken.has(name)) return name;
    }
    return null;
}

function parseNames(text) {
    return new Set(String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
}

// Names already on the MariaDB server, or { known: false } when it cannot be asked (not installed
// yet, no sudo, dry run). `fixture` ({databases: [], users: []}) is for tests.
function collectServerNames({ dryRun = false, fixture = null, run } = {}) {
    if (fixture) return { known: true, databases: new Set(fixture.databases || []), users: new Set(fixture.users || []) };
    if (dryRun) return { known: false, databases: new Set(), users: new Set() };
    const runner = run || ((cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' }));
    const ask = (sql) => runner('sudo', ['-n', 'mysql', '-N', '-B', '-e', sql]);
    const dbs = ask('SELECT schema_name FROM information_schema.schemata');
    const users = ask('SELECT DISTINCT User FROM mysql.user');
    if (!dbs || dbs.status !== 0 || !users || users.status !== 0) return { known: false, databases: new Set(), users: new Set() };
    return { known: true, databases: parseNames(dbs.stdout), users: parseNames(users.stdout) };
}

// Names taken by something that is not this install. This install's own current names (from its
// existing .env) count as free on a re-run.
function takenSet(kind, server, own) {
    const set = new Set(kind === 'db' ? server.databases : server.users);
    if (own) set.delete(own);
    return set;
}

function describeSuggestion({ folderName, base, chosen, kind }) {
    const what = kind === 'db' ? 'database' : 'database user';
    const from = folderName ? `the folder this installation lives in ("${folderName}")` : 'the name of this installation';
    const clash = chosen !== base ? ` A ${what} called "${base}" already exists on this server and belongs to something else, so "${chosen}" is suggested instead.` : '';
    return `The suggestion is built from ${from}, so it can be told apart from other MFF-core ${kind === 'db' ? 'databases' : 'users'} on this server.${clash}`;
}

function takenMessage(kind, name, taken) {
    if (!taken.has(name)) return null;
    const what = kind === 'db' ? 'database' : 'database user';
    const free = freeName(name, taken);
    return `A ${what} called "${name}" already exists on this server and does not belong to this installation. Choose another${free ? ` - "${free}" is free` : ''}.`;
}

module.exports = { MAX_LEN, slugify, baseDbName, freeName, collectServerNames, takenSet, describeSuggestion, takenMessage, parseNames };
