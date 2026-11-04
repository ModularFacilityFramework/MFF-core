# Module access — who can see and use an installed module

An admin decides, per module, which **roles**, **groups** and **individual users** may use it (Setup → Preferences → Modules → **Access**). Anyone not granted gets no left-hand sidebar entry, no Dashboard tab, no route, and a `404` from the module's API — the module simply does not exist for them. There is no "you don't have access" screen.

## Rules

- **Nothing granted = open to everyone.** A module with no grants shows to all users. This is the state after install, and after upgrading core, so nobody is locked out.
- **Once anything is granted, only those are allowed:** the granted users, every user whose group (`setup_users.group_id`) is granted, every user holding a granted role, and **developers/administrators always** (plus the `SUPERUSER_ROLE`, if set). An admin cannot lock themselves out.
- A user belongs to exactly one group today, so "group access" means users whose group is granted.
- Any one match is enough (role OR group OR user). Page/tab access for *core* pages by role is still Setup → Preferences → Page Access.

## Where it is stored

`setup_module_access (module_id, subject_type 'user'|'group', subject_id)` for users and groups, and `setup_module_access_roles (module_id, role_id → setup_roles)` for roles, both in core's database. A grant for a user or group that is later deleted is harmless: it can no longer match anyone.

Existing deployments: after pulling this change, run **Setup → Preferences → Database → Apply Schema** once to create the tables. Until then core logs one warning and treats every module as unrestricted — nothing breaks.

## Enforcement

Both come from `App_backend/src/core/services/moduleAccessService.js`:

1. **The module's API** — `moduleLoader.js` mounts an access gate in front of every module's router. An unrestricted module passes straight through (its own public routes still work). A restricted module requires a login and answers `404` to anyone not granted.
2. **The UI** — `GET /api/modules` is filtered per caller (it accepts an optional token and never answers 401; logged out, it returns the full list as before). The frontend builds the sidebar, Dashboard tabs and routes from that one list, so a hidden module vanishes everywhere. The list is re-fetched on login/logout.

A Dashboard tab remembered from an earlier visit, or requested with `?tab=`, that the user can no longer see quietly falls back to their first tab.

## What a module must do

Nothing. The access check happens in core, before the module's router. A module should **not** render its own "no access" page for this: a user without access never reaches it. (A module may still do its own finer-grained checks inside, with `req.user` and `checkRole`, exactly as before.)

## Admin API (developer/administrator only)

| Route | Purpose |
|---|---|
| `GET /api/modules-management/access-summary` | `{ <moduleId>: { users, groups, roles } }` (counts) for every module with grants |
| `GET /api/modules-management/:id/access` | Currently granted `users` / `groups` / `roles` for a module, plus `allRoles` (every role) |
| `PUT /api/modules-management/:id/access` | Body `{ userIds, groupIds, roleIds }`; replaces the grants (all empty = open to everyone) |

Removing a module deletes its grants.

## Limits

- The developer "view as role/user" mode in the sidebar does not simulate module access.
- Changing grants takes effect on the user's next page load or login (the module list is fetched then); the API gate applies immediately.
