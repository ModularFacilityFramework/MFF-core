-- MFF-core canonical database schema.
-- One database. Every table is prefixed by the domain that owns it: core_ or
-- setup_. A module prefixes its own tables with its module ID (e.g. chem_,
-- slurm_) and ships its own setup script.
-- No migrations — this file is the single source of truth. Changing it means
-- editing this file directly, not adding an incremental migration on top.

-- ── setup domain: users, roles, groups ──────────────────────────────────────

CREATE TABLE IF NOT EXISTS setup_roles (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  role VARCHAR(50) NOT NULL,
  description VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_role (role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_groups (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  group_name VARCHAR(255) NOT NULL,
  pi_name VARCHAR(255) NULL,
  pi_email VARCHAR(255) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  archived_at TIMESTAMP NULL DEFAULT NULL,
  UNIQUE KEY uq_group_name (group_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Equipment groups: a second kind of group, one piece of equipment each, with any number of members per person
-- (services/equipmentGroupsService.js). Separate from setup_groups on purpose. equipment_id is the item in the module
-- 'lab' (in its own database, so no foreign key) and equipment_name a copy of its name.
CREATE TABLE IF NOT EXISTS setup_equipment_groups (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  equipment_id BIGINT NULL,
  equipment_name VARCHAR(255) NULL,
  booking_needed TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  archived_at TIMESTAMP NULL DEFAULT NULL,
  UNIQUE KEY uq_equipment_group_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The one list of rooms (services/roomsService.js): a module keeps a room's id and asks core for its name. Renamed, never deleted.
CREATE TABLE IF NOT EXISTS core_rooms (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_core_room_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A user's job position (PhD student, Postdoc, ...): a lookup table + FK, the same clean pattern as roles. Seeded
-- below; an admin can add rows. (An ENUM could never be extended later - the schema sync only adds columns.)
CREATE TABLE IF NOT EXISTS setup_job_positions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_job_position (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_users (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(50) NOT NULL,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  email VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  university VARCHAR(255) NULL,
  company VARCHAR(255) NULL,
  faculty VARCHAR(255) NULL,
  institute VARCHAR(255) NULL,
  building VARCHAR(255) NULL,
  room VARCHAR(50) NULL,
  phone_number VARCHAR(50) NULL,
  profile_link VARCHAR(255) NULL,
  photo_link VARCHAR(255) NULL,
  linkedin_link VARCHAR(255) NULL,
  group_website VARCHAR(255) NULL,
  status ENUM('active','inactive') DEFAULT 'inactive',
  -- 'standard' can log in; 'no_login' is a contact/record that never logs in. Independent of status.
  account_type ENUM('standard','no_login') NOT NULL DEFAULT 'standard',
  -- 1 only for a self-registration awaiting approval (inactive no longer means pending)
  registration_pending TINYINT(1) NOT NULL DEFAULT 0,
  notes TEXT NULL,
  group_id BIGINT NULL,
  job_position_id BIGINT NULL,
  totp_secret VARCHAR(255) NULL,
  totp_enabled TINYINT(1) NOT NULL DEFAULT 0,
  workspace_storage_enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Per-user toggle, set in Users & Groups admin UI - gates coreApi.getUserWorkspacePath for this individual user',
  last_login TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_username (username),
  UNIQUE KEY uq_email (email),
  KEY idx_group_id (group_id),
  KEY idx_job_position_id (job_position_id),
  CONSTRAINT fk_users_group FOREIGN KEY (group_id) REFERENCES setup_groups(id) ON DELETE SET NULL,
  CONSTRAINT fk_users_job_position FOREIGN KEY (job_position_id) REFERENCES setup_job_positions(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A self-registration whose username or email is held by a no-login record: the pending row has a placeholder for
-- whatever collides, this row keeps what the person asked for and which record it matches, until an administrator
-- approves it (merged into the record) or rejects it. See services/accountMergeService.js.
CREATE TABLE IF NOT EXISTS setup_registration_claims (
  user_id BIGINT NOT NULL PRIMARY KEY,
  target_user_id BIGINT NULL,
  requested_username VARCHAR(50) NOT NULL,
  requested_email VARCHAR(255) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_claim_username (requested_username),
  UNIQUE KEY uq_claim_email (requested_email),
  KEY idx_claim_target (target_user_id),
  CONSTRAINT fk_claim_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_claim_target FOREIGN KEY (target_user_id) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- User names the facility refuses, on top of the server's system accounts (services/reservedNames.js).
CREATE TABLE IF NOT EXISTS setup_blocked_usernames (
  username VARCHAR(50) NOT NULL PRIMARY KEY,
  added_by_username VARCHAR(50) NULL,
  added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every change of an account's user name: who made it and when. No foreign keys: it outlives users.
CREATE TABLE IF NOT EXISTS core_username_changes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  user_id BIGINT NOT NULL,
  old_username VARCHAR(50) NOT NULL,
  new_username VARCHAR(50) NOT NULL,
  changed_by BIGINT NULL,
  changed_by_username VARCHAR(50) NULL,
  KEY idx_username_changes_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every merge of a registration into a no-login record, and every rejected matched registration: who, when, which
-- records, and in details a snapshot of both (never a password hash or MFA secret). No foreign keys: it outlives users.
CREATE TABLE IF NOT EXISTS core_user_merge_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  action ENUM('merge','reject') NOT NULL,
  performed_by BIGINT NULL,
  performed_by_username VARCHAR(50) NULL,
  source_user_id BIGINT NOT NULL,
  source_username VARCHAR(50) NOT NULL,
  target_user_id BIGINT NULL,
  target_username VARCHAR(50) NULL,
  details MEDIUMTEXT NOT NULL,
  KEY idx_merge_log_target (target_user_id),
  KEY idx_merge_log_source (source_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Principal investigators of a group: any number of users per group, exactly one primary (kept by the app:
-- services/groupPisService.js). setup_groups.pi_name/pi_email are only a derived copy of the primary PI.
CREATE TABLE IF NOT EXISTS setup_group_pis (
  group_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, user_id),
  KEY idx_group_pis_user (user_id),
  CONSTRAINT fk_group_pis_group FOREIGN KEY (group_id) REFERENCES setup_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_group_pis_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_equipment_group_members (
  group_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (group_id, user_id),
  KEY idx_equipment_members_user (user_id),
  CONSTRAINT fk_equipment_member_group FOREIGN KEY (group_id) REFERENCES setup_equipment_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_equipment_member_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Normalized role assignment: role_id references setup_roles.id, not a free-text string.
-- This is deliberate — it guarantees a user can only ever be assigned a role that
-- actually exists, and a role is renamed in exactly one place, not wherever its
-- name was typed into a query. (A plain-string design already caused a real bug
-- in this codebase: 'admin' vs 'administrator' silently diverging across files.)
CREATE TABLE IF NOT EXISTS setup_user_roles (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  role_id BIGINT NOT NULL,
  assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_role (user_id, role_id),
  KEY idx_role_id (role_id),
  CONSTRAINT fk_user_roles_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_user_roles_role FOREIGN KEY (role_id) REFERENCES setup_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_user_preferences (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL UNIQUE,
  faculty_logo_file_id BIGINT NULL,
  user_image_file_id BIGINT NULL,
  favicon_file_id BIGINT NULL,
  login_logo_file_id BIGINT NULL,
  theme VARCHAR(32) DEFAULT 'light',
  language VARCHAR(8) DEFAULT 'en',
  notifications TINYINT(1) DEFAULT 1,
  auto_save TINYINT(1) DEFAULT 1,
  default_view VARCHAR(64) DEFAULT 'dashboard',
  ticket_notification_user_ids TEXT NULL COMMENT 'Comma-separated user IDs to receive ticket notifications',
  project_info_user_ids TEXT NULL COMMENT 'Comma-separated user IDs to receive project information',
  user_management_user_ids TEXT NULL COMMENT 'Comma-separated user IDs who manage user registration',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_prefs_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Facility-wide branding, one row per slot so each image is stored and changed on its own:
-- slot = 'faculty_logo' (app / header logo) | 'favicon' | 'login_logo'. See services/brandingService.js.
CREATE TABLE IF NOT EXISTS core_app_branding (
  slot VARCHAR(32) NOT NULL PRIMARY KEY,
  file_id BIGINT NULL,
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Per-user page state: selected tab, filters, selections, open sections, unsaved form drafts. One row per (user, key),
-- value = any JSON. See services/pageStateService.js and the frontend usePageState hook.
CREATE TABLE IF NOT EXISTS core_page_state (
  user_id BIGINT NOT NULL,
  state_key VARCHAR(120) NOT NULL,
  state_value MEDIUMTEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, state_key),
  CONSTRAINT fk_page_state_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Tokens another program uses to call one module's internal routes (services/serviceTokens.js, install/service-token.js).
-- Only the token's SHA-256 hash is stored. Times are UTC.
CREATE TABLE IF NOT EXISTS core_service_tokens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  service VARCHAR(64) NOT NULL,
  module_id VARCHAR(64) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  allowed_from VARCHAR(255) NOT NULL DEFAULT 'local',
  created_at DATETIME NOT NULL,
  expires_at DATETIME NULL,
  revoked_at DATETIME NULL,
  last_used_at DATETIME NULL,
  UNIQUE KEY uq_service_token_hash (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The jobs modules asked Nucleo to run (services/nucleoService.js): what Nucleo calls each one, its last known state,
-- and who asked. active_key holds the caller's key while the job is unfinished: one such job per module and key.
-- Times are UTC.
CREATE TABLE IF NOT EXISTS core_nucleo_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ref CHAR(16) NOT NULL,
  module_id VARCHAR(64) NOT NULL,
  caller_key VARCHAR(128) NULL,
  active_key VARCHAR(128) NULL,
  app VARCHAR(64) NOT NULL,
  task VARCHAR(64) NOT NULL,
  title VARCHAR(255) NOT NULL,
  params_json MEDIUMTEXT NOT NULL,
  requested_by BIGINT NULL,
  on_behalf_of VARCHAR(128) NOT NULL,
  project VARCHAR(255) NULL,
  job VARCHAR(32) NULL,
  nucleo_state VARCHAR(16) NOT NULL,
  progress_json TEXT NULL,
  error VARCHAR(1000) NULL,
  created_at DATETIME NOT NULL,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  UNIQUE KEY uq_nucleo_job_ref (ref),
  UNIQUE KEY uq_nucleo_active_key (module_id, active_key),
  KEY idx_nucleo_module_key (module_id, caller_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS setup_page_access (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  page_key VARCHAR(100) NOT NULL COMMENT 'Unique identifier for the page (e.g. setup_preferences)',
  page_name VARCHAR(255) NOT NULL COMMENT 'Display name of the page',
  parent_key VARCHAR(100) NULL COMMENT 'Parent page key for hierarchy',
  page_order INT DEFAULT 0 COMMENT 'Display order within parent',
  allowed_roles TEXT NULL COMMENT 'Comma-separated role names that can access this page. NULL = all roles',
  is_enabled TINYINT(1) DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_page_key (page_key),
  KEY idx_parent_key (parent_key),
  KEY idx_is_enabled (is_enabled)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who may see/use an installed module (managed on Preferences -> Modules -> Access).
-- A module with NO rows here is open to everyone; once it has any row, only the listed
-- users and the users in the listed groups (plus developers/administrators) can see it.
-- module_id is the module's manifest id (not a FK - modules live outside this database).
CREATE TABLE IF NOT EXISTS setup_module_access (
  module_id VARCHAR(64) NOT NULL,
  subject_type ENUM('user','group') NOT NULL,
  subject_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, subject_type, subject_id),
  KEY idx_module_access_subject (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Role grants for the same purpose: users holding a listed role can see the module.
-- A separate table (not a third subject_type) so a deployment that already created
-- setup_module_access picks this up with a plain Apply Schema.
CREATE TABLE IF NOT EXISTS setup_module_access_roles (
  module_id VARCHAR(64) NOT NULL,
  role_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, role_id),
  CONSTRAINT fk_module_access_role FOREIGN KEY (role_id) REFERENCES setup_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Same idea as setup_module_access, scoped to one page within a module (page_key
-- is a module's own declared manifest "pages" key, e.g. "run", "results" - core
-- never defines what pages a module has). No rows for a given (module_id, page_key)
-- = open to everyone who already has module-level access; any row restricts that
-- one page. Separate tables (not a column added to setup_module_access) so this
-- ships without an ALTER on an existing table - a plain Apply Schema picks it up.
CREATE TABLE IF NOT EXISTS setup_module_page_access (
  module_id VARCHAR(64) NOT NULL,
  page_key VARCHAR(64) NOT NULL,
  subject_type ENUM('user','group') NOT NULL,
  subject_id BIGINT NOT NULL,
  level ENUM('none','read','write') NOT NULL DEFAULT 'write',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, page_key, subject_type, subject_id),
  KEY idx_module_page_access_subject (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_module_page_access_roles (
  module_id VARCHAR(64) NOT NULL,
  page_key VARCHAR(64) NOT NULL,
  role_id BIGINT NOT NULL,
  level ENUM('none','read','write') NOT NULL DEFAULT 'write',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, page_key, role_id),
  CONSTRAINT fk_module_page_access_role FOREIGN KEY (role_id) REFERENCES setup_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What a page gives someone with the module whom no grant of the page names (services/pageLevels.js).
CREATE TABLE IF NOT EXISTS setup_module_page_default (
  module_id VARCHAR(64) NOT NULL,
  page_key VARCHAR(64) NOT NULL,
  level ENUM('none','read','write') NOT NULL,
  PRIMARY KEY (module_id, page_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Modules that were in use before page levels (filled once, at the upgrade).
CREATE TABLE IF NOT EXISTS setup_module_levels (
  module_id VARCHAR(64) NOT NULL PRIMARY KEY,
  pinned_at TIMESTAMP NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Storage given to a group or role: every member has it (a person's own is setup_users.workspace_storage_enabled).
CREATE TABLE IF NOT EXISTS setup_storage_grants (
  subject_type ENUM('group','role') NOT NULL,
  subject_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Linux accounts (services/linuxRegisterService.js): who should have one, under which name and number. Records are
-- never deleted, so a number is never reused.
CREATE TABLE IF NOT EXISTS setup_linux_accounts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  name VARCHAR(32) NOT NULL,
  uid BIGINT NOT NULL,
  group_name VARCHAR(32) NOT NULL,
  gid BIGINT NOT NULL,
  kind ENUM('university','outside','service') NOT NULL,
  wanted TINYINT(1) NOT NULL DEFAULT 1,
  taken_over TINYINT(1) NOT NULL DEFAULT 0,
  reopen TINYINT(1) NOT NULL DEFAULT 0,
  approved CHAR(40) NULL,
  windows_only TINYINT(1) NOT NULL DEFAULT 0,
  updated_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_linux_user (user_id),
  UNIQUE KEY uq_linux_name (name),
  UNIQUE KEY uq_linux_uid (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_linux_grants (
  subject_type ENUM('group','role') NOT NULL,
  subject_id BIGINT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_linux_machines (
  machine_id VARCHAR(64) NOT NULL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  role VARCHAR(16) NOT NULL,
  state VARCHAR(16) NOT NULL,
  reason VARCHAR(500) NULL,
  report MEDIUMTEXT NULL,
  plan MEDIUMTEXT NULL,
  error VARCHAR(500) NULL,
  checked_at DATETIME NULL,
  mode ENUM('off','test','on') NOT NULL DEFAULT 'off',
  helper_applies TINYINT(1) NOT NULL DEFAULT 0,
  wanted_version TINYINT NOT NULL DEFAULT 1,
  outside_rule TINYINT(1) NOT NULL DEFAULT 0,
  signin ENUM('report','enforce') NOT NULL DEFAULT 'report',
  can_end_sessions TINYINT(1) NOT NULL DEFAULT 0,
  os VARCHAR(8) NOT NULL DEFAULT 'linux',
  can_windows_home TINYINT(1) NOT NULL DEFAULT 0,
  windows_plan MEDIUMTEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who may sign in to which workstation (a person, or every member of a group or role).
CREATE TABLE IF NOT EXISTS setup_linux_signin (
  subject_type ENUM('user','group','role') NOT NULL,
  subject_id BIGINT NOT NULL,
  machine_id VARCHAR(64) NOT NULL,
  PRIMARY KEY (subject_type, subject_id, machine_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who may sign in to each Windows computer: the two boxes of Resources -> Windows computers (a person, or every member of
-- a group or role). A person in both boxes is an administrator. Nobody has access until added.
CREATE TABLE IF NOT EXISTS core_linux_windows_access (
  machine_id VARCHAR(64) NOT NULL,
  subject_type ENUM('user','group','role','equipment') NOT NULL,
  subject_id BIGINT NOT NULL,
  level ENUM('user','admin') NOT NULL,
  changed_by VARCHAR(50) NULL,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (machine_id, subject_type, subject_id, level)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Everybody a Windows computer has had access to, as last seen: who has it now (active) and who lost it (active = 0, with
-- the date and why: removed, left, disabled, deleted). The login, name and date outlive a deleted MFF user. Nothing here
-- touches a Linux account, home folder or windows_home.
CREATE TABLE IF NOT EXISTS core_linux_windows_people (
  machine_id VARCHAR(64) NOT NULL,
  login VARCHAR(64) NOT NULL,
  user_id BIGINT NULL,
  full_name VARCHAR(120) NOT NULL DEFAULT '',
  admin TINYINT(1) NOT NULL DEFAULT 0,
  source ENUM('user','group','role','equipment') NOT NULL DEFAULT 'user',
  active TINYINT(1) NOT NULL DEFAULT 1,
  why VARCHAR(10) NULL,
  since TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleting TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (machine_id, login)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The job system column of Users & Groups -> Resources (jobAccessService).
CREATE TABLE IF NOT EXISTS setup_job_access (
  user_id BIGINT PRIMARY KEY,
  username VARCHAR(50) NOT NULL,
  account VARCHAR(64) NULL,
  wanted TINYINT(1) NOT NULL DEFAULT 1,
  cancel_running TINYINT(1) NOT NULL DEFAULT 0,
  linux_without_waiting TINYINT(1) NOT NULL DEFAULT 0,
  error VARCHAR(500) NULL,
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_job_grants (
  subject_type ENUM('group','role') NOT NULL,
  subject_id BIGINT NOT NULL,
  PRIMARY KEY (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_job_drains (
  node VARCHAR(255) PRIMARY KEY,
  why VARCHAR(255) NOT NULL,
  since TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_job_settings (
  id TINYINT PRIMARY KEY,
  drain_behind TINYINT(1) NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_linux_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  done_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  actor VARCHAR(50) NOT NULL,
  account VARCHAR(32) NOT NULL,
  machine VARCHAR(255) NOT NULL,
  actions VARCHAR(255) NOT NULL,
  ok TINYINT(1) NOT NULL,
  error VARCHAR(500) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_linux_settings (
  id TINYINT NOT NULL PRIMARY KEY,
  value TEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every change of a module or page grant (and of storage, module_id 'core:storage', and Linux accounts, 'core:linux').
CREATE TABLE IF NOT EXISTS core_grant_changes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  changed_by BIGINT NULL,
  changed_by_username VARCHAR(50) NULL,
  module_id VARCHAR(64) NOT NULL,
  page_key VARCHAR(64) NULL,
  subject_type VARCHAR(10) NOT NULL,
  subject_id BIGINT NULL,
  old_value VARCHAR(10) NULL,
  new_value VARCHAR(10) NULL,
  KEY idx_grant_changes_subject (subject_type, subject_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One-time password-reset links. Stores a hash of the token (not the token itself)
-- and a used flag, so a leaked database backup can't be used to reset a password —
-- more defensive than a plain-token design.
CREATE TABLE IF NOT EXISTS setup_password_resets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  token_hash VARCHAR(128) NOT NULL,
  expires_at DATETIME NOT NULL,
  used TINYINT(1) DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  KEY idx_token (token_hash),
  CONSTRAINT fk_password_resets_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- MFA: TOTP setup-in-progress, recovery codes, and email OTP codes.
CREATE TABLE IF NOT EXISTS setup_mfa_setup_pending (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  secret_enc TEXT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user (user_id),
  CONSTRAINT fk_mfa_setup_pending_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_mfa_recovery_codes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  code_hash VARCHAR(64) NOT NULL,
  used TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  CONSTRAINT fk_mfa_recovery_codes_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS setup_mfa_email_otp (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  code_hash VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  CONSTRAINT fk_mfa_email_otp_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── core domain: server/deployment infrastructure ───────────────────────────

-- Records, once, which deployment mode this database was installed for (see
-- install/setup-database.js and docs/MFF-Core_predetermined-mode.md). Exactly
-- one row, id fixed at 1 — the app checks this against DEPLOYMENT_MODE in
-- .env at every startup and refuses to run on a mismatch. There is no UPDATE
-- path: switching modes means wiping the database and reinstalling.
CREATE TABLE IF NOT EXISTS core_deployment_mode (
  id TINYINT NOT NULL PRIMARY KEY DEFAULT 1,
  mode ENUM('standard','predetermined') NOT NULL,
  set_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Facility-wide settings set in the UI, one row per key (see services/projectSettingsService.js).
CREATE TABLE IF NOT EXISTS core_settings (
  setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(255) NOT NULL,
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What a module's pages set and only that module's backend reads back (a password, a key): encrypted with
-- DATA_ENCRYPTION_KEY (see services/moduleSecretsService.js, coreApi.secrets).
CREATE TABLE IF NOT EXISTS core_module_secrets (
  module_id VARCHAR(64) NOT NULL,
  secret_key VARCHAR(64) NOT NULL,
  value_enc TEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (module_id, secret_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── core domain: files, announcements, tickets, notifications, comments, shares ──

CREATE TABLE IF NOT EXISTS core_refresh_tokens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  token VARCHAR(512) NOT NULL,
  expires_at DATETIME NOT NULL,
  revoked TINYINT(1) DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user_id (user_id),
  KEY idx_token (token),
  CONSTRAINT fk_refresh_tokens_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_file_uploads (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  file_name VARCHAR(255) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  file_path VARCHAR(500) NOT NULL,
  file_type VARCHAR(100) NOT NULL,
  file_size BIGINT NOT NULL,
  file_category VARCHAR(50) NOT NULL DEFAULT 'document',
  description TEXT NULL,
  uploaded_by BIGINT NOT NULL,
  upload_timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_uploaded_by (uploaded_by),
  KEY idx_file_category (file_category),
  KEY idx_upload_timestamp (upload_timestamp),
  CONSTRAINT fk_file_uploads_user FOREIGN KEY (uploaded_by) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_file_roles (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  file_id BIGINT NOT NULL,
  role VARCHAR(50) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_file_role (file_id, role),
  KEY idx_file_id (file_id),
  KEY idx_role (role),
  CONSTRAINT fk_file_roles_file FOREIGN KEY (file_id) REFERENCES core_file_uploads(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_announcements (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(255) NOT NULL,
  content TEXT NOT NULL,
  image_file_id BIGINT NULL,
  weight INT DEFAULT 5,
  status ENUM('active','suspended') DEFAULT 'active',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_status (status),
  KEY idx_weight (weight),
  CONSTRAINT fk_announcements_image FOREIGN KEY (image_file_id) REFERENCES core_file_uploads(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Files attached to an announcement (services/announcementFiles.js).
CREATE TABLE IF NOT EXISTS core_announcement_files (
  announcement_id BIGINT NOT NULL,
  file_id BIGINT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (announcement_id, file_id),
  KEY idx_announcement_files_file (file_id),
  CONSTRAINT fk_announcement_files_announcement FOREIGN KEY (announcement_id) REFERENCES core_announcements(id) ON DELETE CASCADE,
  CONSTRAINT fk_announcement_files_file FOREIGN KEY (file_id) REFERENCES core_file_uploads(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The shared tag list (services/tagsService.js).
CREATE TABLE IF NOT EXISTS core_tags (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  created_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_tag_name (name),
  CONSTRAINT fk_tags_user FOREIGN KEY (created_by) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Suppliers, their contacts and supplier tags (services/suppliersService.js).
CREATE TABLE IF NOT EXISTS core_suppliers (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  short_name VARCHAR(100) NULL,
  website VARCHAR(500) NULL,
  account_number VARCHAR(100) NULL,
  country VARCHAR(100) NULL,
  notes TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_supplier_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_supplier_contacts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  supplier_id BIGINT NOT NULL,
  contact_name VARCHAR(255) NULL,
  role VARCHAR(150) NULL,
  email VARCHAR(255) NULL,
  phone VARCHAR(60) NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  notes TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_contact_supplier (supplier_id),
  CONSTRAINT fk_supplier_contacts_supplier FOREIGN KEY (supplier_id) REFERENCES core_suppliers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_supplier_tags (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  color VARCHAR(20) NOT NULL DEFAULT '#6c757d',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_supplier_tag_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_supplier_tag_links (
  supplier_id BIGINT NOT NULL,
  tag_id BIGINT NOT NULL,
  PRIMARY KEY (supplier_id, tag_id),
  KEY idx_supplier_tag_links_tag (tag_id),
  CONSTRAINT fk_supplier_tag_links_supplier FOREIGN KEY (supplier_id) REFERENCES core_suppliers(id) ON DELETE CASCADE,
  CONSTRAINT fk_supplier_tag_links_tag FOREIGN KEY (tag_id) REFERENCES core_supplier_tags(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- User feedback (services/feedbackService.js). user_id is NULL for an anonymous message.
CREATE TABLE IF NOT EXISTS core_feedback (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NULL,
  is_anonymous TINYINT(1) NOT NULL DEFAULT 0,
  type VARCHAR(20) NOT NULL DEFAULT 'suggestion',
  category VARCHAR(50) NOT NULL DEFAULT 'general',
  title VARCHAR(255) NOT NULL,
  description TEXT NOT NULL,
  rating TINYINT NOT NULL DEFAULT 5,
  status VARCHAR(20) NOT NULL DEFAULT 'submitted',
  response TEXT NULL,
  responded_by BIGINT NULL,
  responded_at TIMESTAMP NULL DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_feedback_user (user_id),
  KEY idx_feedback_status (status),
  CONSTRAINT fk_feedback_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE SET NULL,
  CONSTRAINT fk_feedback_responder FOREIGN KEY (responded_by) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every call a module makes for a user with no live request (coreApi.callModuleAsUser / getUserWorkspacePathForUserId),
-- allowed or refused. No foreign keys: the record outlives the user. Pruned after 180 days at startup.
CREATE TABLE IF NOT EXISTS core_module_background_audit (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  module_id VARCHAR(64) NOT NULL,
  target_id VARCHAR(64) NULL,
  user_id BIGINT NULL,
  method VARCHAR(16) NOT NULL,
  path VARCHAR(255) NULL,
  outcome ENUM('ok','failed','refused') NOT NULL,
  reason VARCHAR(64) NULL,
  status INT NULL,
  KEY idx_bg_audit_created (created_at),
  KEY idx_bg_audit_module (module_id, created_at),
  KEY idx_bg_audit_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The daily report (services/dailyReportService.js): one per night, plus those made by hand; what was sent to whom;
-- who receives it; failed sign-ins counted per day for core's own line.
CREATE TABLE IF NOT EXISTS core_daily_reports (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  report_day DATE NOT NULL,
  kind ENUM('night') NULL,
  made_by BIGINT NULL,
  data MEDIUMTEXT NULL,
  delivered TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_daily_report_night (report_day, kind),
  CONSTRAINT fk_daily_report_maker FOREIGN KEY (made_by) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_daily_report_sends (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  report_id BIGINT NOT NULL,
  user_id BIGINT NULL,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) NOT NULL,
  modules TEXT NOT NULL,
  ok TINYINT(1) NULL,
  note VARCHAR(500) NULL,
  pdf_file VARCHAR(100) NULL,
  sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_daily_report_send (report_id, user_id),
  CONSTRAINT fk_daily_send_report FOREIGN KEY (report_id) REFERENCES core_daily_reports(id) ON DELETE CASCADE,
  CONSTRAINT fk_daily_send_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_daily_report_recipients (
  user_id BIGINT PRIMARY KEY,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_daily_recipient_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_signin_failures (
  day DATE PRIMARY KEY,
  failures INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_tickets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  title VARCHAR(255) NOT NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'technical',
  priority ENUM('low','medium','high') NOT NULL DEFAULT 'medium',
  description TEXT NOT NULL,
  status ENUM('open','in_progress','resolved') NOT NULL DEFAULT 'open',
  assigned_to_id BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_user_id (user_id),
  KEY idx_status (status),
  KEY idx_assigned_to (assigned_to_id),
  CONSTRAINT fk_tickets_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_tickets_assigned FOREIGN KEY (assigned_to_id) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_ticket_responses (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ticket_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  response TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ticket_id (ticket_id),
  KEY idx_user_id (user_id),
  CONSTRAINT fk_ticket_responses_ticket FOREIGN KEY (ticket_id) REFERENCES core_tickets(id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_responses_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_requests (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  text TEXT NOT NULL,
  page_path VARCHAR(500) NOT NULL DEFAULT '',
  page_title VARCHAR(255) NOT NULL DEFAULT '',
  project_label VARCHAR(255) NULL,
  status ENUM('open','in_progress','declined','done') NOT NULL DEFAULT 'open',
  assigned_to_id BIGINT NULL,
  done_module VARCHAR(64) NULL,
  done_version VARCHAR(64) NULL,
  done_commit VARCHAR(40) NULL,
  done_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_core_requests_user (user_id),
  KEY idx_core_requests_status (status),
  CONSTRAINT fk_core_requests_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_core_requests_assigned FOREIGN KEY (assigned_to_id) REFERENCES setup_users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_request_notes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  request_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_core_request_notes_request (request_id),
  CONSTRAINT fk_core_request_notes_request FOREIGN KEY (request_id) REFERENCES core_requests(id) ON DELETE CASCADE,
  CONSTRAINT fk_core_request_notes_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_request_marks (
  module_id VARCHAR(64) PRIMARY KEY,
  commit_hash VARCHAR(40) NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- (the read-only view core_requests_open is made at start-up by services/requestsService.js)

CREATE TABLE IF NOT EXISTS core_notifications (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT NOT NULL,
  type VARCHAR(64) NOT NULL,
  payload_json TEXT NOT NULL,
  read_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  KEY idx_unread (user_id, read_at),
  CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_comments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(32) NOT NULL,
  entity_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  body TEXT NOT NULL,
  is_edited TINYINT(1) DEFAULT 0,
  is_deleted TINYINT(1) DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_entity (entity_type, entity_id),
  KEY idx_user (user_id),
  CONSTRAINT fk_comments_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS core_shares (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  entity_type VARCHAR(32) NOT NULL,
  entity_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  target_user_id BIGINT NULL,
  target_role VARCHAR(32) NULL,
  link_token VARCHAR(64) NULL,
  can_edit TINYINT(1) DEFAULT 0,
  expires_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_entity (entity_type, entity_id),
  KEY idx_owner (owner_id),
  CONSTRAINT fk_shares_owner FOREIGN KEY (owner_id) REFERENCES setup_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_shares_target_user FOREIGN KEY (target_user_id) REFERENCES setup_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ── seed data ─────────────────────────────────────────────────────────────

INSERT IGNORE INTO setup_job_positions (name, sort_order) VALUES
  ('PhD student', 1), ('Master student', 2), ('PI', 3), ('Staff', 4), ('Postdoc', 5), ('Senior Postdoc', 6),
  ('RA', 7), ('SRA', 8), ('Technician', 9), ('SO', 10), ('SSO', 11), ('Other', 12);

INSERT IGNORE INTO setup_roles (role, description) VALUES
  ('developer', 'Break-glass superuser (see SUPERUSER_ROLE in .env)'),
  ('administrator', 'Full administrative access'),
  ('facility_manager', 'Facility management access'),
  ('facility_staff', 'Facility staff access'),
  ('facility_superuser', 'Elevated facility access'),
  ('facility_user', 'Standard user access');

-- One row per page_key the frontend actually checks via accessiblePages[...]
-- (Dashboard.js / PreferencesTab.js). allowed_roles NULL = all users, matching
-- the default-open behavior already implemented when a page_key has no row at
-- all. Without this seed, the Page Access admin UI has nothing to manage.
INSERT IGNORE INTO setup_page_access (page_key, page_name, parent_key, page_order, allowed_roles, is_enabled) VALUES
  ('setup', 'Setup', NULL, 1, NULL, 1),
  ('setup_preferences', 'Preferences', 'setup', 1, NULL, 1),
  ('setup_preferences_notifications', 'Preferences: Notifications', 'setup_preferences', 1, NULL, 1),
  ('setup_preferences_appearance', 'Preferences: Appearance', 'setup_preferences', 2, NULL, 1),
  ('setup_preferences_features', 'Preferences: Page Access', 'setup_preferences', 3, 'developer,administrator,facility_manager', 1),
  ('setup_file_upload', 'File Upload', 'setup', 2, NULL, 1),
  ('setup_suppliers', 'Suppliers', 'setup', 4, 'developer,administrator,facility_manager,facility_staff', 1),
  ('setup_tags', 'Tags', 'setup', 5, NULL, 1),
  ('daily_reports', 'Daily reports', NULL, 3, 'developer,administrator', 1),
  ('users', 'Users Management', 'setup', 3, 'developer,administrator,facility_manager', 1),
  ('support', 'Support', NULL, 2, NULL, 1),
  ('support_tickets', 'Tickets', 'support', 1, NULL, 1),
  ('support_feedback', 'Feedback', 'support', 2, NULL, 1),
  ('support_requests', 'Requests', 'support', 4, NULL, 1),
  ('support_announcements', 'Announcements', 'support', 3, NULL, 1);
