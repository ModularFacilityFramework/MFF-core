# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog, and this project adheres to Semantic Versioning.

## [Unreleased]
### Added
- `module.manifest.json` `pages` entries accept an optional `"openByDefault": true`: a declared page with no grants is then usable by everyone who has access to the module (default stays `false` = developer/administrator only until an admin grants it, as since 0985976). Any grant on the page still switches it to grants-only. Additive; modules that do not set it behave exactly as before. Enforced by `coreApi.requirePage` and the per-user `pages` list of `GET /api/modules`.
- **Shared drill-down pie** for core and every module: one component, `components/charts/DrillDownPie.js` (plain SVG, no chart library), handed to modules as `coreApi.DrillDownPie` (frontend) together with `coreApi.fetchSlices(api, url, params)` and `coreApi.normalizeSlices`. Data is `{ key, name, value, color?, children? }` per slice, from a static `data` array or one `loadData(path)` function; supports drill-down (children or loader), linked mode (`selectedKey`/`onSelect`, one pie filtering another), Reset, breadcrumb, tooltips, legend, loading/empty/error states, CSS-variable theming. Backend counterpart: `coreApi.toChartSlices(rows, {key,name,value,unknownName})` and `coreApi.chartResponse(rows, map)` turn any SQL result into the `{ success, data: [{key,name,value}] }` shape the component reads. Additive; no existing `coreApi` function changed.
- Users & Groups -> new "Statistics" tab: "Groups Distribution" (members per group, `GET /reports/groups-distribution`) and "Job Roles Distribution" (active users by job position, `GET /reports/job-roles-distribution?groupId=`; clicking a group slice filters it, `groupId=0` = users with no group). Both for facility_staff, facility_manager, administrator, developer.
- Job position per user: lookup table `setup_job_positions` (PhD student, Master student, PI, Staff, Postdoc, Senior Postdoc, RA, SRA, Technician, SO, SSO, Other - the previous app's values) and `setup_users.job_position_id` (FK, `ON DELETE SET NULL`), set from a "Job position" select in the Users edit form (`PUT /users/:id` accepts `job_position_id`, `GET /users` returns `job_position_id` and `job_position`, `GET /users/job-positions` lists them). A deployment that predates this gets the table, the seed rows and the column at startup (idempotent) - no manual Apply Schema.

### Fixed
- Module Install/Update no longer needs `node install/setup-provisioner.js` on the server. The new `provisionerService.js` checks the module-database provisioner (`DB_PROVISION_USER`) before every Install, Update, Reset and Apply Schema and repairs it from inside the app with the app's own database account: it grants the provisioner the one missing `EXECUTE` on `mff_provisioning.grant_module_db` (the exact failure "provisioner has not been set up yet (or cannot execute its grant procedure)"), creates the grant procedure only if it does not exist anywhere (an existing, shared one is never redefined), and generates a deployment-distinct provisioner account into `App_backend/.env` when none is configured (an existing account with another password is left untouched, with a clear error). If the app account cannot re-grant, the single `CALL` is made by the app account instead. `install/setup-provisioner.js` still works and now shares the same procedure SQL. Install creates the database and user and writes `MODULE_<ID>_DB_*`; Update backs up, adds new tables and columns, never drops data.
- View-as follow-ups: (1) error text never prints "undefined" any more - the API client gives every error body a `message` (copied from `error` when only that was sent) and one shared `errorMessage()` builds what screens show; (2) a persistent orange "Viewing as ... - read-only - Reset view" bar on every page (and a tab-title prefix) while previewing, stating it lasts for this tab only - the preview token lives in memory, so a reload or a new tab always returns to the developer's own view; (3) a write while previewing is refused in the browser with that clear message instead of a server round trip, and developer/administrator tooling (`/modules-management`, `/database-management`, `/predetermined-testers`: module install/update/sync/access, database tools) keeps running as the developer's real token during a preview, since it is not part of what the viewed person sees.
- Developer "View as role / View as user" only changed the sidebar and the page-access map in the browser; the backend kept answering as the developer, so `/api/modules`, a module's gate and `requirePage`, and every other call showed a developer's view. It now works on the server: `POST /auth/view-as` (real developers only) mints a short-lived access token with a `viewAs` claim, the app sends it in place of the developer's own token for the whole preview, and `middleware/auth.js` turns it into the chosen user's identity (or the developer holding only the chosen role, ignoring grants made to the developer personally). Every check downstream - module list and per-module `pages`, `moduleAccessGate`, `requirePage`, `checkRole`, page access, and a token forwarded by `coreApi.callModule` - therefore answers exactly as after that user's real login. A view-as identity is read-only (non-GET requests get 403). `useAuth().userData` is the viewed identity while previewing (`realUserData` is the real one). Additive: no `coreApi` function changed.
- Setup → Preferences → Access: a declared page with no grants was shown as "Everyone with module access" although the backend keeps it developer/administrator-only; the list and the editor now say so (and say "everyone" only for an `openByDefault` page).

## [1.0.0] - 2025-11-12
### Added
- Comprehensive API documentation at `docs/MFF-Core_api.md`.
- Database schema and relationships at `docs/MFF-Core_db-schema.md`.
- User guide at `docs/MFF-Core_user-guide.md`.
- Administrator guide at `docs/MFF-Core_admin-guide.md`.
- Troubleshooting guide at `docs/MFF-Core_troubleshooting.md`.
- Release process documentation at `docs/MFF-Core_release-process.md`.
- Semantic versioning tooling via `standard-version` in frontend and backend.

### Changed
- Marked Tasks 20–22 as completed in `docs/MFF-Core_tasks.md`.
- Added JSDoc headers in key backend middleware and frontend API client.

### Fixed
- Ensured docs and READMEs point to the correct modular backend entry and API base path.

