# pandda2inspect module configuration

All of this module's config — database credentials included, no
exceptions, no separate mechanism — comes from one call,
`coreApi.getModuleConfig()` (see `docs/MFF-Core_module-core-api.md` and
`docs/MFF-Core_env-policy.md`), reading core's one `App_backend/.env`,
namespaced `MODULE_PANDDA2INSPECT_<KEY>`. `backend/config/database.js`
and `backend/config/pandda2InspectConfig.js` both call it the same way;
neither reads a file of its own. `DB_HOST`/`DB_USER`/`DB_PASSWORD`/`DB_NAME`
come back from the exact same object as `APP_DIR`/`GITLAB_URL`/`GITLAB_TOKEN`
— core's provisioner writes the database ones automatically on Install
(every module gets its own database, unconditionally, nothing to declare
for that part); the other keys are this module's own, declared in
`module.manifest.json`'s `config` array (see
`docs/MFF-Core_module-manifest.md`) so Install/Update names any
still-unset required value directly in its response instead of the
module silently not working. An admin still has to add the actual value
to `App_backend/.env` themselves for anything not database-provisioned or
core-generatable, and restart core's own backend for this deployment for
it to take effect (the same restart already shown after any
Install/Update).

## The embedded app is served by this module itself, not an external URL

This module serves the embedded app's own build directly
(`backend/index.js`, `express.static()` mounted at `/app` under this
module's own route prefix) — every user's browser loads the same static
bundle from there, the same way any client-side web app (including
mff-core's own frontend) already works. There is **no**
`MODULE_PANDDA2INSPECT_APP_URL` — the frontend computes the iframe `src`
itself (`frontend/components/PanddaInspectTab.js`), off the module's own
already-known API base and id.

| Variable | Default | Purpose |
|---|---|---|
| `MODULE_PANDDA2INSPECT_APP_DIR` | *(none — required for the embedded-app tab and the Update action)* | Absolute local path, on the host this backend runs on, to the embedded app's existing git checkout. Doubles as: where `POST /deploy` runs `git pull`/build, and what `backend/index.js` serves `<APP_DIR>/dist` from at `/app`. |
| `MODULE_PANDDA2INSPECT_GITLAB_URL` | *(none — optional)* | Only needed if the checkout's own git remote/credentials aren't already enough for a plain `git pull` (e.g. a token-authenticated HTTPS remote). Paired with `MODULE_PANDDA2INSPECT_GITLAB_TOKEN`. |
| `MODULE_PANDDA2INSPECT_GITLAB_TOKEN` | *(none — optional)* | Used with `MODULE_PANDDA2INSPECT_GITLAB_URL` to build an authenticated pull URL, passed as a single argv element to `git pull` — never interpolated into a shell string, never logged (redacted from the deploy log/response). |

## What this module does NOT do

- **Deploy the embedded app for the first time.** `MODULE_PANDDA2INSPECT_APP_DIR`
  must already be an existing, working git checkout before the Update
  action is used — this module only runs `git pull` + a fixed build
  sequence against it, never the initial `git clone`.

## `GET /config`

Any authenticated user. Returns `{ deployEnabled }` —
`true` only when `MODULE_PANDDA2INSPECT_APP_DIR` is set (and therefore
`/app` is actually mounted and serving something).

## `POST /deploy`

`developer`/`administrator` only. Runs, in order, in
`MODULE_PANDDA2INSPECT_APP_DIR`: `git pull` (with an authenticated URL
argument only if `MODULE_PANDDA2INSPECT_GITLAB_URL`/`_TOKEN` are set),
`npm ci`, `node_modules/.bin/tsc -b`, `node_modules/.bin/vite build
--base=<computed>` — stopping at the first failing step. The `--base`
value is computed fresh each run as `coreApi.apiBasePath + mountPath +
'/app/'`, so the same build self-corrects for whatever this deployment's
actual `API_BASE_PATH` is — it's baked into the built JS/CSS/asset URLs
by Vite, and has to exactly match where `backend/index.js` actually
serves the result from. `tsc`/`vite` run as two explicit steps (not
`npm run build`, a compound `tsc -b && vite build` script) specifically
so `--base` only ever reaches `vite`, never `tsc`.

Every process is spawned via `child_process.spawnSync` with a fixed argv
array, **never** a shell string; there is no admin-configurable command
text (an earlier version had one and was reverted — see git history —
because a raw command string handed to a shell is the same vulnerability
class as a command-injection bug this codebase's own security audit
already found and fixed in `emailService.js`'s `sendLocalMail`).
`spawnSync` also strips `NODE_ENV` from the spawned processes' environment
— inheriting `NODE_ENV=production` from core's own `App_backend/.env`
made `npm ci` silently skip `devDependencies` (confirmed live: broke the
embedded app's own `typescript`/`vite` install, `tsc: not found`).

Returns `{ success, output }` (combined stdout/stderr from whichever step
ran, token redacted). Every attempt — success or failure — is logged to
`pandda2inspect_deploy_log` (who triggered it, success, output, when).
`400` if `MODULE_PANDDA2INSPECT_APP_DIR` isn't set at all.

Note: triggering a rebuild from an HTTP route is a deliberate departure
from core's own convention (core only ever surfaces a rebuild/restart as a
copy-pasteable command an admin runs themselves — see
`docs/MFF-Core_module-database-provisioning.md` and
`modulesManagementRoutes.js`'s own header comment). This module's owner
made that call knowingly, for a fast remote-dev workflow — it is not a
pattern core was asked to endorse or that any other module should assume
is sanctioned.
