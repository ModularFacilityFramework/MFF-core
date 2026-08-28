# Module Database Provisioning

Every installed module gets its own dedicated MariaDB database and MariaDB user, provisioned automatically by the Install/Update buttons on Preferences → Modules. A module's data is never stored in core's own database, and never shared with any other module's database — one module's schema, bug, or bad update can't touch core's data or another module's data.

This is separate from core's own database setup (`App_backend/install/setup-database.js`, see `docs/MFF-Core_configuration.md`). That creates core's one database, once, interactively, via `sudo`. This document covers the account that lets the *running backend* provision a *new* database per module, non-interactively, from a button click.

## One-time setup

Before the Modules page can install anything, create a dedicated MariaDB account for provisioning. Do this once per deployment (dev sandbox and production separately), via `sudo mysql`:

```sql
CREATE USER 'mff_provisioner'@'127.0.0.1' IDENTIFIED BY '<generate one: openssl rand -base64 24>';
GRANT CREATE ON `mff\_module\_%`.* TO 'mff_provisioner'@'127.0.0.1';
GRANT ALL PRIVILEGES ON `mff\_module\_%`.* TO 'mff_provisioner'@'127.0.0.1' WITH GRANT OPTION;
GRANT CREATE USER ON *.* TO 'mff_provisioner'@'127.0.0.1';
```

Replace `127.0.0.1` with whatever `DB_HOST` in `App_backend/.env` actually is, on every line — the grant's host must match the address the backend connects *from*, same as core's own `DB_USER` grant.

The escaped underscores (`\_`) matter — unescaped, `_` is a single-character SQL wildcard, so `mff_module_%` unescaped could also match unrelated names. Escaped, this account's `CREATE`/`GRANT` privileges are structurally confined to databases named `mff_module_*` — it cannot create, drop, read, or write to core's own database or any other database already on the server (including any unrelated databases this MariaDB server might also host).

The one exception is `CREATE USER ON *.*` — MariaDB has no way to scope `CREATE USER` by username pattern, so this grant is global. It lets this account create/alter/drop *any* MariaDB user, not just `mff_module_*` ones. That's a real, unavoidable trade-off of this approach, not an oversight — worth knowing before deciding this account's password deserves the same handling as any other production secret.

### The wildcard `WITH GRANT OPTION` above does not actually work for granting to a new module's user

Confirmed live, twice, on MariaDB 11.8.6: when `provisionFresh()` (`moduleDatabaseProvisioner.js`) tries to `GRANT ALL PRIVILEGES ON <literal db>.* TO '<new module user>'@'<host>'`, it fails with `Access denied ... to database`, even though the wildcard grant above already has `WITH GRANT OPTION`. `CREATE DATABASE` and ordinary privilege checks respect the wildcard correctly — only the "is this account authorized to re-grant to someone else" check does not. A previously-documented fix here (adding a bare `GRANT GRANT OPTION ON *.*`) was tried and **does not work either** — MariaDB merges it into whatever privileges the account already holds at the exact global (`*.*`) level, which is only `CREATE USER`, not the wildcard-scoped database privileges (a separate row entirely). It does not make wildcard-scoped grants re-grantable.

**The only thing that has actually worked is an explicit, literal (non-wildcard) grant per module database**, run once by an admin via `sudo mysql` — this needs to happen once for every module id before its very first successful Install/Update, in addition to the one-time setup above:

```sql
GRANT ALL PRIVILEGES ON `mff_module_<id>`.* TO 'mff_provisioner'@'<host>' WITH GRANT OPTION;
```

A convenient way to close this out for every module currently known: run this once for every `id` already in `App_backend/src/core/config/modulesRegistry.json`. A genuinely new module added to the registry later still needs its own one-off line the first time it's installed — Install's error message on failure points back to this section.

Confirm the server is MariaDB ≥ 10.4.3 (`SELECT VERSION();`) before relying on this — see "Naming and length limits" below.

Then add the account's credentials to `App_backend/.env`:
```
DB_PROVISION_USER=mff_provisioner
DB_PROVISION_PASSWORD=<the password you generated above>
```
Leave both unset if you don't plan to install modules — Install/Update will return a clear error instead of a cryptic MariaDB failure.

## What Install and Update actually do

`App_frontend/src/core/<id>/` is the module's **one and only checkout** — Install's `git clone` writes it there once, and every later Update is a plain `git pull` in that same directory, never a re-clone. There is no separate build/deploy copy anywhere else: this is the exact tree CRA compiles the frontend half from and the exact tree the backend `require()`s the backend half from directly (see `moduleLoader.js`'s own file-header comment for why there's deliberately no second copy).

Both routes (`App_backend/src/core/setup/routes/modulesManagementRoutes.js`) call the same shared helper, `ensureModuleDatabase()` (`App_backend/src/core/services/moduleDatabaseProvisioner.js`), after their existing git step (`git clone` for Install, `git pull` for Update):

1. **Does the module already have a working `.env`** at `App_frontend/src/core/<id>/.env` (its own credentials, written the first time it was provisioned)?
   - **Yes** → back it up (`mysqldump`, gzipped, with a `.sha256` checksum, same pattern as `scripts/db_backup.sh`) to `backups/modules/<id>/<id>_<timestamp>.sql.gz`, then re-apply `backend/db/schema.sql` using the module's own existing credentials. Re-applying is non-destructive by construction — `CREATE TABLE IF NOT EXISTS` only ever adds genuinely new tables, it can never alter an existing one. The backup is a safety net if something ever goes wrong, not something this flow restores from automatically — nothing in the normal path destroys anything.
   - **No** → connect with the `DB_PROVISION_USER` admin account and check whether a database named `mff_module_<id>` already exists.
     - **Doesn't exist** → fresh provision: `CREATE DATABASE`, `CREATE USER ... IDENTIFIED BY '<random hex password>'`, `GRANT ALL PRIVILEGES` scoped to that one database, import `backend/db/schema.sql` as the new user, write `App_frontend/src/core/<id>/.env` with the new credentials (`MODULE_DB_HOST`/`MODULE_DB_USER`/`MODULE_DB_PASSWORD`/`MODULE_DB_NAME`).
     - **Already exists** (orphaned — see below) → refuse, with an error explaining why.

This is why Install can safely be retried via Update after a database-provisioning failure (see the error message it returns) — there's no re-clone needed, and the check-first logic is identical either way.

## What Reset does

`POST /modules-management/:id/reset` (same routes file, `resetModuleDatabase()` in `moduleDatabaseProvisioner.js`) recovers a module that's stuck partway through Install — cloned, but `npm install` or database provisioning then failed, leaving a folder (and sometimes a half-provisioned database) behind with nothing registered for it. It's only offered in the UI for a module in exactly that state (`alreadyCloned` but not in `/api/modules`) — refused outright (409) for a currently active, registered module, since that's what Remove (below) is for instead.

1. **Does the module have a working `.env`?** Yes → back it up the same way Update does, then continue. No (orphaned, or never got that far) → nothing to back up, continue anyway.
2. `DROP DATABASE IF EXISTS` / `DROP USER IF EXISTS` via the `DB_PROVISION_USER` admin account — safe no-ops if either never existed.
3. Delete the module's cloned folder entirely.

The module id is now fully back to "never installed" — a plain Install works cleanly afterward, no special-cased recovery path needed. If a backup was made, it's offered as a download from the same response; nothing is deleted from `backups/modules/<id>/` automatically (same as Update's own backups — see "Backup retention" below).

## What Remove does

`POST /modules-management/:id/remove` is the mirror image of Reset: it only ever acts on a module that IS currently active/registered (404 otherwise), and is the actual uninstall flow. Same three steps as Reset — back up the database if reachable, `DROP DATABASE`/`DROP USER IF EXISTS`, delete the cloned folder — reusing `resetModuleDatabase()` directly. Same backup-download response shape as Reset. Doesn't restart the backend or rebuild the frontend itself (same reasoning as every other route here): the module stays mounted and its dashboard tab/page stays visible in the currently-running process and built frontend bundle until an admin does both of those themselves. Once removed, the module id reappears under "Available to install", same as one that was never installed at all.

## Naming and length limits

Database and username are both derived as `mff_module_<id>`. Module ids are already required to be short/lowercase (`^[a-z][a-z0-9_]*$`), but MariaDB usernames were capped at 32 characters before version 10.4.3 (and 16 before that, in older MySQL). The provisioner rejects any module id that would push the derived name past 32 characters total, rather than let MariaDB fail unpredictably later — if you hit this, the module needs a shorter `id` in its `module.manifest.json`.

## Backup retention

`backups/modules/<id>/` is **not** pruned by anything — unlike `scripts/db_backup.sh`'s own scheduled backups (which respect `RETENTION_DAYS`), these are one-shot snapshots taken immediately before an Update, and they accumulate indefinitely. Clean them up manually if disk space matters, or extend `scripts/db_backup.sh`'s retention logic to cover this directory if it becomes worth automating.

## Manual recovery: orphaned module database

This happens if a module's database was provisioned successfully, but its `.env` was later lost — most likely from manually deleting `App_frontend/src/core/<id>/` without first dropping its database, or from disk/backup issues that took the `.env` but not the database.

The provisioning account deliberately has no `SELECT` privilege anywhere (see above) — it cannot read the orphaned database's data, so it cannot back it up before resetting its user's password. Rather than silently generate a new password that won't match the surviving database (leaving the module unable to connect, with no error until first use), `ensureModuleDatabase()` detects this state and fails loudly instead.

To recover manually:
1. Connect with full admin access (not the provisioning account) and inspect `mff_module_<id>` to confirm what's actually there.
2. Back it up yourself: `mysqldump -h <host> -u root -p mff_module_<id> | gzip > recovery.sql.gz`.
3. Decide: reset the existing user's password (`ALTER USER 'mff_module_<id>'@'<host>' IDENTIFIED BY '<new password>'`) and hand-write `App_frontend/src/core/<id>/.env` with those exact values, **or** drop the database/user entirely and let Install/Update provision it fresh (losing the module's data — only do this if the backup in step 2 is not actually needed, or has already been restored elsewhere).

## Not built (deliberately out of scope)

- **No real migration system.** Updating a module's schema only ever adds new tables (`IF NOT EXISTS`) — the same limitation core's own `schema.sql` already has. A column added to an existing table, or any other structural change to an already-installed module's data, needs a manual `ALTER TABLE` by an admin.
- **Update blocks the whole app while it runs.** `mysqldump`/schema-apply run synchronously in the request handler (same trade-off `git clone`/`git pull` already made) — for a module with a lot of data, this can take long enough to hit a reverse proxy's default timeout even though the backend keeps working to completion server-side. Prefer doing large-module updates during low-traffic windows.
