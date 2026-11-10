# Predetermined deployment mode

A second, install-time-only deployment flavor, alongside the normal **standard** mode every deployment runs in by default. It exists for one purpose: running a small user-interaction study on one module with a handful of known, pre-vetted testers, where self-registration and mandatory MFA are pure friction and there's no real security concern — only interaction data is being collected, not facility operations or real user data.

**This is always a completely separate, standalone deployment** — its own install, own database, own server. It is never a mode switch applied to an existing production instance, and the two modes are not interchangeable on a running deployment — see "Switching modes" below.

## What actually differs from standard mode

Exactly two behavioral differences. Nothing else in core changes.

| Route | Standard mode | Predetermined mode |
|---|---|---|
| `POST /auth/register-smtp` | normal self-registration | `403`, disabled |
| `POST /auth/register-mail` | normal self-registration | `403`, disabled |
| `GET /api/config` | no `deploymentMode` field before this change | `deploymentMode: "standard"` \| `"predetermined"` |
| `POST /auth/login` | `totp_enabled` users get an MFA challenge | unchanged route/logic — predetermined users simply have `totp_enabled=0`, so this path already never triggers for them |
| *(frontend only, no route)* `/register` page, `ProtectedRoute`'s forced-MFA screen | reachable / enforced | hidden / skipped |

Two install-only CLI entry points also exist for this mode — commands, not HTTP routes, since neither is reachable over the network:
- `install/setup-database.js` — reads `DEPLOYMENT_MODE` from `.env` and records it once (see "Switching modes" below).
- `install/generate-predetermined-users.js` — bulk-creates the tester roster (see below).

Everything else — roles, groups, preferences, files, modules, tickets, page access, the self-service "🔒 Security" MFA section a user could still optionally enable for themselves — is completely untouched.

## Setup sequence

1. Set `DEPLOYMENT_MODE=predetermined` in `App_backend/.env` **before** running the database setup (see `.env.example`).
2. Run `install/setup-database.js` as usual — this creates the database, imports `schema.sql`, and records the mode once in `core_deployment_mode`.
3. Run `install/create-admin-user.js` as usual to create the real administrator account — this script is entirely unaffected by deployment mode; it's how you (the person running the study) log in to actually administer this deployment.
4. Run the tester roster generator:
   ```
   node install/generate-predetermined-users.js --count 120 --role facility_user
   ```
   `--count` is required (no baked-in default — 120 is just an example). `--role` is optional, defaults to `facility_user`, and must already exist in `setup_roles`.
5. Distribute the output — see "Distributing to testers" below.
6. Once distribution is done, **delete `App_backend/install/predetermined-users-output/`** from the server. It's already gitignored, but the files themselves are real plaintext credentials sitting on disk until removed.

## The tester roster

Each account is fully independent: its own username (`tester001`, `tester002`, ...), its own randomly-generated 12-character password (an alphabet that excludes visually-ambiguous characters — `0/O`, `1/l/I` — since a password might occasionally need to be typed by hand if a QR scan fails), created directly as `status: 'active'` (no approval step — these are pre-vetted testers, not self-registrants) with `totp_enabled` left at its schema default of `0`.

`install/predetermined-users-output/` contains:
- One `<username>.png` QR code per account, encoding plain text: the deployment's login link (`Login: ${FRONTEND_URL}/login`, same URL every other email in the app links to) followed by `Username: ...` / `Password: ...` — scan it with any generic QR reader, no companion app or magic link involved. A tester scans it, opens the login link (most camera apps recognize the bare URL on its own line and offer to open it), and types the username/password shown right below it — there is no auto-login/one-click token, the account is a real username+password login like any other.
- A single `credentials.csv` (username, password, role) as an admin-facing backup record, appended to (not overwritten) on every run. The login link itself isn't repeated per row here since it's the same for every account — it's logged once to the console when the script runs, and only written into the QR codes.

**`FRONTEND_URL` must be set in `.env` before running this script — it refuses to run at all otherwise.** The whole point of this script is a QR code that actually gets a tester to the login page, not just credentials to type somewhere else, so there's no "generate anyway without the link" fallback. It's the same variable every other part of the app already uses to build links in emails (`App_backend/src/core/utils/emailLinks.js`).

The generator is safe to re-run later to add a further batch — it auto-detects the highest existing `tester###` username and continues numbering from there, so a second run never collides with or overwrites the first.

**The generator refuses to run at all unless the database it's pointed at is actually recorded as `predetermined`** — this is what stops 120 fake test accounts from ever landing in a real production database by accident.

## Distributing to testers

The output only ever exists on disk on whatever server you ran `install/generate-predetermined-users.js` on, under `App_backend/install/predetermined-users-output/`. Nothing in core uploads it, emails it, or shows it in the app anywhere — getting it to the actual testers is entirely on you, same as any other file on that server. There is no mechanism in this app for it to do that part for you.

In practice:
1. Copy that whole directory off the server to your own machine, e.g. `scp -r user@server:/path/to/App_backend/install/predetermined-users-output ./` (or `sftp`/whatever file transfer you already use to reach that server).
2. Match each tester to their `<username>.png` — `credentials.csv` has the same username/password/role in one file if you'd rather read it as a table than open 120 images.
3. Send each tester their own QR code (and only their own — one PNG per account) by whichever channel you'd use to reach them normally: email it as an attachment, print it and hand it over, message it directly. Nothing about this app's design assumes email specifically; the PNG is a self-contained image.
4. Once every tester has theirs, delete the directory from the server (step 6 above) — it's unencrypted plaintext passwords sitting on disk until you do.

## Switching modes

There is no runtime toggle, and this is enforced in code, not just documented. `install/setup-database.js` writes the chosen mode into a single-row `core_deployment_mode` table, once. At every backend startup, before the port opens, `index.js` checks `DEPLOYMENT_MODE` in `.env` against that row:

- **Row missing** (every deployment that predates this feature, including current production, the moment `schema.sql`'s `CREATE TABLE IF NOT EXISTS` is picked up) — self-heals: records `'standard'` once, logs that it did, continues. Zero action required, zero behavior change, on every such deployment.
- **Row present but disagrees with `.env`** — fatal error, refuses to start.
- **Row present and agrees** — starts normally.

So actually changing a deployment's mode means wiping its database and reinstalling from scratch — editing `.env` and restarting an existing deployment will only make it refuse to start.
