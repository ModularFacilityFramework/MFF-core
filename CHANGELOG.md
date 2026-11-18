# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog, and this project adheres to Semantic Versioning.

## [Unreleased]
### Added
- `module.manifest.json` `pages` entries accept an optional `"openByDefault": true`: a declared page with no grants is then usable by everyone who has access to the module (default stays `false` = developer/administrator only until an admin grants it, as since 0985976). Any grant on the page still switches it to grants-only. Additive; modules that do not set it behave exactly as before. Enforced by `coreApi.requirePage` and the per-user `pages` list of `GET /api/modules`.

### Fixed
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

