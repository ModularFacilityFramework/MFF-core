# pandda2inspect module configuration

**Legacy mechanism, pending migration — flagged, not silently endorsed.** Per `CLAUDE.md`'s "MFF architecture rules", the target is exactly one `.env` in the whole system (`App_backend/.env`, core's own) — no module, this one included, is meant to hold its own `.env` at all. **Core now provides the mechanism**: `coreApi.getModuleConfig()` (see `docs/MFF-Core_module-core-api.md`) hands this module its own values straight from `App_backend/.env`, namespaced `MODULE_PANDDA2INSPECT_<KEY>` (e.g. `MODULE_PANDDA2INSPECT_APP_URL`) — no argument needed, core binds it to this module's own id automatically. This module's own code (`backend/config/pandda2InspectConfig.js`) has not been updated to call it yet and still reads its own module-local `.env` below — migrating is this module's own work: rename each variable with the `MODULE_PANDDA2INSPECT_` prefix, add the values to `App_backend/.env` instead, and replace the `dotenv.parse()` call with `coreApi.getModuleConfig()`. Until that migration happens, this is what actually runs today:

This module's backend needs a few extra environment variables beyond the
`MODULE_DB_*` ones mff-core's install/update flow writes automatically (see
`docs/MFF-Core_module-core-api.md`'s database section). They go in the
**same** module-root `.env` file
(`<mff-core checkout>/App_frontend/src/core/pandda2inspect/.env`), added by
hand after install — `backend/config/pandda2InspectConfig.js` reads them
with the same `dotenv.parse` pattern as `backend/config/database.js`.

| Variable | Default | Purpose |
|---|---|---|
| `PANDDA2INSPECT_APP_URL` | *(none — required for the embedded-app tab to render)* | URL of the already-deployed embedded app. Opaque to this module — passed straight into an iframe `src`. |
| `PANDDA2INSPECT_APP_DIR` | *(none — required only for the Update action)* | Absolute local path, on the host this backend runs on, to the embedded app's existing git checkout. |
| `PANDDA2INSPECT_GITLAB_URL` | *(none — optional)* | Only needed if the checkout's own git remote/credentials aren't already enough for a plain `git pull` (e.g. a token-authenticated HTTPS remote). Paired with `PANDDA2INSPECT_GITLAB_TOKEN`. |
| `PANDDA2INSPECT_GITLAB_TOKEN` | *(none — optional)* | Used with `PANDDA2INSPECT_GITLAB_URL` to build an authenticated pull URL, passed as a single argv element to `git pull` — never interpolated into a shell string, never logged (redacted from the deploy log/response). |

## What this module does NOT do

- **Deploy the embedded app for the first time.** `PANDDA2INSPECT_APP_DIR`
  must already be an existing, working git checkout before the Update
  action is used — this module only runs `git pull` + a fixed build
  sequence against it, never the initial `git clone`.
- **Host or serve the embedded app itself.** `PANDDA2INSPECT_APP_URL` is
  wherever the admin has it reachable — a separate web server, a reverse
  proxy, anything. This module never reads or serves files out of
  `PANDDA2INSPECT_APP_DIR`; that directory exists purely so the Update
  action has somewhere to run `git pull`/build.

## `GET /config`

Any authenticated user. Returns `{ appUrl, deployEnabled }` —
`deployEnabled` is `true` only when `PANDDA2INSPECT_APP_DIR` is set. Never
returns `appDir`/`gitlabUrl`/`gitlabToken` themselves.

## `POST /deploy`

`developer`/`administrator` only. Runs, in order, in
`PANDDA2INSPECT_APP_DIR`: `git pull` (with an authenticated URL argument
only if `PANDDA2INSPECT_GITLAB_URL`/`_TOKEN` are set), `npm ci`, `npm run
build` — stopping at the first failing step. Every process is spawned via
`child_process.spawnSync` with a fixed argv array, **never** a shell
string; there is no admin-configurable command text (an earlier version
had one and was reverted — see git history — because a raw command string
handed to a shell is the same vulnerability class as a command-injection
bug this codebase's own security audit already found and fixed in
`emailService.js`'s `sendLocalMail`). Returns `{ success, output }`
(combined stdout/stderr from whichever step ran, token redacted). Every
attempt — success or failure — is logged to `pandda2inspect_deploy_log`
(who triggered it, success, output, when). `400` if
`PANDDA2INSPECT_APP_DIR` isn't set at all.

Note: triggering a rebuild from an HTTP route is a deliberate departure
from core's own convention (core only ever surfaces a rebuild/restart as a
copy-pasteable command an admin runs themselves — see
`docs/MFF-Core_module-database-provisioning.md` and
`modulesManagementRoutes.js`'s own header comment). This module's owner
made that call knowingly, for a fast remote-dev workflow — it is not a
pattern core was asked to endorse or that any other module should assume
is sanctioned.
