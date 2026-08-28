# What core actually gives a module (coreApi)

This is the exhaustive, current `coreApi` object a module receives — not a summary, the literal shape as it exists in code right now, on both the backend and the frontend. A module never imports core's own files directly; everything it can reach goes through this one object, handed to it once when its entry file registers itself.

## Backend — `App_backend/src/core/index.js`, passed to your `backendEntry`'s `register(coreApi)`

```js
{
    authenticateToken,                    // middleware - requires a valid access token
    authenticateTokenFromHeaderOrQuery,   // same, but also accepts ?token= (for <img>/<a> src, which can't send headers)
    checkRole,                            // checkRole(['administrator', ...]) - middleware factory
    pool,                                 // core's own MariaDB connection pool (see caveat below)
    listRoles,                            // () => Promise<string[]> - every role name that exists in this installation
    listUsers,                            // () => Promise<Array<{id, username, email, first_name, last_name, status, roles: string[]}>>
    apiBasePath,                          // e.g. "/mff-api" - the prefix your own routes are mounted under
    config: {
        apiBasePath, appName, bannerTitle, superuserRole, nodeEnv
    }
}
```

### Current user (backend)

There is no `getCurrentUser()` — you don't need one. Once a request has passed through `authenticateToken` (yours or core's, same middleware), Express already has it: `req.user = { id, username, roles }`. That *is* the current user, for that request. `listRoles`/`listUsers` below are for a different question — "what exists system-wide" — not "who is making this request."

### `listRoles()`

```js
const roles = await coreApi.listRoles(); // ['administrator', 'developer', 'facility_manager', 'facility_staff', 'facility_superuser', 'facility_user']
```
Reads `setup_roles` directly — the same table `checkRole` itself is ultimately backed by. This is the full, authoritative list, not derived from traffic or guessed.

### `listUsers()`

```js
const users = await coreApi.listUsers();
// [{ id, username, email, first_name, last_name, status, roles: ['administrator'] }, ...]
```
Deliberately simple — full list, no pagination/search/sort (that complexity lives only in `GET /users`, the admin UI's own endpoint, and isn't duplicated here). If a real need for paginated backend-side access ever comes up, this is the function to extend, not a new one to add.

### `pool` caveat

You get core's raw connection pool because some things (like the two functions above, before they existed) had no other way to be built. Prefer `listRoles()`/`listUsers()`/`checkRole()` over querying `setup_users`/`setup_roles` directly yourself — core's own schema can change; these three functions are the stable contract, raw SQL against core's tables isn't.

## Frontend — `App_frontend/src/core/App.js`, passed to `loadModules(coreApi)`

```js
{
    api, apiGet, apiPost, apiPut, apiDelete,   // the same authenticated axios client core's own pages use
    buildFileUrl, buildPublicAssetUrl,         // URL builders for private/public uploaded files
    useAuth,                                   // hook - call it yourself, inside your own component
    useRoles,                                  // hook - call it yourself, inside your own component
    registerDashboardTab, registerMenuPage,    // the two extension points (see main README/CLAUDE.md)
    getAllRoles,                               // () => Promise<string[]>
    getAllUsers                                // (params) => Promise<{success, items, total, page, pages, limit}>
}
```

### Current user (frontend)

```js
function MyModuleComponent() {
  const { userData } = coreApi.useAuth();
  // userData.user = { id, username, email, ... }, userData.roles = [...]
}
```
`useAuth()` is already in the bundle above — call it inside your own component (hooks can only run in component/hook context, so it can't be pre-resolved for you). No separate `getCurrentUser()` exists on purpose — this already is that.

### `getAllRoles()`

```js
const roles = await coreApi.getAllRoles(); // string[]
```
Thin wrapper over `GET /files/available-roles` (the endpoint's own path, kept as-is — not worth an unrelated rename/migration just for this). You could call `coreApi.apiGet('/files/available-roles')` yourself; this just saves you from needing to know that specific URL.

### `getAllUsers(params)`

```js
const { items, total } = await coreApi.getAllUsers({ search: 'smith', sortBy: 'username' });
```
Thin, full pass-through to `GET /users` — same admin-only role gate, same pagination/search/sort query params that endpoint already supports (`page`, `limit`, `sortBy`, `sortDir`, `search`). It is **not** a new capability — a module could already reach this exact endpoint via `coreApi.apiGet('/users', { params })`; this is purely a named, documented shortcut. It inherits whatever the *current* logged-in user is actually allowed to see — a non-administrator calling this gets the same 403 core's own UI would get.

## Why nothing here is duplicated

`listRoles`/`getAllRoles` are two different functions (backend vs. frontend) but both ultimately resolve to the exact same query (`SELECT role FROM setup_roles`) via `App_backend/src/core/services/rolesService.js` — the backend one calls it directly, the frontend one calls the one HTTP endpoint that also calls it. There is exactly one place this query is written, `GET /files/available-roles` and `coreApi.listRoles()` both use it — this was true before this feature existed for `/files/available-roles`, and stays true now.
