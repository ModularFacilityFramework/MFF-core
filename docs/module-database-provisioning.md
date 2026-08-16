# Module Database Provisioning

Every installed module gets its own dedicated MariaDB database and MariaDB user, provisioned automatically by the Install/Update buttons on Preferences → Modules. A module's data is never stored in core's own database, and never shared with any other module's database — one module's schema, bug, or bad update can't touch core's data or another module's data.

This is separate from core's own database setup (`App_backend/install/setup-database.js`, see `docs/configuration.md`). That creates core's one database, once, interactively, via `sudo`. This document covers the account that lets the *running backend* provision a *new* database per module, non-interactively, from a button click.

## One-time setup

Before the Modules page can install anything, create a dedicated MariaDB account for provisioning. Do this once per deployment (dev sandbox and production separately), via `sudo mysql`:

```sql
CREATE USER 'mff_provisioner'@'127.0.0.1' IDENTIFIED BY '<generate one: openssl rand -base64 24>';
GRANT CREATE ON `mff\_module\_%`.* TO 'mff_provisioner'@'127.0.0.1';
GRANT ALL PRIVILEGES ON `mff\_module\_%`.* TO 'mff_provisioner'@'127.0.0.1' WITH GRANT OPTION;
GRANT CREATE USER ON *.* TO 'mff_provisioner'@'127.0.0.1';
FLUSH PRIVILEGES;
```

Replace `127.0.0.1` with whatever `DB_HOST` in `App_backend/.env` actually is, on both lines — the grant's host must match the address the backend connects *from*, same as core's own `DB_USER` grant.

The escaped underscores (`\_`) matter — unescaped, `_` is a single-character SQL wildcard, so `mff_module_%` unescaped could also match unrelated names. Escaped, this account's `CREATE`/`GRANT` privileges are structurally confined to databases named `mff_module_*` — it cannot create, drop, read, or write to core's own database or any other database already on the server (including any unrelated databases this MariaDB server might also host).

The one exception is `CREATE USER ON *.*` — MariaDB has no way to scope `CREATE USER` by username pattern, so this grant is global. It lets this account create/alter/drop *any* MariaDB user, not just `mff_module_*` ones. That's a real, unavoidable trade-off of this approach, not an oversight — worth knowing before deciding this account's password deserves the same handling as any other production secret.

Confirm the server is MariaDB ≥ 10.4.3 (`SELECT VERSION();`) before relying on this — see "Naming and length limits" below.

Then add the account's credentials to `App_backend/.env`:
```
DB_PROVISION_USER=mff_provisioner
DB_PROVISION_PASSWORD=<the password you generated above>
```
Leave both unset if you don't plan to install modules — Install/Update will return a clear error instead of a cryptic MariaDB failure.

## What Install and Update actually do

Both routes (`App_backend/src/core/setup/routes/modulesManagementRoutes.js`) call the same shared helper, `ensureModuleDatabase()` (`App_backend/src/core/services/moduleDatabaseProvisioner.js`), after their existing git step (`git clone` for Install, `git pull` for Update):

1. **Does the module already have a working `.env`** at `App_frontend/src/core/<id>/.env` (its own credentials, written the first time it was provisioned)?
   - **Yes** → back it up (`mysqldump`, gzipped, with a `.sha256` checksum, same pattern as `scripts/db_backup.sh`) to `backups/modules/<id>/<id>_<timestamp>.sql.gz`, then re-apply `backend/db/schema.sql` using the module's own existing credentials. Re-applying is non-destructive by construction — `CREATE TABLE IF NOT EXISTS` only ever adds genuinely new tables, it can never alter an existing one. The backup is a safety net if something ever goes wrong, not something this flow restores from automatically — nothing in the normal path destroys anything.
   - **No** → connect with the `DB_PROVISION_USER` admin account and check whether a database named `mff_module_<id>` already exists.
     - **Doesn't exist** → fresh provision: `CREATE DATABASE`, `CREATE USER ... IDENTIFIED BY '<random hex password>'`, `GRANT ALL PRIVILEGES` scoped to that one database, import `backend/db/schema.sql` as the new user, write `App_frontend/src/core/<id>/.env` with the new credentials (`MODULE_DB_HOST`/`MODULE_DB_USER`/`MODULE_DB_PASSWORD`/`MODULE_DB_NAME`).
     - **Already exists** (orphaned — see below) → refuse, with an error explaining why.

This is why Install can safely be retried via Update after a database-provisioning failure (see the error message it returns) — there's no re-clone needed, and the check-first logic is identical either way.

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
- **No module uninstall / database-drop flow.** Nothing removes a module's database automatically. Dropping one, if ever needed, is a manual admin action.
- **Update blocks the whole app while it runs.** `mysqldump`/schema-apply run synchronously in the request handler (same trade-off `git clone`/`git pull` already made) — for a module with a lot of data, this can take long enough to hit a reverse proxy's default timeout even though the backend keeps working to completion server-side. Prefer doing large-module updates during low-traffic windows.
