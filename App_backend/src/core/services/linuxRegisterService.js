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
// A Windows PC (the machine entry says os: 'windows'; always a workstation) is a separate path. It has no account made
// on it and takes no part in anything Linux: it is never the test machine, a yes for it never sets "test passed" or
// switches a Linux machine on, and a person allowed there gets no Linux account (none is read or written). The machine
// module only keeps the list of people who may sign in; the sign-in itself is checked by the campus sign-in server.
// Core sends it [{ mffUserId, username, campusLogin, signIn }] for the people ticked for it (the campus login is the
// user name; an outside person has none), no number, home folder or password. Letting a person in needs the
// administrator's yes for that person on that PC (core_linux_windows_yes); taking them off needs none.
//
// Rules: nothing existing is managed until an administrator hands it over; an existing account keeps its number; a
// number is never reused (records are never deleted); a name that is protected is never recorded.
const os = require('os');
const crypto = require('crypto');

const NAME_RULE = /^[a-z_][a-z0-9_.-]{0,31}$/;
const GROUP_RULE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const PATH_RULE = /^(\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/;
const RANGE = { first: 1100000, last: 1199999 };      // numbers MFF gives itself: outside people and service accounts
const MAX_NUMBER = 4294967294;
const KINDS = ['university', 'outside', 'service'];
const SERVERS = ['mff', 'server'];
const TIMEOUT_MS = 60000;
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
    "ALTER TABLE setup_linux_accounts ADD COLUMN IF NOT EXISTS windows_only TINYINT(1) NOT NULL DEFAULT 0",
    `CREATE TABLE IF NOT EXISTS setup_linux_signin (
        subject_type ENUM('user','group','role') NOT NULL,
        subject_id BIGINT NOT NULL,
        machine_id VARCHAR(64) NOT NULL,
        PRIMARY KEY (subject_type, subject_id, machine_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_linux_windows_yes (
        machine_id VARCHAR(64) NOT NULL,
        user_id BIGINT NOT NULL,
        approved_by VARCHAR(50) NULL,
        approved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (machine_id, user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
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

    function within(promise, what) {
        let timer;
        const late = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
        });
        return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
    }

    // ── settings ───────────────────────────────────────────────────────────
    async function settings() {
        const [row] = await run('SELECT value FROM core_linux_settings WHERE id = 1');
        const { testPassed, signInTested, ...saved } = (row && parse(row.value)) || {};
        return { ...DEFAULTS, ...saved };
    }

    const stored = async () => {
        const [row] = await run('SELECT value FROM core_linux_settings WHERE id = 1');
        return (row && parse(row.value)) || {};
    };
    const store = (value) => run('INSERT INTO core_linux_settings (id, value) VALUES (1, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [JSON.stringify(value)]);
    const testPassed = async () => !!(await stored()).testPassed;
    // the settings with who is ticked to sign in where
    const setup = async () => ({ ...(await settings()), ticks: await run('SELECT subject_type, subject_id, machine_id FROM setup_linux_signin') });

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
            canWindowsHome: !!r.can_windows_home, windowsPlan: parse(r.windows_plan)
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

    // ── Windows PCs ────────────────────────────────────────────────────────
    // A Windows PC is a separate path: it never has a Linux account, a Linux number or the Linux test, and nothing here
    // reads or writes setup_linux_accounts. Its sign-in is the person's campus login (their user name), checked by the
    // campus sign-in server; MFF only says who may.
    const peopleRows = () => run(`SELECT u.id AS user_id, u.username, u.first_name, u.last_name, u.group_id, u.status, u.registration_pending,
            (SELECT GROUP_CONCAT(ur.role_id) FROM setup_user_roles ur WHERE ur.user_id = u.id) AS role_ids,
            (SELECT a.kind FROM setup_linux_accounts a WHERE a.user_id = u.id) AS linux_kind
        FROM setup_users u`);
    // A person has a campus login unless their account here is an outside one (or a service).
    const hasCampusLogin = (p) => p.status === 'active' && !Number(p.registration_pending) && !['outside', 'service'].includes(p.linux_kind);
    const allowedOnPc = (p, machine, ticks) => hasCampusLogin(p) && tickedFor(p, ticks).includes(String(machine.id));
    const byLogin = (people) => new Map(people.map((p) => [p.username, p]));
    const mayChangeWindows = (machine) => machine.os === 'windows' && machine.helperApplies && machine.state === 'ready' && !machine.error && !!machine.plan;

    // The whole list a PC should hold: those allowed, and those it holds but must not allow (signIn false). Whoever the
    // PC holds that MFF does not know is handed back as it reported them. `hold`: logins whose state must stay as the
    // PC has it now (only the others are being changed).
    function wantedForWindows(machine, report, people, set, hold = null) {
        const held = ((report && report.accounts) || []);
        const names = new Set(held.map((a) => a.name));
        const allowedNow = new Set(held.filter((a) => a.signIn !== false).map((a) => a.name));
        const known = byLogin(people);
        const accounts = people.map((p) => ({ p, signIn: hold && hold.has(p.username) ? allowedNow.has(p.username) : allowedOnPc(p, machine, set.ticks) }))
            .filter(({ p, signIn }) => signIn || names.has(p.username))
            .map(({ p, signIn }) => ({ mffUserId: Number(p.user_id), username: p.username, campusLogin: p.username, signIn }))
            .sort((a, b) => (a.campusLogin < b.campusLogin ? -1 : 1));
        for (const a of held) {
            if (!known.has(a.name)) {
                accounts.push({ mffUserId: a.mffUserId === undefined ? null : a.mffUserId, username: a.username || a.name, campusLogin: a.campusLogin || a.name, signIn: a.signIn !== false });
            }
        }
        return { version: 3, os: 'windows', accounts };
    }

    const isMff = (m) => m.role === 'mff' && m.os !== 'windows';
    // The only things a Windows sign-in ever asks of the app server. Anything else (a shell change, a group, a lock) is
    // never done for it.
    const SAFE_STEPS = ['create', 'make-home', 'make-windows-home'];

    // What the app server (the machine with role 'mff') is asked for a person allowed on a Windows PC: an account that is
    // there is used as it is (the only thing asked is the windows_home folder in its home); one that is missing is made
    // as a no-login account with the person's University number and a home folder. -> { entry } | { why }
    function windowsAccountState(mff, p, rows, set) {
        const there = (((mff && mff.report) || {}).accounts || []).find((a) => a.name === p.username);
        const record = rows.find((r) => Number(r.user_id) === Number(p.user_id));
        const home = `${set.homeBase}/${p.username}`;
        const base = {
            name: p.username, kind: 'university', enabled: true, takeOver: false, reopen: false, groups: [],
            fullName: plainName(`${p.first_name || ''} ${p.last_name || ''}`),
            ...(Number(mff.wantedVersion) >= 2 ? { signIn: true } : {}),
            ...(mff.canWindowsHome ? { windowsHome: true } : {})
        };
        if (there) {
            return { entry: { ...base, uid: Number(there.uid), group: { name: there.group, gid: Number(there.gid) },
                shell: there.shell || (record && Number(record.windows_only) ? '/usr/sbin/nologin' : '/bin/bash'), home: there.home || home, makeHome: false } };
        }
        if (record && !Number(record.windows_only)) return { why: `Their Linux account is not on ${mff.name} yet: make it with the Linux changes first.` };
        if (!record) return { why: `Their University number is needed first${set.orgGroup ? '' : ', and the main group of university accounts is not set (Linux settings)'}.` };
        return { entry: { ...base, uid: Number(record.uid), group: { name: record.group_name, gid: Number(record.gid) }, shell: '/usr/sbin/nologin', home, makeHome: true } };
    }
    const accountRequest = (mff, entries, set) => ({
        version: Number(mff.wantedVersion) >= 2 ? 2 : 1, protected: protectedNames(set), managedGroups: set.managedGroups, accounts: entries,
        ...(Number(mff.wantedVersion) >= 2 ? { signInRule: mff.signIn || 'report' } : {})
    });

    // What has to be done on the app server before this person may be let in -> { actions } | { why }
    function accountStep(mff, p, rows, set) {
        if (!mff) return { why: 'The app server is not listed.' };
        if (mff.state !== 'ready' || mff.error || !mff.report) return { why: `${mff.name} has not been read yet.` };
        if (!mff.canWindowsHome) return { why: `${mff.name} cannot make the windows_home folder yet.` };
        const state = windowsAccountState(mff, p, rows, set);
        if (state.why) return { why: state.why };
        const entry = mff.windowsPlan && (mff.windowsPlan.accounts || []).find((a) => a.name === p.username);
        if (!entry) return { why: `${mff.name} has not been compared for ${p.username} yet.` };
        if (['conflict', 'refused'].includes(entry.result)) return { why: `${mff.name}: ${entry.reason || 'refused'}` };
        const actions = (entry.actions || []).map((a) => a.do);
        const odd = actions.filter((a) => !SAFE_STEPS.includes(a));
        if (odd.length) return { why: `${mff.name} would also ${odd.join(', ')}: a Windows sign-in never changes an account.` };
        if (actions.length && !mff.helperApplies) return { why: `${mff.name} only allows comparing.` };
        return { actions };
    }

    // What would be done on the Windows PCs: letting a person in (their account and folder on the app server first, if
    // missing), or taking them off. `yes`: "machine:user" the administrator has said yes to.
    function windowsPendingOf(list, people, set, yes, rows) {
        const known = byLogin(people);
        const mff = list.find(isMff);
        const changes = [];
        const blocked = [];
        for (const m of list.filter(mayChangeWindows)) {
            for (const entry of (m.plan.accounts || [])) {
                const p = known.get(entry.name);
                if (!p) continue;
                if (['refused', 'conflict'].includes(entry.result)) { blocked.push({ name: p.username, reason: `${m.name}: ${entry.reason || 'refused'}` }); continue; }
                if (entry.result !== 'change') continue;
                const enabled = allowedOnPc(p, m, set.ticks);
                let account = [];
                if (enabled) {
                    const step = accountStep(mff, p, rows, set);
                    if (step.why) { blocked.push({ name: p.username, reason: step.why }); continue; }
                    account = step.actions;
                }
                changes.push({ userId: Number(p.user_id), name: p.username, machineId: m.id, machine: m.name,
                    actions: [...account, enabled ? 'allow-sign-in' : 'refuse-sign-in'], account, enabled, os: 'windows', approved: yes.has(`${m.id}:${p.user_id}`) });
            }
        }
        const hash = changes.length
            ? crypto.createHash('sha1').update(JSON.stringify(changes.map((c) => [c.name, c.machineId, c.actions]).sort())).digest('hex')
            : '';
        return { changes, blocked, hash };
    }
    const windowsYes = async () => new Set((await run('SELECT machine_id, user_id FROM core_linux_windows_yes')).map((r) => `${r.machine_id}:${r.user_id}`));

    async function checkOne(api, listed, list, set, people, windowsIds) {
        const [row] = await run('SELECT mode, signin FROM core_linux_machines WHERE machine_id = ?', [String(listed.id)]);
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
        if (machine.state !== 'ready') return;     // what it said before is kept
        try {
            const report = await within(api.check(machine.id), `${machine.name} (check)`);
            const wanted = windows ? wantedForWindows(machine, report, people, set) : wantedFor(machine, report, list, set);
            const plan = await within(api.plan(machine.id, wanted), `${machine.name} (compare)`);
            // the app server is also asked about the people allowed on a Windows PC (their account and folder there)
            let windowsPlan = null;
            if (!windows && machine.role === 'mff') {
                const asMff = { ...machine, report, canWindowsHome: machine.windowsHome === true, wantedVersion: Number(machine.wantedVersion) >= 2 ? 2 : 1 };
                const entries = people.filter((p) => windowsIds.some((id) => allowedOnPc(p, { id }, set.ticks)))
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

    async function checkAll() {
        const api = provider();
        if (!api) return;
        const listed = await within(api.machines(), 'The list of machines');
        const list = await records();
        const set = await setup();
        const people = await peopleRows();
        const windowsIds = listed.filter((m) => m.os === 'windows').map((m) => String(m.id));
        for (const machine of listed) await checkOne(api, machine, list, set, people, windowsIds);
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

    function start(everyMs = 5 * 60 * 1000) {
        const timer = setInterval(async () => {
            try {
                if (provider() && ((await run('SELECT 1 FROM setup_linux_accounts LIMIT 1')).length
                    || (await run("SELECT 1 FROM core_linux_machines WHERE os = 'windows' LIMIT 1")).length)) await sync();
            } catch (_) { /* tried again next time */ }
        }, everyMs);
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
                answer = await within(api.apply(machineId, wantedFor(machine, machine.report, rows.filter((r) => names.has(r.name)), set), { actor }),
                    `${machine.name} (change)`);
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
                    await within(api.apply(machine.id, closed, { actor }), `${machine.name} (change)`);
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

    // What a Windows PC is told, on the administrator's yes for that person on that PC (a yes for Linux is a different
    // thing and is never given by this). A person's account and folder on the app server come first, and only for a person
    // who needs them (a missing account, a missing windows_home); if that fails the person is not let in. Nothing here
    // reaches any other Linux machine, and the Linux test is not involved.
    async function performWindows(changes, actor) {
        const api = provider();
        if (!api || typeof api.apply !== 'function') throw new LinuxError(409, 'The machine module cannot make changes yet.');
        const [list, people, set, rows] = await Promise.all([machines(), peopleRows(), setup(), records()]);
        const byId = new Map(list.map((m) => [m.id, m]));
        const mff = list.find(isMff);
        const failed = [];
        const out = new Set();       // people whose account step failed: not let in
        let done = 0;
        const dropYes = (machineId, userId) => run('DELETE FROM core_linux_windows_yes WHERE machine_id = ? AND user_id = ?', [machineId, userId]);

        // 1. the account and the folder on the app server, once per person
        const needing = unique(changes.filter((c) => c.enabled && (c.account || []).length).map((c) => c.userId));
        if (needing.length) {
            const entries = [];
            for (const userId of needing) {
                const p = people.find((x) => Number(x.user_id) === userId);
                const state = p && mff ? windowsAccountState(mff, p, rows, set) : { why: 'Not known.' };
                if (state.entry) entries.push(state.entry);
                else { out.add(p ? p.username : String(userId)); failed.push({ name: p ? p.username : String(userId), reason: state.why }); }
            }
            let answer = null, broke = null;
            if (entries.length) {
                try {
                    if (!mff || !mff.helperApplies) throw new Error('The app server only allows comparing.');
                    answer = await within(api.apply(mff.id, accountRequest(mff, entries, set), { actor }), `${mff.name} (change)`);
                } catch (err) {
                    broke = short(err);
                }
            }
            for (const entryOut of entries) {
                const result = answer && (answer.accounts || []).find((a) => a.name === entryOut.name);
                const error = broke || (!result ? 'No answer for this account' : result.done === true && !result.error ? null : result.error || result.reason || 'Not done');
                const mine = changes.filter((c) => c.name === entryOut.name);
                await logChange(actor, { name: entryOut.name, machine: mff.name, actions: (mine[0] && mine[0].account) || [] }, !error, error);
                if (error) {
                    out.add(entryOut.name);
                    failed.push({ name: entryOut.name, reason: `${mff.name}: ${error}` });
                }
            }
            for (const c of changes.filter((x) => out.has(x.name))) await dropYes(c.machineId, c.userId);
        }

        // 2. the PCs
        for (const machineId of unique(changes.map((c) => c.machineId))) {
            const machine = byId.get(machineId);
            if (!machine || machine.os !== 'windows') continue;
            const todo = changes.filter((c) => c.machineId === machineId && !out.has(c.name));
            if (!todo.length) continue;
            const names = new Set(todo.map((c) => c.name));
            // the PC keeps one whole list: it is sent in full, and what is not being changed stays as the PC has it
            const hold = new Set(people.map((p) => p.username).filter((n) => !names.has(n)));
            let answer = null, broke = null;
            try {
                answer = await within(api.apply(machineId, wantedForWindows(machine, machine.report, people, set, hold), { actor }), `${machine.name} (change)`);
            } catch (err) {
                broke = short(err);
            }
            for (const change of todo) {
                const entry = answer && (answer.accounts || []).find((a) => a.name === change.name);
                const error = broke || (!entry ? 'No answer for this account' : entry.done === true && !entry.error ? null : entry.error || entry.reason || 'Not done');
                await logChange(actor, { ...change, actions: change.actions.filter((a) => !SAFE_STEPS.includes(a)) }, !error, error);
                if (error) failed.push({ name: change.name, reason: `${machine.name}: ${error}` });
                else done += 1;
                // the yes lasts while the person is allowed there, and goes when they are taken off or it failed
                if (error || !change.enabled) await dropYes(machineId, change.userId);
            }
        }
        return { done, failed };
    }

    // The administrator's yes to the changes on the Windows PCs listed under `expect` (the hash of what they saw).
    function applyWindows(expect, by) {
        return oneAtATime(async () => {
            await check();
            const [list, people, set, yes, rows] = await Promise.all([machines(), peopleRows(), setup(), windowsYes(), records()]);
            const pending = windowsPendingOf(list, people, set, yes, rows);
            if (!pending.hash || pending.hash !== expect) throw new LinuxError(409, 'The changes are no longer the ones you saw. Look at the list again.');
            const actor = (by && by.username) || 'administrator';
            for (const c of pending.changes.filter((x) => x.enabled)) {
                await run('INSERT INTO core_linux_windows_yes (machine_id, user_id, approved_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE approved_by = VALUES(approved_by), approved_at = NOW()',
                    [c.machineId, c.userId, actor]);
            }
            const result = await performWindows(pending.changes, actor);
            await check();
            return result;
        });
    }

    // On the Windows PCs: taking someone off goes through at once, letting someone in only where the administrator has
    // said yes for that person on that PC. True if something was sent.
    async function syncWindows() {
        const api = provider();
        if (!api || typeof api.apply !== 'function') return false;
        const [list, people, set, yes, rows] = await Promise.all([machines(), peopleRows(), setup(), windowsYes(), records()]);
        const changes = windowsPendingOf(list, people, set, yes, rows).changes.filter((c) => !c.enabled || c.approved);
        if (!changes.length) return false;
        await performWindows(changes, 'automatic');
        return true;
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

    // A person allowed on a Windows PC needs an account on the app server (no-login) with their University number. One that
    // is there already is used as it is and nothing is recorded; one that is on another machine gives its number; otherwise
    // the number is typed once. Nothing is done on any machine here: this only records the number.
    async function windowsAccountFor(userId, uid, by) {
        const list = await machines();
        const mff = list.find(isMff);
        if (!mff || !mff.report) throw new LinuxError(409, 'The app server has not been read yet. Use "Check machines now" first.');
        const user = await person(userId);
        if ((mff.report.accounts || []).some((a) => a.name === user.username)) return;
        const rows = await run('SELECT * FROM setup_linux_accounts');
        if (rows.some((r) => Number(r.user_id) === Number(userId))) return;
        const looked = await candidate({ userId });
        if (looked.problems.length) throw new LinuxError(409, looked.problems.join(' '));
        const reports = list.filter((m) => m.report && m.os !== 'windows');
        let number, group;
        const existing = looked.found[0];
        if (existing) {
            number = existing.uid;
            group = { name: existing.group, gid: existing.gid };
        } else {
            number = Number(uid);
            if (!Number.isInteger(number) || number < 1000 || number > MAX_NUMBER || (number >= RANGE.first && number <= RANGE.last)) {
                throw new LinuxError(409, `Type the University number of ${user.username} first (1000 or more, not in the range MFF gives out itself).`);
            }
            const other = takenBy(number, looked.name, rows, reports);
            if (other) throw new LinuxError(409, `The number ${number} belongs to ${other}.`);
            if (!looked.orgGroup) throw new LinuxError(409, 'Set the main group of university accounts first (Linux settings).');
            group = looked.orgGroup;
        }
        const result = await run(
            `INSERT INTO setup_linux_accounts (user_id, name, uid, group_name, gid, kind, wanted, taken_over, windows_only, updated_by)
             VALUES (?, ?, ?, ?, ?, 'university', 0, 0, 1, ?)`,
            [userId, looked.name, number, group.name, group.gid, (by && by.id) || null]);
        await audit(by, 'linux', Number(result.insertId), null, 'windows');
    }

    // May this person, group or role sign in to this workstation?
    async function setSignIn(kind, id, machineId, enabled, by, uid = null) {
        const table = { user: 'setup_users', group: 'setup_groups', role: 'setup_roles' }[kind];
        if (!table || !Number.isInteger(id) || typeof enabled !== 'boolean') throw new LinuxError(400, 'kind, id, machine and enabled are needed');
        const machine = (await machines()).find((m) => m.id === String(machineId) && m.role === 'workstation');
        if (!machine) throw new LinuxError(404, 'That is not a listed workstation.');
        if (enabled && !(await run(`SELECT 1 FROM ${table} WHERE id = ?`, [id])).length) throw new LinuxError(404, `That ${kind} no longer exists.`);
        // a Windows PC needs only the campus login (the user name): no Linux account, and none is made
        if (enabled && machine.os === 'windows' && kind === 'user') {
            const person = (await peopleRows()).find((p) => Number(p.user_id) === id);
            if (!person || !hasCampusLogin(person)) throw new LinuxError(409, `This person has no campus login, so they cannot sign in on ${machine.name}.`);
            await windowsAccountFor(id, uid, by);
        }
        const result = await run(enabled
            ? 'INSERT IGNORE INTO setup_linux_signin (subject_type, subject_id, machine_id) VALUES (?, ?, ?)'
            : 'DELETE FROM setup_linux_signin WHERE subject_type = ? AND subject_id = ? AND machine_id = ?', [kind, id, machine.id]);
        if (!result.affectedRows) return false;
        if (!enabled && machine.os === 'windows' && kind === 'user') await run('DELETE FROM core_linux_windows_yes WHERE machine_id = ? AND user_id = ?', [machine.id, id]);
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
                    const answer = await within(api.apply(machine.id, wanted, { actor }), `${machine.name} (change)`);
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
            return (await within(api.removed(), 'removed machines')) || [];
        } catch (_) {
            return [];
        }
    }

    function windowsNeedsNumber(list, rows, people) {
        const mff = list.find(isMff);
        if (!mff || !mff.report) return [];
        const named = new Set(list.filter((m) => m.report && m.os !== 'windows').flatMap((m) => (m.report.accounts || []).map((a) => a.name)));
        const recorded = new Set(rows.filter((r) => r.user_id !== null).map((r) => Number(r.user_id)));
        return people.filter((p) => hasCampusLogin(p) && !recorded.has(Number(p.user_id)) && !named.has(p.username) && NAME_RULE.test(p.username))
            .map((p) => Number(p.user_id));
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
            pending: { ...pendingOf(list, rows), windows: windowsPendingOf(list, await peopleRows(), await setup(), await windowsYes(), rows) },
            signInTicks: ticks,
            signInFrom,
            // what the sign-in rule would change, on the machines that only report it
            signInReport: list.filter((m) => m.os !== 'windows' && m.signIn !== 'enforce' && m.plan).flatMap((m) => (m.plan.signIn || [])
                .filter((x) => x.allowed !== x.allowedNow)
                .map((x) => ({ machine: m.name, name: x.name, allowed: !!x.allowed, reason: x.reason || null }))),
            machines: list.map(({ report, plan, windowsPlan, ...m }) => ({ ...m, accounts: report ? (report.accounts || []).length : null })),
            // people with no account on any machine, whose University number has to be typed when they are ticked for a Windows PC
            windowsNeedsNumber: windowsNeedsNumber(list, rows, await peopleRows()),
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
        overview, candidate, add, change, setGrant, setTestMachine, apply, applyWindows, sync, setSignInRule, setSignIn, passwordChanged,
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
