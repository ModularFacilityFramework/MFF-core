// The register of Linux accounts: who should have one, under which name and number, and what each machine says about
// it. Core decides and remembers; a module that manages machines registers a provider
// (coreApi.registerLinuxAccountsProvider) that reports what a machine has (check), what it would change (plan) and,
// where allowed, does it (apply). Core never changes a machine itself.
//
// When a machine is changed: every machine whose helper allows it, with no setting of its own here; a test machine
// first (until a change has worked there, no other machine is changed); a new or changed account only after the
// administrator has seen what will be done and said yes (afterwards machines that were off catch up by themselves);
// switching an account off needs no second yes.
//
// Signing in: the app's own server, anyone with an account; compute servers, administrators; workstations, who is
// ticked. A machine only reports what its sign-in rule would change until it is switched to "enforce" (tried on the
// test machine first). An outside person's password goes to a machine only where they sign in, as the hash the app
// itself keeps, and no outside account goes to a machine without the rule that keeps it to its local password.
//
// A Windows computer (the machine entry says os: 'windows'; always a workstation) is a separate path. It has no account
// made on it and takes no part in anything Linux: it is never the test machine, nothing done for it sets "test passed" or
// switches a Linux machine on, and a person allowed there gets no Linux account (none is read or written). The machine
// module only keeps the list of people who may sign in; the sign-in itself is checked by the campus sign-in server.
// Who may sign in is decided in Resources -> Windows computers: two boxes per computer, "Users" and "Administrators"
// (people, groups, roles; someone in both is an administrator), empty until the administrator adds someone and then
// "Save and apply" (core_linux_windows_access). Core sends the whole list [{ mffUserId, username, campusLogin, signIn,
// admin }]: everyone who has access now, and everyone who lost it with signIn false (the Windows account is kept) until
// the administrator deletes them from the computer. There is no second yes. A person who joins or leaves a shared group
// or role, or whose MFF user is disabled or deleted, is brought into line by itself. A person allowed there also needs an
// account and a windows_home folder on the app server only. One who has none gets one by itself, with no login; an existing
// account is used as it is, only a missing folder is made in it; nothing here ever deletes or renames a Linux account,
// home folder or windows_home. A person is "done" only when the computer says it has read their account there.
//
// Rules: nothing existing is managed until an administrator hands it over; an existing account keeps its number; a
// number is never reused (records are never deleted); a name that is protected is never recorded.
const os = require('os');
const fs = require('fs/promises');
const crypto = require('crypto');
const { isAdministrator } = require('./staffAccess');

const NAME_RULE = /^[a-z_][a-z0-9_.-]{0,31}$/;
const GROUP_RULE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const PATH_RULE = /^(\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/;
const RANGE = { first: 1100000, last: 1199999 };      // numbers MFF gives itself: outside people and service accounts
const MAX_NUMBER = 4294967294;
const KINDS = ['university', 'outside', 'service'];
const SERVERS = ['mff', 'server'];
// The longest core waits for one call of the machine module. It has to be well above the longest the module itself can take
// (12 minutes: a Windows computer's change, with its own start-up, read and change limits), so that core never gives up on
// work that is still being done.
const TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULTS = { homeBase: '/home', orgGroup: null, managedGroups: [], protected: [] };
// What MFF may do with a machine: 'test' (the chosen test machine, until both tests have passed), 'on' (every other
// machine once a test has passed) or 'off' (its helper only compares, or no test has passed yet). Not a setting: the
// column "mode" only remembers which machine is the test machine ('test').
const modeOf = (kept, helperApplies, tests) => {
    if (!helperApplies) return 'off';
    if (kept === 'test' && !(tests.testPassed && tests.signInTested)) return 'test';
    return tests.testPassed ? 'on' : 'off';
};
const SIGNIN = ['report', 'enforce'];
const NEEDED_TO_RUN = ['create', 'enable', 'add-group', 'make-home'];
const ADMIN_ROLES = ['developer', 'administrator'];
// never keep or show a password hash that a machine's answer should not have held
// shown where the computer has not said itself why somebody is not there yet
const NOT_CONFIRMED = 'Recorded, waiting for the PC: it has not confirmed that the account is there.';
const NOT_CONFIRMED_OFF = 'Recorded, waiting for the PC: it has not confirmed that they cannot sign in.';
const mostOf = (list) => {
    const counts = new Map();
    for (const item of list) counts.set(item, (counts.get(item) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
};
const folderOf = (home) => String(home).slice(0, String(home).lastIndexOf('/'));
// What the app server already does for its people: the folder most of their homes are in, and the main group most of the
// accounts in that folder have. Used where the setting is empty, so that nobody is held back by it.
function usualOf(report, homeBase) {
    const people = ((report && report.accounts) || []).filter((a) => Number(a.uid) >= 1000 && Number(a.uid) !== 65534 && PATH_RULE.test(a.home || ''));
    const base = homeBase || mostOf(people.map((a) => folderOf(a.home)).filter(Boolean));
    const group = mostOf(people.filter((a) => folderOf(a.home) === base && Number(a.gid) >= 1000 && GROUP_RULE.test(a.group || ''))
        .map((a) => `${a.group}:${Number(a.gid)}`));
    return { homeBase: base, group: group ? { name: group.split(':')[0], gid: Number(group.split(':')[1]) } : null };
}
const noHashes = (text) => String(text).replace(/\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g, '[hidden]');

const TABLES = [
    `CREATE TABLE IF NOT EXISTS setup_linux_accounts (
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
        updated_by BIGINT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_linux_user (user_id),
        UNIQUE KEY uq_linux_name (name),
        UNIQUE KEY uq_linux_uid (uid)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS setup_linux_grants (
        subject_type ENUM('group','role') NOT NULL,
        subject_id BIGINT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (subject_type, subject_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_machines (
        machine_id VARCHAR(64) NOT NULL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        role VARCHAR(16) NOT NULL,
        state VARCHAR(16) NOT NULL,
        reason VARCHAR(500) NULL,
        report MEDIUMTEXT NULL,
        plan MEDIUMTEXT NULL,
        error VARCHAR(500) NULL,
        checked_at DATETIME NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_settings (
        id TINYINT NOT NULL PRIMARY KEY,
        value TEXT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_log (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        done_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        actor VARCHAR(50) NOT NULL,
        account VARCHAR(32) NOT NULL,
        machine VARCHAR(255) NOT NULL,
        actions VARCHAR(255) NOT NULL,
        ok TINYINT(1) NOT NULL,
        error VARCHAR(500) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    "ALTER TABLE setup_linux_accounts ADD COLUMN IF NOT EXISTS approved CHAR(40) NULL",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS mode ENUM('off','test','on') NOT NULL DEFAULT 'off'",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS helper_applies TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS wanted_version TINYINT NOT NULL DEFAULT 1",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS outside_rule TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS signin ENUM('report','enforce') NOT NULL DEFAULT 'report'",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS can_end_sessions TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS os VARCHAR(8) NOT NULL DEFAULT 'linux'",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS can_windows_home TINYINT(1) NOT NULL DEFAULT 0",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS windows_plan MEDIUMTEXT NULL",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS equipment_id BIGINT NULL",
    "ALTER TABLE core_linux_machines ADD COLUMN IF NOT EXISTS equipment_name VARCHAR(255) NULL",
    "ALTER TABLE setup_linux_accounts ADD COLUMN IF NOT EXISTS windows_only TINYINT(1) NOT NULL DEFAULT 0",
    `CREATE TABLE IF NOT EXISTS setup_linux_signin (
        subject_type ENUM('user','group','role') NOT NULL,
        subject_id BIGINT NOT NULL,
        machine_id VARCHAR(64) NOT NULL,
        PRIMARY KEY (subject_type, subject_id, machine_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_windows_access (
        machine_id VARCHAR(64) NOT NULL,
        subject_type ENUM('user','group','role','equipment') NOT NULL,
        subject_id BIGINT NOT NULL,
        level ENUM('user','admin') NOT NULL,
        changed_by VARCHAR(50) NULL,
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (machine_id, subject_type, subject_id, level)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_windows_people (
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    // who administers one Lab item (coreApi.equipment.adminsOf / setAdmins)
    `CREATE TABLE IF NOT EXISTS core_equipment_admins (
        equipment_id BIGINT NOT NULL,
        subject_type ENUM('user','group') NOT NULL,
        subject_id BIGINT NOT NULL,
        changed_by VARCHAR(50) NULL,
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (equipment_id, subject_type, subject_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    "ALTER TABLE core_linux_windows_access MODIFY subject_type ENUM('user','group','role','equipment') NOT NULL",
    "ALTER TABLE core_linux_windows_people MODIFY source ENUM('user','group','role','equipment') NOT NULL DEFAULT 'user'"
];

async function ensureLinuxSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
}

class LinuxError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const parse = (text) => { try { return text ? JSON.parse(text) : null; } catch (_) { return null; } };
const unique = (list) => [...new Set(list)];
const short = (err) => noHashes(String((err && err.message) || err).split('\n')[0]).slice(0, 500);
// A full name goes into the account list on a machine, where ':' and ',' have their own meaning.
const plainName = (text) => String(text || '').replace(/[:,=\r\n]/g, ' ').trim().slice(0, 100);

function createLinuxRegister({ pool, getModules, selfName = os.userInfo().username, timeoutMs = TIMEOUT_MS, logger } = {}) {
    const run = (sql, params) => pool.query(sql, params);
    const log = () => logger || require('./logger').getLogger('linux');
    let registered = null;       // { moduleId, provider }
    let beforeDisable = null;    // what has to happen before an account is switched off (the job system blocks first)
    const setBeforeDisable = (fn) => { beforeDisable = fn; };
    let running = null;          // the check in progress
    let again = false;
    let changing = Promise.resolve();    // changes to machines go one after the other

    function registerProvider(moduleId, provider) {
        if (!provider || ['machines', 'check', 'plan'].some((f) => typeof provider[f] !== 'function')) {
            log().warn({ moduleId }, 'Linux accounts provider refused: machines(), check() and plan() are needed');
            return false;
        }
        if (registered && registered.moduleId !== moduleId) {
            log().warn({ moduleId, holder: registered.moduleId }, 'a second Linux accounts provider was refused');
            return false;
        }
        registered = { moduleId, provider };
        return true;
    }
    const provider = () => (registered && getModules().some((m) => m.id === registered.moduleId) ? registered.provider : null);

    function within(promise, what, ms = timeoutMs) {
        let timer;
        const late = new Promise((_, reject) => {
            // the machine module may well still be working: nothing is known about the outcome, and that is what is said
            timer = setTimeout(() => reject(Object.assign(new Error(
                `${what}: MFF stopped waiting after ${Math.round(ms / 1000)} s, before it had finished, so the result is not known`), { unfinished: true })), ms);
        });
        return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
    }

    // Calls under the same key go one after the other; under different keys side by side.
    const queues = new Map();
    function inTurn(key, work) {
        const result = (queues.get(key) || Promise.resolve()).then(work);
        const tail = result.catch(() => {});
        queues.set(key, tail);
        tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
        return result;
    }
    const onMachine = (id, work) => inTurn(`machine:${id}`, work);     // one call at a time to one machine
    const forPc = (id, work) => inTurn(`pc:${id}`, work);              // one change at a time of one Windows computer
    const savingPcs = new Map();      // Windows computer id -> saves asked for and not yet answered
    function whileSaving(id, work) {
        savingPcs.set(id, (savingPcs.get(id) || 0) + 1);
        return forPc(id, work).finally(() => {
            const left = savingPcs.get(id) - 1;
            if (left) savingPcs.set(id, left); else savingPcs.delete(id);
        });
    }

    // ── settings ───────────────────────────────────────────────────────────
    async function settings() {
        const [row] = await run('SELECT value FROM core_linux_settings WHERE id = 1');
        const { testPassed, signInTested, ...saved } = (row && parse(row.value)) || {};
        const set = { ...DEFAULTS, ...saved };
        if (saved.homeBase && set.orgGroup) return set;
        const [mff] = await run("SELECT report FROM core_linux_machines WHERE role = 'mff' AND os = 'linux' LIMIT 1");
        const usual = usualOf(mff && parse(mff.report), saved.homeBase);
        return { ...set, homeBase: usual.homeBase || set.homeBase, orgGroup: set.orgGroup || usual.group };
    }

    const stored = async () => {
        const [row] = await run('SELECT value FROM core_linux_settings WHERE id = 1');
        return (row && parse(row.value)) || {};
    };
    const store = (value) => run('INSERT INTO core_linux_settings (id, value) VALUES (1, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [JSON.stringify(value)]);
    const testPassed = async () => !!(await stored()).testPassed;
    // the settings with who is ticked to sign in where
    const setup = async () => ({ ...(await settings()), ticks: await run('SELECT subject_type, subject_id, machine_id FROM setup_linux_signin'),
        winAccess: await run('SELECT machine_id, subject_type, subject_id, level FROM core_linux_windows_access'),
        // Windows computer id -> the Lab item it is attached to (its users are that item's equipment groups)
        pcEquipment: Object.fromEntries((await run('SELECT machine_id, equipment_id FROM core_linux_machines WHERE equipment_id IS NOT NULL'))
            .map((r) => [String(r.machine_id), Number(r.equipment_id)])) });

    async function saveSettings(input) {
        const group = (g) => g && GROUP_RULE.test(g.name) && Number.isInteger(g.gid) && g.gid >= 1000 && g.gid <= MAX_NUMBER;
        const next = {
            homeBase: String((input && input.homeBase) || '').trim().replace(/\/+$/, ''),
            orgGroup: input && input.orgGroup ? { name: String(input.orgGroup.name || '').trim(), gid: Number(input.orgGroup.gid) } : null,
            managedGroups: ((input && input.managedGroups) || []).map((g) => ({ name: String(g.name || '').trim(), gid: Number(g.gid) })),
            protected: unique(((input && input.protected) || []).map((n) => String(n).trim()).filter(Boolean))
        };
        if (!PATH_RULE.test(next.homeBase)) throw new LinuxError(400, 'The home folder must be a full path, for example /home.');
        if (next.orgGroup && !group(next.orgGroup)) throw new LinuxError(400, 'The main group needs a name and a number of 1000 or more.');
        if (!next.managedGroups.every(group)) throw new LinuxError(400, 'Each extra group needs a name and a number of 1000 or more.');
        if (!next.protected.every((n) => NAME_RULE.test(n))) throw new LinuxError(400, 'A protected name is not a Linux name.');
        const before = await stored();
        await store({ ...next, testPassed: !!before.testPassed, signInTested: !!before.signInTested });
        return next;
    }

    const protectedNames = (set) => unique(['root', selfName, ...set.protected].filter(Boolean));

    // ── machines ───────────────────────────────────────────────────────────
    async function machines() {
        const rows = await run('SELECT * FROM core_linux_machines ORDER BY name');
        const tests = await stored();
        return rows.map((r) => ({
            id: r.machine_id, name: r.name, role: r.role, state: r.state, reason: r.reason, error: r.error,
            checkedAt: r.checked_at, report: parse(r.report), plan: parse(r.plan),
            // a Windows PC is outside the Linux test and switch-on sequence: it is never on, never the test machine
            mode: r.os === 'windows' ? 'off' : modeOf(r.mode, !!r.helper_applies, tests), testMachine: r.os !== 'windows' && r.mode === 'test',
            helperApplies: !!r.helper_applies,
            wantedVersion: Number(r.wanted_version), outsideRule: !!r.outside_rule, signIn: r.signin,
            canEndSessions: !!r.can_end_sessions, os: r.os === 'windows' ? 'windows' : 'linux',
            canWindowsHome: !!r.can_windows_home, windowsPlan: parse(r.windows_plan),
            equipmentId: r.equipment_id === null || r.equipment_id === undefined ? null : Number(r.equipment_id), equipmentName: r.equipment_name || null
        }));
    }

    const records = () => run(`SELECT a.*, u.status AS user_status, u.first_name, u.last_name, u.username, u.id AS person_id,
            u.group_id, u.account_type, u.password_hash,
            (SELECT GROUP_CONCAT(ur.role_id) FROM setup_user_roles ur WHERE ur.user_id = u.id) AS role_ids,
            EXISTS (SELECT 1 FROM setup_user_roles ur JOIN setup_roles r ON r.id = ur.role_id
                    WHERE ur.user_id = u.id AND r.role IN ('${ADMIN_ROLES.join("','")}')) AS is_admin
        FROM setup_linux_accounts a LEFT JOIN setup_users u ON u.id = a.user_id ORDER BY a.name`);

    // May this account be open? Its tick, and the person behind it still there and active.
    const enabledNow = (r) => !!r.wanted && (r.user_id === null || r.user_status === 'active');

    // The workstations this account is ticked to sign in to (its own, its group's, its roles').
    function tickedFor(r, ticks) {
        if (r.user_id === null) return [];
        const roles = String(r.role_ids || '').split(',').map(Number);
        return unique(ticks.filter((t) => (t.subject_type === 'user' && Number(t.subject_id) === Number(r.user_id))
            || (t.subject_type === 'group' && Number(t.subject_id) === Number(r.group_id))
            || (t.subject_type === 'role' && roles.includes(Number(t.subject_id)))).map((t) => t.machine_id)).sort();
    }

    // May this account sign in on this machine? Service accounts never.
    function signsIn(r, machine, ticks) {
        if (r.kind === 'service' || !enabledNow(r)) return false;
        if (machine.role === 'mff') return true;
        if (machine.role === 'server') return !!Number(r.is_admin);
        return tickedFor(r, ticks).includes(String(machine.id));
    }

    // What one machine should have. Servers (and the test machine) get every account; a workstation those ticked for
    // it, and those already there.
    function wantedFor(machine, report, list, set) {
        const there = new Set(((report && report.accounts) || []).map((a) => a.name));
        const everyone = SERVERS.includes(machine.role) || machine.mode === 'test';
        const v2 = Number(machine.wantedVersion) >= 2;
        const accounts = list
            .filter((r) => !Number(r.windows_only) && (there.has(r.name) || (enabledNow(r) && (everyone || signsIn(r, machine, set.ticks)))))
            .map((r) => {
                const signIn = signsIn(r, machine, set.ticks);
                // only to a machine that keeps outside accounts to this password and that MFF may change
                const password = r.kind === 'outside' && signIn && !!machine.outsideRule && machine.mode !== 'off'
                    && r.account_type === 'standard' && String(r.password_hash || '').startsWith('$2');
                return {
                    name: r.name,
                    uid: Number(r.uid),
                    kind: r.kind,
                    group: { name: r.group_name, gid: Number(r.gid) },
                    groups: r.kind === 'service' ? [] : set.managedGroups.map((g) => g.name),
                    enabled: enabledNow(r),
                    takeOver: !!r.taken_over,
                    reopen: !!r.reopen,
                    fullName: plainName(`${r.first_name || ''} ${r.last_name || ''}`),
                    shell: r.kind === 'service' ? '/usr/sbin/nologin' : '/bin/bash',
                    home: `${set.homeBase}/${r.name}`,
                    makeHome: machine.role === 'mff' && r.kind !== 'service',
                    ...(v2 ? { signIn } : {}),
                    ...(v2 && password ? { passwordHash: r.password_hash } : {})
                };
            });
        return {
            version: v2 ? 2 : 1, protected: protectedNames(set), managedGroups: set.managedGroups, accounts,
            ...(v2 ? { signInRule: machine.signIn || 'report' } : {})
        };
    }

    // ── Windows computers ──────────────────────────────────────────────────
    // A Windows computer is a separate path: it never has a Linux account, a Linux number or the Linux test. Its sign-in
    // is the person's campus login (their user name), checked by the campus sign-in server; MFF only says who may. Who
    // may is the two boxes of Resources -> Windows computers (core_linux_windows_access): "Users" and "Administrators".
    const peopleRows = () => run(`SELECT u.id AS user_id, u.username, u.first_name, u.last_name, u.group_id, u.status, u.registration_pending,
            (SELECT GROUP_CONCAT(ur.role_id) FROM setup_user_roles ur WHERE ur.user_id = u.id) AS role_ids,
            (SELECT GROUP_CONCAT(em.group_id) FROM setup_equipment_group_members em
                JOIN setup_equipment_groups eg ON eg.id = em.group_id AND eg.archived_at IS NULL WHERE em.user_id = u.id) AS equipment_ids,
            (SELECT GROUP_CONCAT(DISTINCT eg.equipment_id) FROM setup_equipment_group_members em
                JOIN setup_equipment_groups eg ON eg.id = em.group_id AND eg.archived_at IS NULL AND eg.equipment_id IS NOT NULL WHERE em.user_id = u.id) AS equipment_items,
            (SELECT a.kind FROM setup_linux_accounts a WHERE a.user_id = u.id) AS linux_kind
        FROM setup_users u`);
    // A person has a campus login unless their account here is an outside one (or a service).
    const hasCampusLogin = (p) => p.status === 'active' && !Number(p.registration_pending) && !['outside', 'service'].includes(p.linux_kind);
    const fullNameOf = (p) => plainName(`${p.first_name || ''} ${p.last_name || ''}`);

    // Does this box entry (a person, a group, an equipment group or a role) cover this person?
    const covers = (row, p) => (row.subject_type === 'user' && Number(row.subject_id) === Number(p.user_id))
        || (row.subject_type === 'group' && p.group_id !== null && p.group_id !== undefined && Number(row.subject_id) === Number(p.group_id))
        || (row.subject_type === 'equipment' && String(p.equipment_ids || '').split(',').map(Number).includes(Number(row.subject_id)))
        || (row.subject_type === 'role' && String(p.role_ids || '').split(',').map(Number).includes(Number(row.subject_id)));
    const SOURCE_ORDER = ['user', 'group', 'equipment', 'role'];
    // What a person may do on a Windows computer: { level: 'admin' | 'user', source } or null. Being in both boxes is
    // being an administrator. Nobody has access by being an MFF administrator or developer.
    // A computer attached to one piece of Lab equipment has no "Users" box: its users are the active members of that
    // equipment's groups that are not archived (the Administrators box works as before). What was in its Users box is kept
    // and comes back if the computer is detached.
    const equipmentOf = (machine, set) => ((set.pcEquipment || {})[String(machine.id)] ?? null);
    const inItem = (p, item) => String(p.equipment_items || '').split(',').filter(Boolean).map(Number).includes(Number(item));
    function accessOn(p, machine, set) {
        const item = equipmentOf(machine, set);
        const mine = (set.winAccess || []).filter((r) => String(r.machine_id) === String(machine.id) && covers(r, p) && (item === null || r.level === 'admin'));
        if (item !== null && inItem(p, item)) mine.push({ subject_type: 'equipment', level: 'user' });
        if (!mine.length) return null;
        const level = mine.some((r) => r.level === 'admin') ? 'admin' : 'user';
        const source = SOURCE_ORDER.find((s) => mine.some((r) => r.level === level && r.subject_type === s));
        return { level, source };
    }
    const allowedOnPc = (p, machine, set) => hasCampusLogin(p) && accessOn(p, machine, set) !== null;
    const adminOnPc = (p, machine, set) => allowedOnPc(p, machine, set) && accessOn(p, machine, set).level === 'admin';
    const byLogin = (people) => new Map(people.map((p) => [p.username, p]));
    const isWindows = (m) => m.os === 'windows';
    const mayChangeWindows = (machine) => machine.os === 'windows' && machine.helperApplies && machine.state === 'ready' && !machine.error && !!machine.plan;
    const windowsPeople = () => run('SELECT * FROM core_linux_windows_people');
    const heldBy = (report) => ((report && report.accounts) || []);

    // The whole list a computer should hold: those allowed (with admin), and everyone it holds who is not allowed (signIn
    // false: refused, the Windows account is kept). `rows`: core_linux_windows_people (who is being deleted). `hold`: logins
    // whose state must stay as the computer has it now (only the others are being changed).
    function wantedForWindows(machine, report, people, set, hold = null, rows = []) {
        const held = heldBy(report);
        const heldBy_ = new Map(held.map((a) => [a.name, a]));
        const deleting = new Set(rows.filter((r) => String(r.machine_id) === String(machine.id) && Number(r.deleting) && !Number(r.active)).map((r) => r.login));
        const known = byLogin(people);
        const out = [];
        const seen = new Set();
        for (const p of people) {
            const name = p.username;
            const now = heldBy_.get(name);
            const asHeld = !!(hold && hold.has(name));
            const signIn = asHeld ? !!now && now.signIn !== false : allowedOnPc(p, machine, set);
            if (!signIn && !now) continue;
            const admin = asHeld && now && typeof now.admin === 'boolean' ? now.admin : (asHeld ? !!now && now.signIn !== false && adminOnPc(p, machine, set) : signIn && adminOnPc(p, machine, set));
            seen.add(name);
            out.push({ mffUserId: Number(p.user_id), username: name, campusLogin: name, signIn, admin,
                ...(!signIn && !asHeld && deleting.has(name) ? { delete: true } : {}) });
        }
        // a person who is gone from MFF (deleted), or whom the computer holds under a name MFF does not know
        for (const a of held) {
            if (seen.has(a.name) || known.has(a.name)) continue;
            const kept = rows.find((r) => String(r.machine_id) === String(machine.id) && r.login === a.name);
            const asHeld = !!(hold && hold.has(a.name));
            out.push({ mffUserId: a.mffUserId !== undefined && a.mffUserId !== null ? a.mffUserId : (kept && kept.user_id !== null ? Number(kept.user_id) : null),
                username: a.username || a.name, campusLogin: a.campusLogin || a.name,
                signIn: asHeld ? a.signIn !== false : false, admin: asHeld ? a.admin === true : false,
                ...(!asHeld && deleting.has(a.name) ? { delete: true } : {}) });
        }
        out.sort((a, b) => (a.campusLogin < b.campusLogin ? -1 : 1));
        return { version: 3, os: 'windows', fullList: true, accounts: out };
    }

    const isMff = (m) => m.role === 'mff' && m.os !== 'windows';
    // The only things a Windows sign-in ever asks of the app server. Anything else (a shell change, a group, a lock) is
    // never done for it, and nothing here ever deletes or changes a Linux account, home folder or windows_home.
    const SAFE_STEPS = ['create', 'make-home', 'make-windows-home', 'close-login'];

    // What the app server (the machine with role 'mff') is asked for a person allowed on a Windows computer. An account
    // that is there is used as it is: only its home folder and windows_home are made where missing. One that is missing is
    // made: no login, only to hold the person's files for the computers. -> { entry } | { why, waiting }
    function windowsAccountState(mff, p, rows, set) {
        const there = (((mff && mff.report) || {}).accounts || []).find((a) => a.name === p.username);
        const record = rows.find((r) => Number(r.user_id) === Number(p.user_id));
        const home = `${set.homeBase}/${p.username}`;
        const noLogin = !there || !!(record && Number(record.windows_only));
        const base = {
            name: p.username, kind: 'university', enabled: true, takeOver: false, reopen: false, groups: [],
            fullName: fullNameOf(p), makeHome: true,
            ...(Number(mff.wantedVersion) >= 2 ? { signIn: !noLogin } : {}),
            ...(mff.canWindowsHome ? { windowsHome: true } : {})
        };
        if (there) {
            return { entry: { ...base, uid: Number(there.uid), group: { name: there.group, gid: Number(there.gid) },
                shell: there.shell || (noLogin ? '/usr/sbin/nologin' : '/bin/bash'), home: there.home || home } };
        }
        if (!record) {
            const why = noAccountWhy.get(Number(p.user_id));
            return why ? { why: `Account not yet made: ${why}` } : { why: 'Account not yet made: MFF has not recorded it yet.', waiting: true };
        }
        return { entry: { ...base, uid: Number(record.uid), group: { name: record.group_name, gid: Number(record.gid) }, shell: '/usr/sbin/nologin', home } };
    }
    const accountRequest = (mff, entries, set) => ({
        version: Number(mff.wantedVersion) >= 2 ? 2 : 1, protected: protectedNames(set), managedGroups: set.managedGroups, accounts: entries,
        ...(Number(mff.wantedVersion) >= 2 ? { signInRule: mff.signIn || 'report' } : {})
    });

    // What has to be done on the app server before this person may be let in -> { actions } | { why }
    function accountStep(mff, p, rows, set) {
        if (!mff) return { why: 'Account not yet made: the app server is not listed.', waiting: true };
        if (mff.state !== 'ready' || mff.error || !mff.report) return { why: `Account not yet made: ${mff.name} has not been read yet.`, waiting: true };
        // A protected account (the machine marks it, or it is in core's own list) is never made or changed there, and the
        // machine refuses to touch it at all. Letting its person sign in to a Windows computer changes nothing in it, so
        // where the account is already there the app server is asked for nothing but, where it offers it, the windows_home
        // folder. (The folder of the account MFF runs as is made by MFF itself: makeOwnWindowsHome.)
        const there = (mff.report.accounts || []).find((a) => a.name === p.username);
        if (there && (there.protected || protectedNames(set).includes(p.username))) {
            const offer = mff.windowsPlan && (mff.windowsPlan.accounts || []).find((a) => a.name === p.username);
            const steps = offer && offer.result === 'change' ? (offer.actions || []).map((a) => a.do) : [];
            const folderOnly = steps.every((a) => a === 'make-windows-home') && mff.canWindowsHome && mff.helperApplies;
            return { actions: folderOnly ? steps : [] };
        }
        if (!mff.canWindowsHome) return { why: `${mff.name} cannot make the windows_home folder yet.` };
        const state = windowsAccountState(mff, p, rows, set);
        if (state.why) return state;
        const entry = mff.windowsPlan && (mff.windowsPlan.accounts || []).find((a) => a.name === p.username);
        if (!entry) return { why: `Account not yet made: ${mff.name} has not been compared for ${p.username} yet.`, waiting: true };
        if (['conflict', 'refused'].includes(entry.result)) return { why: `${mff.name}: ${entry.reason || 'refused'}` };
        const actions = (entry.actions || []).map((a) => a.do);
        const odd = actions.filter((a) => !SAFE_STEPS.includes(a));
        if (odd.length) return { why: `${mff.name} would also ${odd.join(', ')}: a Windows sign-in never changes an account.` };
        if (actions.length && !mff.helperApplies) return { why: `${mff.name} only allows comparing.` };
        return { actions };
    }

    // The account MFF runs as is protected, so the machine module makes nothing for it, not even the windows_home folder
    // its Windows sign-in maps. On its own server MFF is that user: it makes the one empty folder itself, only if missing
    // and only in a home that user owns. Nothing of the account is created or changed.
    let ownHomeError = null;
    async function makeOwnWindowsHome(list, people, set, actor) {
        const mff = list.find(isMff);
        const p = people.find((x) => x.username === selfName);
        if (!p || !mff || !mff.canWindowsHome || !mff.helperApplies || mff.state !== 'ready' || mff.error) return;
        if (!list.some((m) => isWindows(m) && allowedOnPc(p, m, set))) return;
        const there = ((mff.report && mff.report.accounts) || []).find((a) => a.name === selfName);
        if (!there) return;
        const home = there.home || `${set.homeBase}/${selfName}`;
        const folder = `${home}/windows_home`;
        let made = false;
        let error = null;
        try {
            const at = await fs.stat(home);
            if (!at.isDirectory() || at.uid !== process.getuid()) throw new Error(`${home} is not a folder of ${selfName}`);
            try {
                await fs.mkdir(folder, { mode: 0o700 });
                made = true;
            } catch (err) {
                if (err.code !== 'EEXIST') throw err;
                if (!(await fs.lstat(folder)).isDirectory()) throw new Error(`${folder} is there but is not a folder`);
            }
        } catch (err) {
            error = short(err);
        }
        if (made || (error && error !== ownHomeError)) await logChange(actor, { name: selfName, machine: mff.name, actions: ['make-windows-home'] }, !error, error);
        ownHomeError = error;
    }

    // What would be done on the Windows computers: letting a person in (their account and folder on the app server first,
    // if missing), taking them off (the Windows account is kept), the administrator flag, or deleting them from the
    // computer on the administrator's button. `blocked`: who cannot be done, and why.
    function windowsPendingOf(list, people, set, rows, wrows) {
        const known = byLogin(people);
        const mff = list.find(isMff);
        const changes = [];
        const blocked = [];
        for (const m of list.filter(mayChangeWindows)) {
            const held = new Map(heldBy(m.report).map((a) => [a.name, a]));
            for (const entry of (m.plan.accounts || [])) {
                const p = known.get(entry.name);
                const mine = wrows.find((r) => String(r.machine_id) === String(m.id) && r.login === entry.name);
                const now = held.get(entry.name);
                if (['refused', 'conflict'].includes(entry.result)) { blocked.push({ machineId: m.id, machine: m.name, name: entry.name, reason: `${m.name}: ${entry.reason || 'refused'}` }); continue; }
                const planned = (entry.actions || []).map((a) => a.do);
                const enabled = !!p && allowedOnPc(p, m, set);
                const admin = enabled && adminOnPc(p, m, set);
                const wantsDelete = !!(mine && Number(mine.deleting) && !Number(mine.active)) && planned.includes('delete') && !enabled;
                const signChange = !wantsDelete && enabled !== (!!now && now.signIn !== false);
                // not yet seen on the computer as it should be: asked again, also where nothing differs on paper
                const confirmed = !!now && now.onPc === 'present';
                const unconfirmed = !wantsDelete && !!now && !confirmed;
                const step = enabled ? accountStep(mff, p, rows, set) : null;
                const account = (step && step.actions) || [];
                const adminChange = !wantsDelete && ((enabled && !!now && typeof now.admin === 'boolean' && now.admin !== admin)
                    || planned.includes('set-admin') || planned.includes('remove-admin'));
                if (!wantsDelete && !signChange && !adminChange && !unconfirmed && !account.length) continue;
                if (step && step.why && (signChange || !confirmed)) {
                    blocked.push({ machineId: m.id, machine: m.name, name: p.username, reason: step.why, waiting: !!step.waiting });
                    continue;
                }
                const actions = wantsDelete ? ['delete-from-computer']
                    : [...account, ...(signChange ? [enabled ? 'allow-sign-in' : 'refuse-sign-in'] : []),
                        ...(adminChange ? [admin ? 'make-administrator' : 'remove-administrator'] : [])];
                if (!actions.length) actions.push('confirm-on-computer');
                changes.push({ userId: p ? Number(p.user_id) : (mine && mine.user_id !== null ? Number(mine.user_id) : null), name: entry.name,
                    machineId: m.id, machine: m.name, actions, account, enabled, admin, delete: wantsDelete, os: 'windows' });
            }
        }
        return { changes, blocked };
    }
    const sigOf = (c) => c.actions.filter((x) => !SAFE_STEPS.includes(x)).join(',');       // what the computer is asked, not the app server's folder
    const failedKey = (machineId, name) => `${machineId}:${name}`;
    const windowsFailed = new Map();       // "machine:login" -> { sig, reason, at }: not tried again by itself for an hour
    const FAILED_FOR = 60 * 60 * 1000;
    // "machine:login" -> why core stopped waiting: not a failure, so it is shown as waiting and asked again at the next round
    const windowsUnknown = new Map();
    const windowsSaid = new Map();         // "machine:login" -> what the computer last answered while not there yet
    const windowsLogged = new Map();       // "machine:login" -> the last line recorded, so asking again is not recorded again

    // Keep core_linux_windows_people true to who may sign in now: who has access, and who has just lost it (with the date
    // and why). A person who is gone from MFF stays here by login, so they can still be shown and deleted. Nothing here
    // touches a Linux account, home folder or windows_home.
    async function reconcileWindows(machine, report, people, set) {
        const id = String(machine.id);
        const rows = await run('SELECT * FROM core_linux_windows_people WHERE machine_id = ?', [id]);
        const have = new Map(rows.map((r) => [r.login, r]));
        const byId = new Map(people.map((p) => [Number(p.user_id), p]));
        const now = new Map();
        for (const p of people) {
            const a = hasCampusLogin(p) ? accessOn(p, machine, set) : null;
            if (a) now.set(p.username, { p, ...a });
        }
        for (const [login, x] of now) {
            const r = have.get(login);
            const admin = x.level === 'admin' ? 1 : 0;
            if (!r) {
                await run('INSERT INTO core_linux_windows_people (machine_id, login, user_id, full_name, admin, source, active) VALUES (?, ?, ?, ?, ?, ?, 1)',
                    [id, login, Number(x.p.user_id), fullNameOf(x.p), admin, x.source]);
            } else {
                await run(`UPDATE core_linux_windows_people SET since = IF(active = 1, since, NOW()), user_id = ?, full_name = ?, admin = ?, source = ?, active = 1, why = NULL, deleting = 0
                    WHERE machine_id = ? AND login = ?`, [Number(x.p.user_id), fullNameOf(x.p), admin, x.source, id, login]);
            }
        }
        const whyLost = (person, source) => (!person ? 'deleted'
            : (person.status !== 'active' || Number(person.registration_pending) ? 'disabled' : (source === 'user' ? 'removed' : 'left')));
        for (const r of rows.filter((x) => Number(x.active) && !now.has(x.login))) {
            const person = (r.user_id !== null && byId.get(Number(r.user_id))) || null;
            await run('UPDATE core_linux_windows_people SET active = 0, why = ?, since = NOW(), admin = 0 WHERE machine_id = ? AND login = ?', [whyLost(person, r.source), id, r.login]);
        }
        // held by the computer but never recorded here (given before this list existed, or by hand)
        const known = byLogin(people);
        for (const a of heldBy(report)) {
            if (!a.name || have.has(a.name) || now.has(a.name)) continue;
            const person = known.get(a.name) || null;
            await run('INSERT INTO core_linux_windows_people (machine_id, login, user_id, full_name, admin, source, active, why) VALUES (?, ?, ?, ?, 0, ?, 0, ?)',
                [id, a.name, person ? Number(person.user_id) : (a.mffUserId === undefined ? null : a.mffUserId), person ? fullNameOf(person) : plainName(a.fullName || ''), 'user',
                    person ? whyLost(person, 'user') : 'deleted']);
        }
        // deleted from the computer: gone from what it holds
        if (report) {
            const heldNames = new Set(heldBy(report).map((a) => a.name));
            for (const r of rows.filter((x) => Number(x.deleting) && !Number(x.active) && !heldNames.has(x.login))) {
                await run('DELETE FROM core_linux_windows_people WHERE machine_id = ? AND login = ?', [id, r.login]);
            }
        }
    }

    // An account record for everyone allowed on a Windows computer who has none and is not on the app server yet. Where one
    // cannot be made, the reason is kept and shown in the computer's list.
    const noAccountWhy = new Map();        // user id -> why
    async function recordsForWindows(list, people, set, only) {
        const pcs = list.filter((m) => isWindows(m) && String(m.id) === String(only));
        const mff = list.find(isMff);
        if (!pcs.length || !mff || !mff.report) return 0;
        let made = 0;
        const rows = await records();
        const recorded = new Set(rows.filter((r) => r.user_id !== null).map((r) => Number(r.user_id)));
        const named = new Set(((mff.report && mff.report.accounts) || []).map((a) => a.name));
        for (const p of people) {
            if (recorded.has(Number(p.user_id)) || named.has(p.username) || !pcs.some((m) => allowedOnPc(p, m, set))) continue;
            const id = Number(p.user_id);
            try { await windowsAccountFor(id, null); noAccountWhy.delete(id); made += 1; } catch (err) { noAccountWhy.set(id, short(err)); }
        }
        return made;
    }

    async function checkOne(api, listed, list, set, people, windowsIds) {
        const [row] = await run('SELECT mode, signin, report FROM core_linux_machines WHERE machine_id = ?', [String(listed.id)]);
        const mode = modeOf(row && row.mode, listed.applyEnabled === true, await stored());
        const windows = listed.os === 'windows';
        const machine = { ...listed, mode, signIn: row ? row.signin : 'report', os: windows ? 'windows' : 'linux', ...(windows ? { role: 'workstation' } : {}) };
        const known = [machine.name || machine.id, machine.role, machine.state, machine.reason ? String(machine.reason).slice(0, 500) : null];
        await run(`INSERT INTO core_linux_machines (machine_id, name, role, state, reason, helper_applies, wanted_version, outside_rule, can_end_sessions, os, can_windows_home)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE name = VALUES(name), role = VALUES(role), state = VALUES(state), reason = VALUES(reason),
                helper_applies = VALUES(helper_applies), wanted_version = VALUES(wanted_version), outside_rule = VALUES(outside_rule),
                can_end_sessions = VALUES(can_end_sessions), os = VALUES(os), can_windows_home = VALUES(can_windows_home)`,
        [String(machine.id), ...known, machine.applyEnabled === true ? 1 : 0, Number(machine.wantedVersion) >= 2 ? 2 : 1,
            machine.outsideRule === true ? 1 : 0, machine.canEndSessions === true ? 1 : 0, machine.os, machine.windowsHome === true ? 1 : 0]);
        // the Lab item a Windows computer is attached to, as the machine module says (nothing said, or not a number: what is kept stays)
        if (windows && listed.equipmentId !== undefined) {
            const item = listed.equipmentId === null || listed.equipmentId === '' ? null : Number(listed.equipmentId);
            if (item === null || (Number.isInteger(item) && item > 0)) {
                await run('UPDATE core_linux_machines SET equipment_id = ?, equipment_name = ? WHERE machine_id = ?',
                    [item, item === null ? null : String(listed.equipmentName || '').slice(0, 255) || null, String(listed.id)]);
                set.pcEquipment = { ...(set.pcEquipment || {}) };
                if (item === null) delete set.pcEquipment[String(listed.id)]; else set.pcEquipment[String(listed.id)] = item;
            }
        }
        // who has lost access is noted at once, also while the computer cannot be asked (what it held is as last read)
        if (windows) await reconcileWindows(machine, null, people, set);
        if (machine.state !== 'ready') return;     // what it said before is kept
        try {
            const report = await within(api.check(machine.id), `${machine.name} (check)`);
            if (windows) await reconcileWindows(machine, report, people, set);
            const wrows = windows ? await windowsPeople() : [];
            const wanted = windows ? wantedForWindows(machine, report, people, set, null, wrows) : wantedFor(machine, report, list, set);
            const plan = await within(api.plan(machine.id, wanted), `${machine.name} (compare)`);
            // the app server is also asked about the people allowed on a Windows PC (their account and folder there)
            let windowsPlan = null;
            if (!windows && machine.role === 'mff') {
                const asMff = { ...machine, report, canWindowsHome: machine.windowsHome === true, wantedVersion: Number(machine.wantedVersion) >= 2 ? 2 : 1 };
                const entries = people.filter((p) => windowsIds.some((id) => allowedOnPc(p, { id }, set)))
                    .map((p) => windowsAccountState(asMff, p, list, set).entry).filter(Boolean);
                if (entries.length) windowsPlan = await within(api.plan(machine.id, accountRequest(asMff, entries, set)), `${machine.name} (compare)`);
            }
            await run('UPDATE core_linux_machines SET report = ?, plan = ?, windows_plan = ?, error = NULL, checked_at = NOW() WHERE machine_id = ?',
                [noHashes(JSON.stringify(report)), noHashes(JSON.stringify(plan, (key, value) => (key === 'passwordHash' ? undefined : value))),
                    windowsPlan ? noHashes(JSON.stringify(windowsPlan)) : null, String(machine.id)]);
        } catch (err) {
            await run('UPDATE core_linux_machines SET error = ? WHERE machine_id = ?', [short(err), String(machine.id)]);
        }
    }

    // Before the Windows computers are read: a sign-in tick from before the two boxes becomes a "Users" entry, and an entry for
    // a person, group, equipment group or role that no longer exists is dropped (a deleted person is kept by login in core_linux_windows_people).
    async function tidyWindowsAccess(listed) {
        const ids = listed.filter((m) => m.os === 'windows').map((m) => String(m.id));
        if (!ids.length) return;
        const marks = ids.map(() => '?').join(',');
        const ticks = await run(`SELECT subject_type, subject_id, machine_id FROM setup_linux_signin WHERE machine_id IN (${marks})`, ids);
        for (const t of ticks) {
            await run("INSERT IGNORE INTO core_linux_windows_access (machine_id, subject_type, subject_id, level, changed_by) VALUES (?, ?, ?, 'user', 'carried over')",
                [t.machine_id, t.subject_type, t.subject_id]);
            await run('DELETE FROM setup_linux_signin WHERE subject_type = ? AND subject_id = ? AND machine_id = ?', [t.subject_type, t.subject_id, t.machine_id]);
        }
        for (const [type, table] of Object.entries(SUBJECT_TABLE)) {
            await run(`DELETE FROM core_linux_windows_access WHERE subject_type = ? AND subject_id NOT IN (SELECT id FROM ${table})`, [type]);
        }
    }

    const windowsIdsOf = (listed) => listed.filter((m) => m.os === 'windows').map((m) => String(m.id));
    // Read one machine. The records, boxes and people are taken when its turn has come, so a read that had to wait never
    // writes back an older decision.
    const readMachine = (api, listed, windowsIds) => onMachine(listed.id, async () => {
        const [list, set, people] = await Promise.all([records(), setup(), peopleRows()]);
        await checkOne(api, listed, list, set, people, windowsIds);
    });

    // Read only these machines, now, without waiting for a read of all of them (which a machine that is off holds up).
    async function readOnly(pick) {
        const api = provider();
        if (!api) return;
        try {
            const listed = await within(api.machines(), 'The list of machines');
            await tidyWindowsAccess(listed);
            for (const machine of listed.filter(pick)) await readMachine(api, machine, windowsIdsOf(listed));
        } catch (err) {
            log().warn({ error: short(err) }, 'Linux accounts: a machine could not be read');
        }
    }

    async function checkAll() {
        const api = provider();
        if (!api) return;
        const listed = await within(api.machines(), 'The list of machines');
        await tidyWindowsAccess(listed);
        const windowsIds = windowsIdsOf(listed);
        for (const machine of listed) await readMachine(api, machine, windowsIds);
        // a machine no longer listed is remembered: accounts may be on it
        const ids = new Set(listed.map((m) => String(m.id)));
        for (const row of await run('SELECT machine_id FROM core_linux_machines')) {
            if (!ids.has(row.machine_id)) {
                await run("UPDATE core_linux_machines SET state = 'removed', reason = 'No longer listed' WHERE machine_id = ?", [row.machine_id]);
            }
        }
    }

    // One check at a time; a request made while one runs makes it go round once more.
    function check() {
        if (running) { again = true; return running; }
        running = (async () => {
            do {
                again = false;
                await checkAll();
            } while (again);
        })().catch((err) => log().warn({ error: short(err) }, 'Linux accounts: the machines could not be checked'))
            .finally(() => { running = null; });
        return running;
    }
    const checking = () => !!running;

    // Who may sign in to the Windows computers, from the database alone (no machine is asked): if it changed (somebody joined
    // or left a group or role, was disabled or deleted), the computers are brought into line without waiting for the next
    // regular compare.
    let seenWindows = null;
    async function windowsSignature() {
        const pcs = await run("SELECT machine_id FROM core_linux_machines WHERE os = 'windows'");
        if (!pcs.length) return '';
        const [people, set] = await Promise.all([peopleRows(), setup()]);
        return crypto.createHash('sha1').update(JSON.stringify(pcs.map((m) => [m.machine_id,
            people.filter((p) => allowedOnPc(p, { id: m.machine_id }, set)).map((p) => [p.username, adminOnPc(p, { id: m.machine_id }, set)]).sort()]))).digest('hex');
    }
    async function watchWindows() {
        const now = await windowsSignature();
        const changed = seenWindows !== null && now !== seenWindows;
        seenWindows = now;
        if (changed && provider()) await sync();
    }

    // The machines are read as soon as the machine module is there (shortly after start-up) and then every few minutes,
    // also on a site with no Linux account at all: that is how a Windows computer is found in the first place. Reading
    // changes nothing on any machine; changes are made only where they are allowed, as always.
    function start(everyMs = 5 * 60 * 1000, watchMs = 20 * 1000, firstMs = 20 * 1000) {
        const watcher = setInterval(() => { watchWindows().catch(() => { /* tried again next time */ }); }, watchMs);
        watcher.unref();
        const tick = async () => {
            try {
                if (provider()) await sync();
            } catch (_) { /* tried again next time */ }
        };
        const first = setTimeout(tick, firstMs);
        first.unref();
        const timer = setInterval(tick, everyMs);
        timer.unref();
        return timer;
    }

    // ── changing machines ──────────────────────────────────────────────────
    const mayChange = (machine) => machine.os !== 'windows' && machine.mode !== 'off' && machine.helperApplies && machine.state === 'ready' && !machine.error && !!machine.plan;
    // What a yes was given for: a new tick for a workstation needs a new one; a new password does not.
    const signature = (r, set) => crypto.createHash('sha1').update(JSON.stringify(
        [r.name, Number(r.uid), r.group_name, Number(r.gid), r.kind, enabledNow(r), r.kind === 'service' ? [] : set.managedGroups.map((g) => g.name), !!r.reopen,
            tickedFor(r, set.ticks), !!Number(r.is_admin)]
    )).digest('hex');

    // What would be done now, and which accounts are held back and why.
    function pendingOf(list, rows) {
        const targets = list.filter(mayChange);
        if (!targets.length) return { changes: [], blocked: [], hash: '' };
        const asked = list.filter((m) => m.os !== 'windows' && m.state === 'ready' && m.plan);
        const blocked = [];
        const changes = [];
        for (const record of rows.filter((r) => !Number(r.windows_only))) {     // a Windows-only account is not a Linux change
            const entries = asked.map((m) => ({ m, entry: (m.plan.accounts || []).find((a) => a.name === record.name) })).filter((x) => x.entry);
            const wanted = targets.map((m) => {
                const entry = (m.plan.accounts || []).find((a) => a.name === record.name);
                let actions = entry && entry.result === 'change' ? (entry.actions || []).map((a) => a.do) : [];
                // where the sign-in rule is enforced, letting in or shutting out is a change of its own
                const rule = m.signIn === 'enforce' && (m.plan.signIn || []).find((s) => s.name === record.name && s.allowed !== s.allowedNow);
                if (rule) actions.push(rule.allowed ? 'allow-sign-in' : 'refuse-sign-in');
                return { m, actions: unique(actions) };
            }).filter((x) => x.actions.length);
            if (!wanted.length) continue;
            let why = null;
            if (enabledNow(record)) {
                // every machine that is on is asked first: if one would refuse, nothing is made anywhere
                const refusal = entries.find((x) => ['conflict', 'refused'].includes(x.entry.result) || (x.entry.result === 'take-over' && !record.taken_over));
                if (refusal) why = `${refusal.m.name}: ${refusal.entry.reason || STOP_WORDS[refusal.entry.result]}`;
            }
            if (why) { blocked.push({ accountId: Number(record.id), name: record.name, reason: why }); continue; }
            for (const { m, actions } of wanted) {
                // an outside account never reaches a machine that could open it with someone else's university password
                if (record.kind === 'outside' && enabledNow(record) && !(m.outsideRule && m.wantedVersion >= 2)) {
                    blocked.push({ accountId: Number(record.id), name: record.name, reason: `${m.name}: outside accounts need the sign-in rule there first.` });
                    continue;
                }
                changes.push({
                    accountId: Number(record.id), name: record.name, machineId: m.id, machine: m.name,
                    actions, enabled: enabledNow(record)
                });
            }
        }
        const hash = changes.length
            ? crypto.createHash('sha1').update(JSON.stringify(changes.map((c) => [c.name, c.machineId, c.actions, c.enabled]).sort())).digest('hex')
            : '';
        return { changes, blocked, hash };
    }
    const STOP_WORDS = { conflict: 'a conflict', refused: 'a protected name', 'take-over': 'the account exists and has not been handed over' };

    const logChange = (actor, change, ok, error) => run(
        'INSERT INTO core_linux_log (actor, account, machine, actions, ok, error) VALUES (?, ?, ?, ?, ?, ?)',
        [actor, change.name, change.machine, change.actions.join(',').slice(0, 255), ok ? 1 : 0, error ? String(error).slice(0, 500) : null]);

    // Do these changes, the app's own server first (it makes the home folders). If an account fails somewhere, what
    // was just made for it is switched off again.
    async function perform(changes, actor) {
        const api = provider();
        if (!api || typeof api.apply !== 'function') throw new LinuxError(409, 'The machine module cannot make changes yet.');
        const [list, rows, set] = await Promise.all([machines(), records(), setup()]);
        const byId = new Map(list.map((m) => [m.id, m]));
        const order = unique(changes.map((c) => c.machineId)).sort((a, b) => (byId.get(a).role === 'mff' ? -1 : 0) - (byId.get(b).role === 'mff' ? -1 : 0));
        const failed = new Map();      // name -> reason
        const made = new Map();        // name -> [machine]
        // switching off: the job system goes first, and until it has, nothing is switched off
        for (const name of unique(changes.filter((c) => !c.enabled).map((c) => c.name))) {
            const record = rows.find((r) => r.name === name);
            if (!beforeDisable || !record || record.user_id === null) continue;
            try {
                await beforeDisable(Number(record.user_id));
            } catch (err) {
                failed.set(name, short(err));
            }
        }
        const held = new Set(failed.keys());
        for (const machineId of order) {
            const machine = byId.get(machineId);
            const todo = changes.filter((c) => c.machineId === machineId && !held.has(c.name) && !(c.enabled && failed.has(c.name)));
            if (!todo.length) continue;
            const names = new Set(todo.map((c) => c.name));
            if (machine.os === 'windows') continue;     // never: a Windows PC has its own path (performWindows)
            let answer = null, broke = null;
            try {
                answer = await onMachine(machineId, () => within(api.apply(machineId, wantedFor(machine, machine.report, rows.filter((r) => names.has(r.name)), set), { actor }),
                    `${machine.name} (change)`));
            } catch (err) {
                broke = short(err);
            }
            for (const change of todo) {
                const entry = answer && (answer.accounts || []).find((a) => a.name === change.name);
                const error = broke || (!entry ? 'No answer for this account' : entry.done === true && !entry.error ? null : entry.error || entry.reason || 'Not done');
                await logChange(actor, change, !error, error);
                if (error) failed.set(change.name, `${machine.name}: ${error}`);
                else if (change.actions.includes('create')) made.set(change.name, [...(made.get(change.name) || []), machine]);
            }
        }
        for (const name of failed.keys()) {
            for (const machine of made.get(name) || []) {
                const closed = wantedFor(machine, { accounts: [{ name }] }, rows.filter((r) => r.name === name).map((r) => ({ ...r, wanted: 0 })), set);
                const change = { name, machine: machine.name, actions: ['disable'] };
                try {
                    await onMachine(machine.id, () => within(api.apply(machine.id, closed, { actor }), `${machine.name} (change)`));
                    await logChange(actor, change, true, null);
                } catch (err) {
                    await logChange(actor, change, false, short(err));
                }
            }
            await run('UPDATE setup_linux_accounts SET approved = NULL WHERE name = ?', [name]);
        }
        return { done: changes.filter((c) => !failed.has(c.name)).length, failed: [...failed].map(([name, reason]) => ({ name, reason })) };
    }

    const oneAtATime = (work) => {
        const result = changing.then(work);
        changing = result.catch(() => {});
        return result;
    };

    // The administrator's yes to the changes listed under `expect` (the hash of what they saw).
    function apply(expect, by) {
        return oneAtATime(async () => {
            await check();
            const [list, rows, set] = await Promise.all([machines(), records(), setup()]);
            const pending = pendingOf(list, rows);
            if (!pending.hash || pending.hash !== expect) throw new LinuxError(409, 'The changes are no longer the ones you saw. Look at the list again.');
            for (const id of unique(pending.changes.map((c) => c.accountId))) {
                const record = rows.find((r) => Number(r.id) === id);
                await run('UPDATE setup_linux_accounts SET approved = ? WHERE id = ?', [signature(record, set), id]);
            }
            const result = await perform(pending.changes, (by && by.username) || 'administrator');
            const tried = unique(pending.changes.map((c) => c.machineId)).map((id) => list.find((m) => m.id === id)).filter((m) => m.mode === 'test');
            if (tried.length && !result.failed.length) {
                await store({ ...(await stored()), testPassed: true, ...(tried.some((m) => m.signIn === 'enforce') ? { signInTested: true } : {}) });
            }
            await check();
            return result;
        });
    }

    // What the Windows computers are told: the administrator's "Save and apply", or by itself when somebody joins or leaves a
    // shared group or role, is disabled or deleted. A person's account and folder on the app server come first, and only
    // for a person who needs them (a missing account, a missing windows_home); if that fails the person is not let in.
    // Nothing here reaches any other Linux machine, the Linux test is not involved, and a Linux account, home folder or
    // windows_home is never deleted or changed. -> { done, failed, results: [{ name, machine, state, reason }] }
    async function performWindows(changes, actor) {
        const api = provider();
        if (!api || typeof api.apply !== 'function') throw new LinuxError(409, 'The machine module cannot make changes yet.');
        const [list, people, set, rows, wrows] = await Promise.all([machines(), peopleRows(), setup(), records(), windowsPeople()]);
        const byId = new Map(list.map((m) => [m.id, m]));
        const mff = list.find(isMff);
        const failed = [];
        const results = [];
        const out = new Set();       // people whose account step failed or did not finish: not let in
        let done = 0;
        const fail = (change, reason) => {
            failed.push({ name: change.name, reason });
            results.push({ name: change.name, machineId: change.machineId, machine: change.machine, state: 'failed', reason });
            windowsFailed.set(failedKey(change.machineId, change.name), { sig: sigOf(change), reason, at: Date.now() });
            windowsUnknown.delete(failedKey(change.machineId, change.name));
        };
        const unknown = (change, reason) => {
            results.push({ name: change.name, machineId: change.machineId, machine: change.machine, state: 'waiting', reason });
            windowsUnknown.set(failedKey(change.machineId, change.name), reason);
            windowsFailed.delete(failedKey(change.machineId, change.name));
        };

        // 1. the account and the folder on the app server, once per person
        const needing = unique(changes.filter((c) => c.enabled && (c.account || []).length).map((c) => c.userId));
        if (needing.length) {
            const entries = [];
            for (const userId of needing) {
                const p = people.find((x) => Number(x.user_id) === userId);
                const state = p && mff ? windowsAccountState(mff, p, rows, set) : { why: 'Not known.' };
                if (state.entry) entries.push(state.entry);
                else {
                    out.add(p ? p.username : String(userId));
                    for (const c of changes.filter((x) => Number(x.userId) === userId)) fail(c, state.why);
                }
            }
            let answer = null, broke = null, unfinished = false;
            if (entries.length) {
                try {
                    if (!mff || !mff.helperApplies) throw new Error('The app server only allows comparing.');
                    answer = await onMachine(mff.id, () => within(api.apply(mff.id, accountRequest(mff, entries, set), { actor }), `${mff.name} (change)`));
                } catch (err) {
                    broke = short(err);
                    unfinished = !!err.unfinished;
                }
            }
            for (const entryOut of entries) {
                const result = answer && (answer.accounts || []).find((a) => a.name === entryOut.name);
                const error = broke || (!result ? 'No answer for this account' : result.done === true && !result.error ? null : result.error || result.reason || 'Not done');
                const mine = changes.filter((c) => c.name === entryOut.name);
                await logChange(actor, { name: entryOut.name, machine: mff.name, actions: (mine[0] && mine[0].account) || [] }, !error, error);
                if (error) {
                    out.add(entryOut.name);
                    for (const c of mine) (unfinished ? unknown(c, error) : fail(c, `${mff.name}: ${error}`));
                }
            }
        }

        // 2. the computers
        for (const machineId of unique(changes.map((c) => c.machineId))) {
            const machine = byId.get(machineId);
            if (!machine || machine.os !== 'windows') continue;
            const todo = changes.filter((c) => c.machineId === machineId && !out.has(c.name));
            if (!todo.length) continue;
            const names = new Set(todo.map((c) => c.name));
            // the computer keeps one whole list: it is sent in full, and what is not being changed stays as it has it
            const hold = new Set(people.map((p) => p.username).filter((n) => !names.has(n)));
            let answer = null, broke = null, unfinished = false;
            try {
                answer = await onMachine(machineId, () => within(api.apply(machineId, wantedForWindows(machine, machine.report, people, set, hold, wrows), { actor }), `${machine.name} (change)`));
            } catch (err) {
                broke = short(err);
                unfinished = !!err.unfinished;
            }
            for (const change of todo) {
                const entry = answer && (answer.accounts || []).find((a) => a.name === change.name);
                const error = broke || (!entry ? 'No answer for this account'
                    : entry.onPc === 'failed' || (entry.done !== true && entry.error) ? entry.error || entry.reason || 'Not done' : entry.error || null);
                // done only when the computer says it has read the account there as it should be
                const confirmed = !error && entry.done === true && entry.onPc === 'present';
                const said = confirmed ? null : error || entry.reason || NOT_CONFIRMED;
                const key = failedKey(machineId, change.name);
                const actions = change.actions.filter((a) => !SAFE_STEPS.includes(a));
                const line = `${confirmed}:${said}`;
                if (actions.join() !== 'confirm-on-computer' || windowsLogged.get(key) !== line) {
                    await logChange(actor, { ...change, actions: actions.length ? actions : change.actions }, confirmed, said);
                    windowsLogged.set(key, line);
                }
                if (unfinished) { unknown(change, error); continue; }
                if (error) { fail(change, `${machine.name}: ${error}`); continue; }
                windowsFailed.delete(key);
                windowsUnknown.delete(key);
                if (confirmed) { done += 1; windowsSaid.delete(key); } else windowsSaid.set(key, said);
                results.push({ name: change.name, machineId, machine: machine.name, state: confirmed ? 'done' : 'waiting', reason: said });
                if (change.delete && confirmed) await run('DELETE FROM core_linux_windows_people WHERE machine_id = ? AND login = ?', [machineId, change.name]);
            }
        }
        return { done, failed, results };
    }

    // On one Windows computer: everything that is waiting is sent (no second yes: the lists in the two boxes are the
    // decision). `force`: also what failed before. Call it inside forPc.
    async function syncPc(pc, { force = false, actor = null } = {}) {
        const api = provider();
        if (!api || typeof api.apply !== 'function') return null;
        const [first, people, set] = await Promise.all([machines(), peopleRows(), setup()]);
        if (await recordsForWindows(first, people, set, pc)) await readOnly(isMff);     // so that the app server has been asked about them
        const [list, rows, wrows] = await Promise.all([machines(), records(), windowsPeople()]);
        await makeOwnWindowsHome(list, people, set, actor || (force ? 'administrator' : 'automatic'));
        let changes = windowsPendingOf(list, people, set, rows, wrows).changes.filter((c) => String(c.machineId) === String(pc));
        if (!force) {
            changes = changes.filter((c) => {
                const f = windowsFailed.get(failedKey(c.machineId, c.name));
                return !f || f.sig !== sigOf(c) || Date.now() - f.at > FAILED_FOR;
            });
        }
        if (!changes.length) return null;
        return performWindows(changes, actor || (force ? 'administrator' : 'automatic'));
    }

    // By itself: every Windows computer that has something waiting, each in its own turn. -> was anything sent?
    async function syncWindows() {
        let sent = false;
        for (const pc of (await machines()).filter(isWindows)) {
            if (await forPc(pc.id, () => syncPc(pc.id))) sent = true;
        }
        return sent;
    }

    // What the administrator asks of one computer: only it and the app server are read, before and after the change.
    async function applyToPc(pc, actor) {
        await readOnly((m) => isMff(m) || String(m.id) === pc);
        const result = await syncPc(pc, { force: true, actor });
        if (!result) return { done: 0, failed: [], results: [] };
        await readOnly((m) => isMff(m) || String(m.id) === pc);
        return result;
    }

    // ── the two boxes of a Windows computer ────────────────────────────────
    const SUBJECT_TABLE = { user: 'setup_users', group: 'setup_groups', equipment: 'setup_equipment_groups', role: 'setup_roles' };
    const SUBJECT_WORDS = { user: 'person', group: 'group', equipment: 'equipment group', role: 'role' };
    const normBox = (list) => {
        const seen = new Set();
        return (Array.isArray(list) ? list : []).map((x) => ({ type: x && x.type, id: Number(x && x.id) }))
            .filter((x) => {
                if (!SUBJECT_TABLE[x.type] || !Number.isInteger(x.id) || x.id < 1) throw new LinuxError(400, 'Each entry in a box needs a type (user, group, equipment or role) and a number.');
                const key = `${x.type}:${x.id}`;
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
    };
    const auditWindows = (by, machine, kind, id, before, after) => run(
        `INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, page_key, subject_type, subject_id, old_value, new_value)
         VALUES (?, ?, 'core:linux', ?, ?, ?, ?, ?)`,
        [(by && by.id) || null, (by && by.username) || null, `windows:${machine.name}`.slice(0, 64), kind, id, before, after]);
    const windowsMachine = async (machineId) => {
        const machine = (await machines()).find((m) => m.id === String(machineId) && m.os === 'windows');
        if (!machine) throw new LinuxError(404, 'That is not a listed Windows computer.');
        return machine;
    };

    // Who is not yet as the boxes say on this computer, as the list under them shows it: blocked, failed or waiting.
    async function notDoneOn(machineId) {
        const [list, people, set, rows] = await Promise.all([machines(), peopleRows(), setup(), records()]);
        const computer = (await windowsOverview(list, people, set, rows)).computers.find((c) => c.id === String(machineId));
        if (!computer) return [];
        const said = ({ login, state, reason }) => ({ name: login, state, reason });
        return [
            ...computer.people.filter((p) => p.state !== 'done').map(said),
            ...computer.notAllowed.map((p) => ({ name: p.name, state: 'blocked', reason: p.reason })),
            // for somebody who lost access "blocked" is the wanted end: they cannot sign in
            ...computer.former.filter((p) => p.state !== 'blocked').map(said)
        ];
    }

    // "Save and apply": what is in the two boxes now becomes the list for this computer, and is applied. -> { changed, done,
    // failed, results, notDone } with a result for each person that was changed (done, waiting because the computer is off,
    // failed), and in notDone everyone who is not yet as the boxes say, with the reason.
    function saveWindowsAccess(machineId, input, by) {
        return whileSaving(String(machineId), async () => {
            const machine = await windowsMachine(machineId);
            const want = { admin: normBox(input && input.admins), user: normBox(input && input.users) };
            for (const x of [...want.admin, ...want.user]) {
                if (!(await run(`SELECT 1 FROM ${SUBJECT_TABLE[x.type]} WHERE id = ?`, [x.id])).length) throw new LinuxError(409, `The ${SUBJECT_WORDS[x.type]} you chose no longer exists. Look at the boxes again.`);
            }
            const before = await run('SELECT subject_type, subject_id, level FROM core_linux_windows_access WHERE machine_id = ?', [machine.id]);
            const stateOf = (rows, type, id) => (rows.some((r) => r.subject_type === type && Number(r.subject_id) === id && r.level === 'admin') ? 'admin'
                : (rows.some((r) => r.subject_type === type && Number(r.subject_id) === id && r.level === 'user') ? 'user' : null));
            const after = [...want.admin.map((x) => ({ ...x, level: 'admin' })), ...want.user.map((x) => ({ ...x, level: 'user' }))]
                .map((x) => ({ subject_type: x.type, subject_id: x.id, level: x.level }));
            const subjects = unique([...before, ...after].map((r) => `${r.subject_type}:${Number(r.subject_id)}`));
            const actor = (by && by.username) || 'administrator';
            let changed = 0;
            for (const key of subjects) {
                const [type, idText] = key.split(':');
                const id = Number(idText);
                const was = stateOf(before, type, id);
                const now = stateOf(after, type, id);
                const levelsBefore = before.filter((r) => r.subject_type === type && Number(r.subject_id) === id).map((r) => r.level).sort().join();
                const levelsAfter = after.filter((r) => r.subject_type === type && Number(r.subject_id) === id).map((r) => r.level).sort().join();
                if (levelsBefore === levelsAfter) continue;
                changed += 1;
                await run('DELETE FROM core_linux_windows_access WHERE machine_id = ? AND subject_type = ? AND subject_id = ?', [machine.id, type, id]);
                for (const r of after.filter((x) => x.subject_type === type && Number(x.subject_id) === id)) {
                    await run('INSERT INTO core_linux_windows_access (machine_id, subject_type, subject_id, level, changed_by) VALUES (?, ?, ?, ?, ?)', [machine.id, type, id, r.level, actor]);
                }
                if (was !== now) await auditWindows(by, machine, type, id, was, now);
            }
            if (changed) await logChange(actor, { name: 'the two boxes', machine: machine.name, actions: [`${changed} changed`] }, true, null);
            const result = await applyToPc(machine.id, actor);
            return { changed, ...result, notDone: await notDoneOn(machine.id) };
        });
    }

    // Who has access to one Windows computer, as the Windows computers page shows it, for a module to show (Fleet). -> { id, name,
    // groups: [{ id, kind: 'group'|'equipment'|'role', name, level: 'user'|'admin', memberNames }] (the groups in the boxes, and for
    // a computer attached to a Lab item its equipment groups, as users), users: [{ id, name, signIn }] (everybody who may sign in as
    // an ordinary user, however they got there), admins: [{ id, name, signIn }] (everybody who is an administrator there).
    // Names are first name first. signIn is false for somebody who cannot sign in (no campus login). 404 when not a Windows computer.
    async function windowsAccess(machineId) {
        const machine = await windowsMachine(machineId);
        const [list, people, set, rows] = await Promise.all([machines(), peopleRows(), setup(), records()]);
        const computer = (await windowsOverview(list, people, set, rows)).computers.find((c) => c.id === String(machine.id));
        if (!computer) throw new LinuxError(404, 'That is not a listed Windows computer.');
        const active = people.filter((p) => p.status === 'active' && !Number(p.registration_pending));
        const namesOf = (row) => active.filter((p) => covers(row, p)).map((p) => fullNameOf(p) || p.username).sort((a, b) => (a < b ? -1 : 1));
        const groups = [];
        for (const level of ['admin', 'user']) {
            for (const g of computer.boxes[level === 'admin' ? 'admins' : 'users']) {
                if (g.type === 'user') continue;
                if (level === 'user' && computer.equipment) continue; // its Users box is not used
                groups.push({ id: g.id, kind: g.type, name: g.label, level, memberNames: namesOf({ subject_type: g.type, subject_id: g.id }) });
            }
        }
        if (computer.equipment) {
            const found = await run('SELECT id, name FROM setup_equipment_groups WHERE equipment_id = ? AND archived_at IS NULL', [computer.equipment.id]);
            for (const g of found) groups.push({ id: Number(g.id), kind: 'equipment', name: g.name, level: 'user', memberNames: namesOf({ subject_type: 'equipment', subject_id: g.id }) });
        }
        const who = (level) => computer.people.filter((p) => p.level === level)
            .map((p) => ({ id: p.userId, name: p.name, signIn: p.state !== 'blocked' }));
        return { id: computer.id, name: computer.name, groups, users: who('user'), admins: who('admin') };
    }

    // The people and groups who administer one Lab item (coreApi.equipment.adminsOf): the item's own list, together with the
    // people and groups in the "Administrators" box of every Windows computer attached to the item (so what was set on the
    // Windows computers page shows too). -> { users: [{ id, name }], groups: [{ id, name }], computers: [{ id, name }] }, people
    // first name first, groups by name.
    async function equipmentAdmins(equipmentId) {
        const item = Number(equipmentId);
        if (!Number.isInteger(item) || item < 1) throw new LinuxError(400, 'That is not a piece of equipment.');
        const attached = (await machines()).filter((m) => m.os === 'windows' && m.equipmentId === item);
        const found = await run('SELECT subject_type, subject_id FROM core_equipment_admins WHERE equipment_id = ?', [item]);
        const boxes = attached.length
            ? await run(`SELECT subject_type, subject_id FROM core_linux_windows_access WHERE level = 'admin' AND subject_type IN ('user','group')
                AND machine_id IN (${attached.map(() => '?').join(',')})`, attached.map((m) => String(m.id)))
            : [];
        const ids = (type) => unique([...found, ...boxes].filter((r) => r.subject_type === type).map((r) => Number(r.subject_id)));
        const userIds = ids('user');
        const groupIds = ids('group');
        const users = userIds.length ? await run(`SELECT id, username, first_name, last_name FROM setup_users WHERE id IN (${userIds.map(() => '?').join(',')})`, userIds) : [];
        const groups = groupIds.length ? await run(`SELECT id, group_name FROM setup_groups WHERE id IN (${groupIds.map(() => '?').join(',')})`, groupIds) : [];
        const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        return {
            users: users.map((u) => ({ id: Number(u.id), name: fullNameOf(u) || u.username })).sort(byName),
            groups: groups.map((g) => ({ id: Number(g.id), name: g.group_name })).sort(byName),
            computers: attached.map((m) => ({ id: String(m.id), name: m.name || String(m.id) }))
        };
    }

    // Afterwards exactly these people and groups administer the item: the item's list is replaced, and on every Windows computer
    // attached to it the people and groups in the "Administrators" box become the same (other kinds of entry in a box, a role or
    // an equipment group, and the "Users" box are left as they are) and are applied as a save of the boxes does. By: the person
    // asking (history). No role check for an item with no Windows computer; where one is attached the box gives administrator
    // rights there, so only an administrator or developer may change it (403). 400 for bad numbers, 409 for a person or group that no
    // longer exists. -> what adminsOf gives, with `computers` as [{ id, name, changed, notDone }] for the ones that were saved.
    async function setEquipmentAdmins(equipmentId, input, by) {
        const item = Number(equipmentId);
        if (!Number.isInteger(item) || item < 1) throw new LinuxError(400, 'That is not a piece of equipment.');
        const list = (value, what) => {
            if (value === undefined || value === null) return [];
            if (!Array.isArray(value) || value.some((n) => !Number.isInteger(Number(n)) || Number(n) < 1)) throw new LinuxError(400, `The ${what} must be a list of numbers.`);
            return unique(value.map(Number));
        };
        const wantUsers = list(input && input.userIds, 'people');
        const wantGroups = list(input && input.groupIds, 'groups');
        for (const [type, ids] of [['user', wantUsers], ['group', wantGroups]]) {
            if (!ids.length) continue;
            const found = await run(`SELECT id FROM ${SUBJECT_TABLE[type]} WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
            if (found.length !== ids.length) throw new LinuxError(409, `A ${SUBJECT_WORDS[type]} you chose no longer exists. Look at the boxes again.`);
        }
        const now = await equipmentAdmins(item);
        const same = (have, want) => have.length === want.length && have.every((id) => want.includes(id));
        const unchanged = same(now.users.map((u) => u.id), wantUsers) && same(now.groups.map((g) => g.id), wantGroups);
        const attached = (await machines()).filter((m) => m.os === 'windows' && m.equipmentId === item);
        const actor = (by && by.username) || 'administrator';
        if (attached.length && !unchanged && !isAdministrator(by)) {
            throw new LinuxError(403, `${attached.map((m) => m.name || m.id).join(', ')} gives administrator rights, so only an administrator or developer can change who administers this equipment.`);
        }
        const before = await run('SELECT subject_type, subject_id FROM core_equipment_admins WHERE equipment_id = ?', [item]);
        await run('DELETE FROM core_equipment_admins WHERE equipment_id = ?', [item]);
        for (const [type, ids] of [['user', wantUsers], ['group', wantGroups]]) {
            for (const id of ids) await run('INSERT INTO core_equipment_admins (equipment_id, subject_type, subject_id, changed_by) VALUES (?, ?, ?, ?)', [item, type, id, actor]);
        }
        const had = (type, id) => before.some((r) => r.subject_type === type && Number(r.subject_id) === id);
        const wanted = (type, id) => (type === 'user' ? wantUsers : wantGroups).includes(id);
        const touched = unique([...before.map((r) => `${r.subject_type}:${Number(r.subject_id)}`), ...wantUsers.map((i) => `user:${i}`), ...wantGroups.map((i) => `group:${i}`)]);
        for (const key of touched) {
            const [type, text] = key.split(':');
            const id = Number(text);
            if (had(type, id) === wanted(type, id)) continue;
            await run(
                `INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, page_key, subject_type, subject_id, old_value, new_value)
                 VALUES (?, ?, 'core:equipment', ?, ?, ?, ?, ?)`,
                [(by && by.id) || null, (by && by.username) || null, `equipment-admins:${item}`.slice(0, 64), type, id, had(type, id) ? 'admin' : null, wanted(type, id) ? 'admin' : null]);
        }
        const saved = [];
        for (const m of attached) {
            const rows = await run('SELECT subject_type, subject_id, level FROM core_linux_windows_access WHERE machine_id = ?', [String(m.id)]);
            const box = (level, keep) => rows.filter((r) => r.level === level && keep(r)).map((r) => ({ type: r.subject_type, id: Number(r.subject_id) }));
            const admins = [...box('admin', (r) => r.subject_type !== 'user' && r.subject_type !== 'group'),
                ...wantUsers.map((id) => ({ type: 'user', id })), ...wantGroups.map((id) => ({ type: 'group', id }))];
            const result = await saveWindowsAccess(m.id, { admins, users: box('user', () => true) }, by);
            saved.push({ id: String(m.id), name: m.name || String(m.id), changed: result.changed, notDone: result.notDone });
        }
        return { ...(await equipmentAdmins(item)), computers: saved.length ? saved : [] };
    }

    // Re-work one computer's users from its equipment groups and Administrators box and apply them, as a box save does
    // (Fleet calls this after it has changed the computer's equipment). Same result as a save.
    function applyWindows(machineId, by) {
        return whileSaving(String(machineId), async () => {
            const machine = await windowsMachine(machineId);
            const result = await applyToPc(machine.id, (by && by.username) || 'administrator');
            return { changed: 0, ...result, notDone: await notDoneOn(machine.id) };
        });
    }

    // "Delete from this computer": a person who lost access is removed from the computer for good. Never touches a Linux
    // account, home folder or windows_home. Asked of the computer at once; where it is off, kept until it answers.
    function deleteWindowsPerson(machineId, login, by) {
        return whileSaving(String(machineId), async () => {
            const machine = await windowsMachine(machineId);
            const [row] = await run('SELECT * FROM core_linux_windows_people WHERE machine_id = ? AND login = ?', [machine.id, String(login || '')]);
            if (!row) throw new LinuxError(404, 'That person is not on the list of this computer.');
            if (Number(row.active)) throw new LinuxError(409, 'This person still has access. Take them out of the boxes first.');
            await run('UPDATE core_linux_windows_people SET deleting = 1 WHERE machine_id = ? AND login = ?', [machine.id, row.login]);
            windowsFailed.delete(failedKey(machine.id, row.login));
            await auditWindows(by, machine, 'user', row.user_id === null ? null : Number(row.user_id), row.why || 'removed', 'deleted');
            const result = await applyToPc(machine.id, (by && by.username) || 'administrator');
            return { ...result, notDone: (await notDoneOn(machine.id)).filter((p) => p.name === row.login) };
        });
    }

    // What the Windows computers tab shows.
    async function windowsOverview(list, people, set, rows) {
        const wrows = await windowsPeople();
        const pending = windowsPendingOf(list, people, set, rows, wrows);
        const [groups, roles, equipment] = await Promise.all([run('SELECT id, group_name FROM setup_groups'), run('SELECT id, role FROM setup_roles'),
            run('SELECT id, name, archived_at, equipment_id FROM setup_equipment_groups')]);
        const byId = new Map(people.map((p) => [Number(p.user_id), p]));
        const labelOf = (type, id) => {
            if (type === 'user') { const p = byId.get(Number(id)); return p ? `${fullNameOf(p) || p.username} (${p.username})` : null; }
            const found = { group: groups, role: roles, equipment }[type].find((x) => Number(x.id) === Number(id));
            if (!found) return null;
            if (type === 'equipment') return found.archived_at ? `${found.name} (archived)` : found.name;
            return type === 'group' ? found.group_name : found.role;
        };
        const computers = list.filter(isWindows).map((m) => {
            const held = new Map(heldBy(m.report).map((a) => [a.name, a]));
            const ready = m.state === 'ready' && !m.error && !!m.report;
            const away = m.error || m.reason || (m.state !== 'ready' ? `The computer is ${m.state}.` : 'The computer has not been read yet.');
            const box = (level) => (set.winAccess || []).filter((r) => String(r.machine_id) === String(m.id) && r.level === level)
                .map((r) => ({ type: r.subject_type, id: Number(r.subject_id), label: labelOf(r.subject_type, r.subject_id) })).filter((g) => g.label !== null)
                .sort((a, b) => (a.label < b.label ? -1 : 1));
            const noLogin = (set.winAccess || []).filter((r) => String(r.machine_id) === String(m.id) && r.subject_type === 'user')
                .map((r) => byId.get(Number(r.subject_id))).filter((p) => p && !hasCampusLogin(p))
                .map((p) => ({ name: p.username, reason: 'Has no campus login (an outside account, or not active), so cannot sign in here.' }));
            const mine = wrows.filter((r) => String(r.machine_id) === String(m.id));
            const of = (r) => ({ login: r.login, name: r.full_name || r.login, userId: r.user_id === null ? null : Number(r.user_id) });
            const people_ = mine.filter((r) => Number(r.active)).map((r) => {
                const now = held.get(r.login);
                const blockedBy = pending.blocked.find((b) => String(b.machineId) === String(m.id) && b.name === r.login);
                const failedBy = windowsFailed.get(failedKey(m.id, r.login));
                const toServer = pending.changes.some((c) => String(c.machineId) === String(m.id) && c.name === r.login && (c.account || []).length);
                let state = 'waiting';
                let reason = (now && now.reason) || windowsSaid.get(failedKey(m.id, r.login)) || NOT_CONFIRMED;
                if (blockedBy) { state = blockedBy.waiting ? 'waiting' : 'blocked'; reason = blockedBy.reason; }
                else if (failedBy) { state = 'failed'; reason = failedBy.reason; }
                else if (!ready) reason = away;
                else if (now && now.onPc === 'failed') state = 'failed';
                else if (now && now.onPc === 'present' && now.signIn !== false && (typeof now.admin !== 'boolean' || now.admin === !!Number(r.admin))) {
                    if (toServer) reason = 'Account not yet made: its folder on the app server is not there yet.';
                    else { state = 'done'; reason = null; }
                } else if (!m.helperApplies) reason = `${m.name} only allows comparing.`;
                const unknownWhy = windowsUnknown.get(failedKey(m.id, r.login));
                if (state === 'done') windowsUnknown.delete(failedKey(m.id, r.login));
                else if (state === 'waiting' && unknownWhy) reason = unknownWhy;
                if (state === 'done' && r.login === selfName && ownHomeError) { state = 'failed'; reason = `Their windows_home folder could not be made: ${ownHomeError}`; }
                return { ...of(r), level: Number(r.admin) ? 'admin' : 'user', via: r.source, state, reason };
            });
            const former = mine.filter((r) => !Number(r.active)).map((r) => {
                const now = held.get(r.login);
                const failedBy = windowsFailed.get(failedKey(m.id, r.login));
                let state = 'blocked';
                let reason = null;
                if (failedBy) { state = 'failed'; reason = failedBy.reason; }
                else if (Number(r.deleting)) { state = 'waiting'; reason = !ready ? away : (now && now.reason) || 'Being deleted from the computer.'; }
                else if (!ready) { state = 'waiting'; reason = away; }
                else if (now && now.onPc === 'failed') { state = 'failed'; reason = now.reason || 'Not done'; }
                else if (now && (now.signIn !== false || now.onPc !== 'present')) { state = 'waiting'; reason = now.reason || NOT_CONFIRMED_OFF; }
                if (state === 'waiting' && windowsUnknown.has(failedKey(m.id, r.login))) reason = windowsUnknown.get(failedKey(m.id, r.login));
                else if (state === 'blocked') windowsUnknown.delete(failedKey(m.id, r.login));
                return { ...of(r), why: r.why, since: r.since, state, reason, deleting: !!Number(r.deleting) };
            }).sort((a, b) => (a.since < b.since ? 1 : -1));
            // attached to one Lab item: its users are the active members of that item's equipment groups (not archived)
            const item = equipmentOf(m, set);
            const itemGroups = item === null ? [] : equipment.filter((g) => !g.archived_at && Number(g.equipment_id) === item);
            const equipmentLine = item === null ? null : {
                id: item, name: m.equipmentName || `Lab item ${item}`, groups: itemGroups.map((g) => g.name).sort(),
                users: people.filter((p) => p.status === 'active' && !Number(p.registration_pending) && inItem(p, item))
                    .map((p) => fullNameOf(p) || p.username).sort((a, b) => (a < b ? -1 : 1))
            };
            return {
                id: m.id, name: m.name, state: m.state, reason: ready ? null : away, saving: savingPcs.has(String(m.id)),
                equipment: equipmentLine,
                boxes: { admins: box('admin'), users: box('user') }, people: people_.sort((a, b) => (a.name < b.name ? -1 : 1)), former, notAllowed: noLogin
            };
        });
        return { computers, roles: roles.map((r) => ({ id: Number(r.id), name: r.role })) };
    }

    // For an equipment group's page: the computers the group is on, and how each active member stands there.
    async function equipmentComputers(groupId) {
        const id = Number(groupId);
        const [list, people, set, rows] = await Promise.all([machines(), peopleRows(), setup(), records()]);
        const [group] = await run('SELECT equipment_id, archived_at FROM setup_equipment_groups WHERE id = ?', [id]);
        const item = group && !group.archived_at && group.equipment_id !== null ? Number(group.equipment_id) : null;
        // a computer attached to a Lab item has no Users box: its box entries for users are not used
        const entries = (set.winAccess || []).filter((r) => r.subject_type === 'equipment' && Number(r.subject_id) === id
            && !(r.level === 'user' && equipmentOf({ id: r.machine_id }, set) !== null));
        const attached = item === null ? [] : Object.keys(set.pcEquipment || {}).filter((mid) => set.pcEquipment[mid] === item)
            .map((mid) => ({ machine_id: mid, level: 'user' }));
        entries.push(...attached.filter((a) => !entries.some((r) => String(r.machine_id) === a.machine_id)));
        if (!entries.length) return [];
        const members = people.filter((p) => p.status === 'active' && !Number(p.registration_pending)
            && covers({ subject_type: 'equipment', subject_id: id }, p));
        const standing = (computer, p) => {
            const at = { login: p.username, name: fullNameOf(p) || p.username };
            if (!hasCampusLogin(p)) return { ...at, state: 'blocked', reason: 'Has no campus login (an outside account), so cannot sign in to a Windows computer.' };
            const shown = computer.people.find((x) => x.login === p.username);
            return shown ? { ...at, state: shown.state, reason: shown.reason }
                : { ...at, state: 'waiting', reason: 'Not noted on this computer yet: it is read every few minutes.' };
        };
        const { computers } = await windowsOverview(list, people, set, rows);
        return computers.map((computer) => ({ computer, mine: entries.filter((r) => String(r.machine_id) === String(computer.id)) }))
            .filter((x) => x.mine.length)
            .map(({ computer, mine }) => ({
                id: computer.id, name: computer.name, level: mine.some((r) => r.level === 'admin') ? 'admin' : 'user',
                people: members.map((p) => standing(computer, p)).sort((a, b) => (a.name < b.name ? -1 : 1))
            }));
    }

    // Compare, then do on the machines that are "on" (modeOf) what already has its yes (a machine that was off, something
    // changed by hand) and what only switches an account off. Shutting someone out of a machine they can use now is
    // never done by itself: switching a rule to "enforce" must not lock anyone out before the list has had its yes.
    // The Windows PCs come first and on their own (syncWindows): they do not depend on the Linux test.
    function sync() {
        return oneAtATime(async () => {
            await check();
            try {
                if (await syncWindows()) await check();
            } catch (err) {
                log().warn({ error: short(err) }, 'Linux accounts: could not bring the Windows PCs up to date');
            }
            const api = provider();
            if (!api || typeof api.apply !== 'function' || !(await testPassed())) return;
            const [list, rows, set] = await Promise.all([machines(), records(), setup()]);
            const on = new Set(list.filter((m) => m.mode === 'on').map((m) => m.id));
            const approved = new Set(rows.filter((r) => r.approved && r.approved === signature(r, set)).map((r) => Number(r.id)));
            const changes = pendingOf(list, rows).changes.filter((c) => on.has(c.machineId)
                && (!c.enabled || (approved.has(c.accountId) && !c.actions.includes('refuse-sign-in'))));
            if (!changes.length) return;
            await perform(changes, 'automatic');
            await check();
        }).catch((err) => log().warn({ error: short(err) }, 'Linux accounts: could not bring the machines up to date'));
    }

    // Which machine changes are tried on first. There is one at most.
    const COMPARE_ONLY = 'This machine does not allow changes yet (its helper is in compare-only mode).';
    async function setTestMachine(machineId, chosen, by) {
        if (typeof chosen !== 'boolean') throw new LinuxError(400, 'Unknown setting');
        const machine = (await machines()).find((m) => m.id === String(machineId));
        if (!machine) throw new LinuxError(404, 'That machine is not listed.');
        if (machine.os === 'windows') throw new LinuxError(409, 'A Windows PC is never the test machine: it has its own list and does not take part in the Linux test.');
        if (chosen && !machine.helperApplies) throw new LinuxError(409, COMPARE_ONLY);
        if (chosen) await run("UPDATE core_linux_machines SET mode = 'off' WHERE mode = 'test'");
        await run('UPDATE core_linux_machines SET mode = ? WHERE machine_id = ?', [chosen ? 'test' : 'off', machine.id]);
        await logChange((by && by.username) || 'administrator', { name: '-', machine: machine.name, actions: [chosen ? 'set test' : 'unset test'] }, true, null);
    }

    async function setSignInRule(machineId, rule, by) {
        if (!SIGNIN.includes(rule)) throw new LinuxError(400, 'Unknown setting');
        const machine = (await machines()).find((m) => m.id === String(machineId));
        if (!machine) throw new LinuxError(404, 'That machine is not listed.');
        if (machine.os === 'windows') throw new LinuxError(409, 'A Windows PC has no sign-in rule to switch: the campus sign-in server decides each time.');
        if (rule === 'enforce') {
            if (machine.wantedVersion < 2) throw new LinuxError(409, 'This machine cannot apply sign-in rules yet.');
            if (!machine.helperApplies) throw new LinuxError(409, COMPARE_ONLY);
            if (machine.mode !== 'test' && !(await stored()).signInTested) throw new LinuxError(409, 'Try the sign-in rule on the test machine first.');
        }
        await run('UPDATE core_linux_machines SET signin = ? WHERE machine_id = ?', [rule, machine.id]);
        await logChange((by && by.username) || 'administrator', { name: '-', machine: machine.name, actions: [`sign-in ${rule}`] }, true, null);
    }

    // A home folder that is there with no account (MFF runs on the app server, so it can look) says which number its files
    // belong to: the new account takes that number, and nothing in the folder has to be changed. -> the number or null
    async function numberOfLeftHome(home, name, rows, reports) {
        let at;
        try {
            at = await fs.stat(home);
        } catch (err) {
            if (err.code === 'ENOENT') return null;
            throw err;
        }
        const other = takenBy(at.uid, name, rows, reports);
        if (!at.isDirectory() || at.uid < 1000 || at.uid > MAX_NUMBER || other) {
            throw new LinuxError(409, `${home} is there already and belongs to ${other || `number ${at.uid}`}: nothing was changed. It has to be sorted out by hand.`);
        }
        return at.uid;
    }

    // A person allowed on a Windows computer needs an account on the app server. One that is there is used as it is and
    // nothing is recorded; one that is on another machine gives its number; otherwise the account takes the number of the
    // home folder already there, or the next free one of MFF's own range. The main group is the one of the settings (or the
    // server's usual one), else a group of their own. Nothing is done on any machine here: this only records it. One at a
    // time, so that two people never get the same number.
    const windowsAccountFor = (userId, by) => inTurn('numbers', async () => {
        const list = await machines();
        const mff = list.find(isMff);
        if (!mff || !mff.report) throw new LinuxError(409, 'The app server has not been read yet.');
        const user = await person(userId);
        if ((mff.report.accounts || []).some((a) => a.name === user.username)) return;
        const rows = await run('SELECT * FROM setup_linux_accounts');
        if (rows.some((r) => Number(r.user_id) === Number(userId))) return;
        const looked = await candidate({ userId });
        if (looked.problems.length) throw new LinuxError(409, looked.problems.join(' '));
        const reports = list.filter((m) => m.report && m.os !== 'windows');
        const existing = looked.found[0];
        let number, group;
        if (existing) {
            number = existing.uid;
            group = { name: existing.group, gid: existing.gid };
        } else {
            const { homeBase } = await settings();
            number = (await numberOfLeftHome(`${homeBase}/${looked.name}`, looked.name, rows, reports)) || nextFree(rows, reports);
            group = looked.orgGroup || { name: looked.name, gid: number };
        }
        const result = await run(
            `INSERT INTO setup_linux_accounts (user_id, name, uid, group_name, gid, kind, wanted, taken_over, windows_only, updated_by)
             VALUES (?, ?, ?, ?, ?, 'university', 0, 0, 1, ?)`,
            [userId, looked.name, number, group.name, group.gid, (by && by.id) || null]);
        await audit(by, 'linux', Number(result.insertId), null, 'windows');
    });

    // May this person, group or role sign in to this workstation? (A Windows computer has its own two boxes.)
    async function setSignIn(kind, id, machineId, enabled, by) {
        const table = { user: 'setup_users', group: 'setup_groups', role: 'setup_roles' }[kind];
        if (!table || !Number.isInteger(id) || typeof enabled !== 'boolean') throw new LinuxError(400, 'kind, id, machine and enabled are needed');
        const machine = (await machines()).find((m) => m.id === String(machineId) && m.role === 'workstation');
        if (!machine) throw new LinuxError(404, 'That is not a listed workstation.');
        if (machine.os === 'windows') throw new LinuxError(409, 'Who may sign in to a Windows computer is set under Windows computers.');
        if (enabled && !(await run(`SELECT 1 FROM ${table} WHERE id = ?`, [id])).length) throw new LinuxError(404, `That ${kind} no longer exists.`);
        const result = await run(enabled
            ? 'INSERT IGNORE INTO setup_linux_signin (subject_type, subject_id, machine_id) VALUES (?, ?, ?)'
            : 'DELETE FROM setup_linux_signin WHERE subject_type = ? AND subject_id = ? AND machine_id = ?', [kind, id, machine.id]);
        if (!result.affectedRows) return false;
        await audit(by, kind, id, enabled ? null : 'signin', enabled ? 'signin' : null);
        await logChange((by && by.username) || 'administrator', { name: `${kind} ${id}`, machine: machine.name, actions: [enabled ? 'ticked sign-in' : 'unticked sign-in'] }, true, null);
        return true;
    }

    // A password changed in the app: an outside person's machines get the new one without waiting.
    async function passwordChanged(userId) {
        try {
            if (provider() && (await run("SELECT 1 FROM setup_linux_accounts WHERE user_id = ? AND kind = 'outside'", [userId])).length) sync();
        } catch (_) { /* the next regular compare does it */ }
    }

    // Where each of these people's accounts is on the servers: userId -> { recorded, wanted, name, machines:
    // [{ name, role, mode, has }] }, has null where the machine could not be read.
    async function onServers(userIds) {
        const [list, rows] = await Promise.all([machines(), records()]);
        const there = (m, name) => {
            if (m.state !== 'ready' || !m.plan) return null;
            const entry = (m.plan.accounts || []).find((a) => a.name === name);
            if (!entry) return false;
            // sign-in and password changes do not make a server unable to run this person's work
            return ['ok', 'directory'].includes(entry.result)
                || (entry.result === 'change' && !(entry.actions || []).some((a) => NEEDED_TO_RUN.includes(a.do)));
        };
        const found = new Map();
        for (const id of userIds) {
            const r = rows.find((x) => Number(x.user_id) === Number(id));
            found.set(Number(id), !r ? { recorded: false, wanted: false, machines: [] } : {
                recorded: true, wanted: enabledNow(r), name: r.name,
                machines: list.filter((m) => SERVERS.includes(m.role)).map((m) => ({ name: m.name, role: m.role, mode: m.mode, has: there(m, r.name) }))
            });
        }
        return found;
    }

    // ── what each account is on the servers ────────────────────────────────
    function stateOn(machine, record) {
        const at = { machine: machine.name };
        if (machine.state !== 'ready') return { ...at, result: 'waiting', reason: machine.reason || machine.state };
        if (machine.error) return { ...at, result: 'failed', reason: machine.error };
        if (!machine.plan) return { ...at, result: 'unchecked' };
        const entry = (machine.plan.accounts || []).find((a) => a.name === record.name);
        if (!entry) {
            const there = ((machine.report && machine.report.accounts) || []).some((a) => a.name === record.name);
            return { ...at, result: !enabledNow(record) && !there ? 'ready' : 'unchecked' };
        }
        const result = { ok: 'ready', directory: 'ready', change: 'change', 'take-over': 'take-over', conflict: 'conflict', refused: 'failed' }[entry.result] || 'unchecked';
        const actions = (entry.actions || []).map((a) => a.do);
        return { ...at, result, ...(entry.reason ? { reason: entry.reason } : {}), ...(actions.length ? { actions } : {}) };
    }

    const WORST = ['conflict', 'failed', 'take-over', 'waiting', 'change', 'unchecked'];
    function statusOf(record, list) {
        const details = list.filter((m) => SERVERS.includes(m.role) && !['unmanaged', 'removed'].includes(m.state))
            .map((m) => stateOn(m, record));
        const state = details.length ? WORST.find((w) => details.some((d) => d.result === w)) || 'ready' : 'unchecked';
        return { state, details };
    }

    // Where a switched-off account is still signed in: [{ machine, count, canEnd }].
    function openSessions(r, list) {
        if (enabledNow(r)) return [];
        return list.map((m) => ({ m, count: Number((m.plan?.accounts || []).find((a) => a.name === r.name)?.sessions) || 0 }))
            .filter((x) => x.count > 0)
            .map(({ m, count }) => ({ machineId: m.id, machine: m.name, count, canEnd: m.canEndSessions && mayChange(m) }));
    }

    // End the open sessions of one switched-off account, on a button press. Nothing else ever asks a machine to.
    function endSessions(accountId, by) {
        return oneAtATime(async () => {
            const api = provider();
            if (!api || typeof api.apply !== 'function') throw new LinuxError(409, 'The machine module cannot make changes yet.');
            await check();
            const [list, rows, set] = await Promise.all([machines(), records(), setup()]);
            const record = rows.find((r) => Number(r.id) === accountId);
            if (!record) throw new LinuxError(404, 'That account is not recorded.');
            const targets = openSessions(record, list).filter((s) => s.canEnd);
            if (!targets.length) throw new LinuxError(409, 'There are no open sessions that MFF may end for this account.');
            if (beforeDisable && record.user_id !== null) {
                try {
                    await beforeDisable(Number(record.user_id));
                } catch (err) {
                    throw new LinuxError(409, short(err));
                }
            }
            const actor = (by && by.username) || 'administrator';
            const failed = [];
            for (const target of targets) {
                const machine = list.find((m) => m.id === target.machineId);
                const wanted = wantedFor(machine, { accounts: [{ name: record.name }] }, [record], set);
                wanted.accounts = wanted.accounts.map((a) => ({ ...a, endSessions: true }));
                let error = null;
                try {
                    const answer = await onMachine(machine.id, () => within(api.apply(machine.id, wanted, { actor }), `${machine.name} (change)`));
                    const entry = (answer.accounts || []).find((a) => a.name === record.name);
                    error = !entry ? 'No answer for this account' : entry.done === true && !entry.error ? null : entry.error || entry.reason || 'Not done';
                } catch (err) {
                    error = short(err);
                }
                await logChange(actor, { name: record.name, machine: machine.name, actions: ['end-sessions'] }, !error, error);
                if (error) failed.push({ name: machine.name, reason: error });
            }
            await check();
            return { done: targets.length - failed.length, failed };
        });
    }

    // Machines the machine module no longer lists that still hold accounts it made.
    async function removedMachines() {
        const api = provider();
        if (!api || typeof api.removed !== 'function') return [];
        try {
            // only a list for the page, not work on a machine: the page does not wait long for it
            return (await within(api.removed(), 'removed machines', Math.min(timeoutMs, 60000))) || [];
        } catch (_) {
            return [];
        }
    }

    async function overview() {
        const [list, rows, set, grants, people] = await Promise.all([
            machines(), records(), settings(),
            run('SELECT subject_type, subject_id FROM setup_linux_grants'),
            run(`SELECT u.id, u.group_id, ur.role_id, g.group_name, r.role FROM setup_users u
                 LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
                 LEFT JOIN setup_roles r ON r.id = ur.role_id
                 LEFT JOIN setup_groups g ON g.id = u.group_id
                 WHERE u.status = 'active' AND u.registration_pending = 0`)
        ]);
        const groups = grants.filter((g) => g.subject_type === 'group').map((g) => Number(g.subject_id));
        const roles = grants.filter((g) => g.subject_type === 'role').map((g) => Number(g.subject_id));
        const ticks = (await setup()).ticks.map((x) => ({ kind: x.subject_type, id: Number(x.subject_id), machineId: x.machine_id }));
        const wishedBy = {};
        const signInFrom = {};      // userId -> machineId -> which group or role lets them in
        for (const p of people) {
            for (const x of ticks) {
                const label = (x.kind === 'group' && p.group_id !== null && x.id === Number(p.group_id) && `group ${p.group_name}`)
                    || (x.kind === 'role' && p.role_id !== null && x.id === Number(p.role_id) && `role ${p.role}`);
                if (!label) continue;
                const mine = (signInFrom[p.id] = signInFrom[p.id] || {});
                mine[x.machineId] = unique([...(mine[x.machineId] || []), label]);
            }
            const from = [];
            if (p.group_id !== null && groups.includes(Number(p.group_id))) from.push(`group ${p.group_name}`);
            if (p.role_id !== null && roles.includes(Number(p.role_id))) from.push(`role ${p.role}`);
            if (from.length) wishedBy[p.id] = unique([...(wishedBy[p.id] || []), ...from]);
        }
        return {
            checking: checking(),
            settings: set,
            canApply: typeof provider()?.apply === 'function',
            testPassed: await testPassed(),
            signInTested: !!(await stored()).signInTested,
            pending: pendingOf(list, rows),
            windows: await windowsOverview(list, await peopleRows(), await setup(), rows),
            signInTicks: ticks.filter((x) => !list.some((m) => isWindows(m) && m.id === x.machineId)),
            signInFrom,
            // what the sign-in rule would change, on the machines that only report it
            signInReport: list.filter((m) => m.os !== 'windows' && m.signIn !== 'enforce' && m.plan).flatMap((m) => (m.plan.signIn || [])
                .filter((x) => x.allowed !== x.allowedNow)
                .map((x) => ({ machine: m.name, name: x.name, allowed: !!x.allowed, reason: x.reason || null }))),
            machines: list.map(({ report, plan, windowsPlan, ...m }) => ({ ...m, accounts: report ? (report.accounts || []).length : null })),
            accounts: rows.map((r) => ({
                id: Number(r.id), userId: r.user_id === null ? null : Number(r.user_id), name: r.name, uid: Number(r.uid),
                group: r.group_name, gid: Number(r.gid), kind: r.kind, wanted: !!r.wanted, takenOver: !!r.taken_over,
                personGone: r.user_id !== null && r.person_id === null,
                windowsOnly: !!Number(r.windows_only),
                status: Number(r.windows_only) ? { state: 'windows', details: [] } : statusOf(r, list),
                sessions: Number(r.windows_only) ? [] : openSessions(r, list)
            })),
            removedMachines: await removedMachines(),
            grants: { groups, roles },
            wishedBy
        };
    }

    // ── one account ────────────────────────────────────────────────────────
    async function person(userId) {
        const [user] = await run('SELECT id, username, first_name, last_name, status, registration_pending FROM setup_users WHERE id = ?', [userId]);
        if (!user) throw new LinuxError(404, 'That user no longer exists.');
        if (user.registration_pending) throw new LinuxError(409, 'This registration is waiting for approval.');
        return user;
    }

    // What the machines already have under a name, and whether MFF may record it.
    async function candidate({ userId = null, name = '' }) {
        const user = userId === null ? null : await person(userId);
        const wanted = user ? user.username : String(name).trim();
        const [list, rows, set] = await Promise.all([machines(), run('SELECT * FROM setup_linux_accounts'), settings()]);
        const record = rows.find((r) => (user ? Number(r.user_id) === Number(user.id) : r.name === wanted)) || null;
        const reports = list.filter((m) => m.report && m.os !== 'windows');
        const found = reports.flatMap((m) => (m.report.accounts || []).filter((a) => a.name === wanted).map((a) => ({
            machine: m.name, uid: Number(a.uid), gid: Number(a.gid), group: a.group, fullName: a.fullName || '', protected: a.protected || null
        })));
        const problems = [];
        if (!NAME_RULE.test(wanted)) problems.push('This user name cannot be a Linux name: small letters, digits, ". _ -", starting with a letter, at most 32.');
        if (protectedNames(set).includes(wanted)) problems.push('This name is protected: MFF never manages it.');
        for (const f of found.filter((x) => x.protected)) problems.push(`Protected on ${f.machine}: ${f.protected}.`);
        if (!record && rows.some((r) => r.name === wanted)) problems.push('A Linux account of this name is already recorded for someone else.');
        const numbers = unique(found.map((f) => f.uid));
        if (numbers.length > 1) {
            problems.push(`Different numbers on different machines (${found.map((f) => `${f.machine}: ${f.uid}`).join(', ')}). It must be renumbered by hand first.`);
        }
        if (unique(found.map((f) => f.gid)).length > 1) {
            problems.push(`Different main groups on different machines (${found.map((f) => `${f.machine}: ${f.gid}`).join(', ')}).`);
        }
        if (!record && numbers.length === 1) {
            const other = takenBy(numbers[0], wanted, rows, reports);
            if (other) problems.push(`The number ${numbers[0]} also belongs to ${other}.`);
        }
        return { name: wanted, recorded: !!record, found, problems, machinesRead: reports.length, orgGroup: set.orgGroup };
    }

    // Who else holds this number, in the register or on a machine.
    function takenBy(uid, name, rows, reports) {
        const recorded = rows.find((r) => Number(r.uid) === uid && r.name !== name);
        if (recorded) return `${recorded.name} (recorded)`;
        for (const m of reports) {
            const there = (m.report.accounts || []).find((a) => Number(a.uid) === uid && a.name !== name);
            if (there) return `${there.name} on ${m.name}`;
        }
        return null;
    }

    function nextFree(rows, reports) {
        const used = new Set([
            ...rows.flatMap((r) => [Number(r.uid), Number(r.gid)]),
            ...reports.flatMap((m) => [
                ...(m.report.accounts || []).flatMap((a) => [Number(a.uid), Number(a.gid)]),
                ...(m.report.groups || []).map((g) => Number(g.gid))
            ])
        ]);
        for (let n = RANGE.first; n <= RANGE.last; n += 1) if (!used.has(n)) return n;
        throw new LinuxError(409, 'No free number is left in the range for MFF accounts.');
    }

    const audit = (by, subjectType, subjectId, before, after) => run(
        `INSERT INTO core_grant_changes (changed_by, changed_by_username, module_id, subject_type, subject_id, old_value, new_value)
         VALUES (?, ?, 'core:linux', ?, ?, ?, ?)`,
        [(by && by.id) || null, (by && by.username) || null, subjectType, subjectId, before, after]);

    // Give a person (userId) or a service account (name) a Linux account. An existing one needs takeOver: true.
    async function add({ userId = null, name = '', kind, uid, takeOver = false }, by) {
        if (!KINDS.includes(kind) || (userId === null) !== (kind === 'service')) throw new LinuxError(400, 'Choose the kind of account.');
        const looked = await candidate({ userId, name });
        if (looked.recorded) throw new LinuxError(409, 'This account is already recorded.');
        if (looked.problems.length) throw new LinuxError(409, looked.problems.join(' '));
        const [list, rows] = await Promise.all([machines(), run('SELECT * FROM setup_linux_accounts')]);
        const reports = list.filter((m) => m.report && m.os !== 'windows');
        if (!reports.length) throw new LinuxError(409, 'No machine has been checked yet. Check the machines first, so that an existing account is not given a second number.');
        let number, group;
        const existing = looked.found[0];
        if (existing) {
            if (takeOver !== true) throw new LinuxError(409, 'This account exists already: say that MFF may take it over.');
            number = existing.uid;
            group = { name: existing.group, gid: existing.gid };
        } else if (kind === 'university') {
            number = Number(uid);
            if (!Number.isInteger(number) || number < 1000 || number > MAX_NUMBER || (number >= RANGE.first && number <= RANGE.last)) {
                throw new LinuxError(400, 'Type the person\'s university number (1000 or more, and not in the range MFF gives out itself).');
            }
            const other = takenBy(number, looked.name, rows, reports);
            if (other) throw new LinuxError(409, `The number ${number} belongs to ${other}.`);
            if (!looked.orgGroup) throw new LinuxError(409, 'Set the main group of university accounts first (Linux settings).');
            group = looked.orgGroup;
        } else {
            number = nextFree(rows, reports);
            group = { name: looked.name, gid: number };
        }
        let result;
        try {
            result = await run(
                `INSERT INTO setup_linux_accounts (user_id, name, uid, group_name, gid, kind, taken_over, updated_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [userId, looked.name, number, group.name, group.gid, kind, existing ? 1 : 0, (by && by.id) || null]);
        } catch (err) {
            if (err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY')) throw new LinuxError(409, 'That name or number has just been recorded. Reload and look again.');
            throw err;
        }
        await audit(by, 'linux', Number(result.insertId), null, existing ? 'take-over' : 'yes');
        return { id: Number(result.insertId), name: looked.name, uid: number };
    }

    // { wanted } the tick; { takeOver: true } / { reopen: true } the administrator's yes for this one account.
    async function change(id, { wanted, takeOver, reopen }, by) {
        const [record] = await run('SELECT * FROM setup_linux_accounts WHERE id = ?', [id]);
        if (!record) throw new LinuxError(404, 'That account is not recorded.');
        const next = {
            wanted: wanted === undefined ? !!record.wanted : wanted === true,
            taken_over: !!record.taken_over || takeOver === true,
            reopen: reopen === true || (!!record.reopen && wanted !== false)
        };
        // Linux access given to a person who only had a Windows sign-in: the same account, now a login account
        const stillWindowsOnly = !!Number(record.windows_only) && !next.wanted;
        await run('UPDATE setup_linux_accounts SET wanted = ?, taken_over = ?, reopen = ?, windows_only = ?, updated_by = ? WHERE id = ?',
            [next.wanted ? 1 : 0, next.taken_over ? 1 : 0, next.reopen ? 1 : 0, stillWindowsOnly ? 1 : 0, (by && by.id) || null, id]);
        if (next.wanted !== !!record.wanted) await audit(by, 'linux', Number(id), record.wanted ? 'yes' : 'no', next.wanted ? 'yes' : 'no');
        if (takeOver === true && !record.taken_over) await audit(by, 'linux', Number(id), null, 'take-over');
        if (reopen === true && !record.reopen) await audit(by, 'linux', Number(id), null, 're-open');
    }

    // A tick on a group or role: its members are listed as "to be added" until each one is confirmed.
    async function setGrant(kind, id, enabled, by) {
        if (!['group', 'role'].includes(kind) || !Number.isInteger(id) || typeof enabled !== 'boolean') {
            throw new LinuxError(400, 'kind, id and enabled are needed');
        }
        const table = kind === 'group' ? 'setup_groups' : 'setup_roles';
        if (!(await run(`SELECT 1 FROM ${table} WHERE id = ?`, [id])).length) throw new LinuxError(404, `That ${kind} no longer exists.`);
        const before = (await run('SELECT 1 FROM setup_linux_grants WHERE subject_type = ? AND subject_id = ?', [kind, id])).length > 0;
        if (before === enabled) return false;
        await run(enabled
            ? 'INSERT IGNORE INTO setup_linux_grants (subject_type, subject_id) VALUES (?, ?)'
            : 'DELETE FROM setup_linux_grants WHERE subject_type = ? AND subject_id = ?', [kind, id]);
        await audit(by, kind, id, before ? 'yes' : null, enabled ? 'yes' : null);
        return true;
    }

    return {
        registerProvider, available: () => !!provider(), settings, saveSettings, machines, wantedFor, check, checking, start,
        overview, equipmentComputers, applyWindows, windowsAccess, equipmentAdmins, setEquipmentAdmins, candidate, add, change, setGrant, setTestMachine, apply, watchWindows, forgetWindowsFailures: () => { windowsFailed.clear(); windowsUnknown.clear(); windowsSaid.clear(); windowsLogged.clear(); noAccountWhy.clear(); }, saveWindowsAccess, deleteWindowsPerson, sync, setSignInRule, setSignIn, passwordChanged,
        onServers, logChange, setBeforeDisable, endSessions
    };
}

const shared = createLinuxRegister({
    pool: {
        query: (...a) => require('../config/database').query(...a)
    },
    getModules: () => require('./moduleRegistry').getModules()
});

module.exports = { ensureLinuxSchema, createLinuxRegister, LinuxError, RANGE, ...shared };
