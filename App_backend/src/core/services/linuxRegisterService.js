// The register of Linux accounts: who should have one, under which name and number, and what each machine says about
// it. Core decides and remembers; a module that manages machines registers a provider
// (coreApi.registerLinuxAccountsProvider) that reports what a machine has (check) and what it would change (plan).
// Core only compares: nothing here changes a machine.
//
// Rules: nothing existing is managed until an administrator hands it over; an existing account keeps its number; a
// number is never reused (records are never deleted); a name that is protected is never recorded.
const os = require('os');

const NAME_RULE = /^[a-z_][a-z0-9_.-]{0,31}$/;
const GROUP_RULE = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const PATH_RULE = /^(\/[A-Za-z0-9_][A-Za-z0-9._-]*)+$/;
const RANGE = { first: 1100000, last: 1199999 };      // numbers MFF gives itself: outside people and service accounts
const MAX_NUMBER = 4294967294;
const KINDS = ['university', 'outside', 'service'];
const SERVERS = ['mff', 'server'];
const TIMEOUT_MS = 60000;
const DEFAULTS = { homeBase: '/home', orgGroup: null, managedGroups: [], protected: [] };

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
const short = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 500);
// A full name goes into the account list on a machine, where ':' and ',' have their own meaning.
const plainName = (text) => String(text || '').replace(/[:,=\r\n]/g, ' ').trim().slice(0, 100);

function createLinuxRegister({ pool, getModules, selfName = os.userInfo().username, timeoutMs = TIMEOUT_MS, logger } = {}) {
    const run = (sql, params) => pool.query(sql, params);
    const log = () => logger || require('./logger').getLogger('linux');
    let registered = null;       // { moduleId, provider }
    let running = null;          // the check in progress
    let again = false;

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
        return { ...DEFAULTS, ...(row ? parse(row.value) : null) };
    }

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
        await run('INSERT INTO core_linux_settings (id, value) VALUES (1, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [JSON.stringify(next)]);
        return next;
    }

    const protectedNames = (set) => unique(['root', selfName, ...set.protected].filter(Boolean));

    // ── machines ───────────────────────────────────────────────────────────
    async function machines() {
        const rows = await run('SELECT * FROM core_linux_machines ORDER BY name');
        return rows.map((r) => ({
            id: r.machine_id, name: r.name, role: r.role, state: r.state, reason: r.reason, error: r.error,
            checkedAt: r.checked_at, report: parse(r.report), plan: parse(r.plan)
        }));
    }

    const records = () => run(`SELECT a.*, u.status AS user_status, u.first_name, u.last_name, u.username, u.id AS person_id
        FROM setup_linux_accounts a LEFT JOIN setup_users u ON u.id = a.user_id ORDER BY a.name`);

    // May this account be open? Its tick, and the person behind it still there and active.
    const enabledNow = (r) => !!r.wanted && (r.user_id === null || r.user_status === 'active');

    // What one machine should have. Servers get every account; workstations none until sign-in rules exist.
    function wantedFor(machine, report, list, set) {
        const there = new Set(((report && report.accounts) || []).map((a) => a.name));
        const accounts = !SERVERS.includes(machine.role) ? [] : list
            .filter((r) => enabledNow(r) || there.has(r.name))
            .map((r) => ({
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
                makeHome: machine.role === 'mff' && r.kind !== 'service'
            }));
        return { version: 1, protected: protectedNames(set), managedGroups: set.managedGroups, accounts };
    }

    async function checkOne(api, machine, list, set) {
        const known = [machine.name || machine.id, machine.role, machine.state, machine.reason ? String(machine.reason).slice(0, 500) : null];
        await run(`INSERT INTO core_linux_machines (machine_id, name, role, state, reason) VALUES (?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE name = VALUES(name), role = VALUES(role), state = VALUES(state), reason = VALUES(reason)`,
        [String(machine.id), ...known]);
        if (machine.state !== 'ready') return;     // what it said before is kept
        try {
            const report = await within(api.check(machine.id), `${machine.name} (check)`);
            const plan = await within(api.plan(machine.id, wantedFor(machine, report, list, set)), `${machine.name} (compare)`);
            await run('UPDATE core_linux_machines SET report = ?, plan = ?, error = NULL, checked_at = NOW() WHERE machine_id = ?',
                [JSON.stringify(report), JSON.stringify(plan), String(machine.id)]);
        } catch (err) {
            await run('UPDATE core_linux_machines SET error = ? WHERE machine_id = ?', [short(err), String(machine.id)]);
        }
    }

    async function checkAll() {
        const api = provider();
        if (!api) return;
        const listed = await within(api.machines(), 'The list of machines');
        const list = await records();
        const set = await settings();
        for (const machine of listed) await checkOne(api, machine, list, set);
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
                if (provider() && (await run('SELECT 1 FROM setup_linux_accounts LIMIT 1')).length) check();
            } catch (_) { /* tried again next time */ }
        }, everyMs);
        timer.unref();
        return timer;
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
        const wishedBy = {};
        for (const p of people) {
            const from = [];
            if (p.group_id !== null && groups.includes(Number(p.group_id))) from.push(`group ${p.group_name}`);
            if (p.role_id !== null && roles.includes(Number(p.role_id))) from.push(`role ${p.role}`);
            if (from.length) wishedBy[p.id] = unique([...(wishedBy[p.id] || []), ...from]);
        }
        return {
            checking: checking(),
            settings: set,
            machines: list.map(({ report, plan, ...m }) => ({ ...m, accounts: report ? (report.accounts || []).length : null })),
            accounts: rows.map((r) => ({
                id: Number(r.id), userId: r.user_id === null ? null : Number(r.user_id), name: r.name, uid: Number(r.uid),
                group: r.group_name, gid: Number(r.gid), kind: r.kind, wanted: !!r.wanted, takenOver: !!r.taken_over,
                personGone: r.user_id !== null && r.person_id === null,
                status: statusOf(r, list)
            })),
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
        const reports = list.filter((m) => m.report);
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
        const reports = list.filter((m) => m.report);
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
        await run('UPDATE setup_linux_accounts SET wanted = ?, taken_over = ?, reopen = ?, updated_by = ? WHERE id = ?',
            [next.wanted ? 1 : 0, next.taken_over ? 1 : 0, next.reopen ? 1 : 0, (by && by.id) || null, id]);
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
        overview, candidate, add, change, setGrant
    };
}

const shared = createLinuxRegister({
    pool: {
        query: (...a) => require('../config/database').query(...a)
    },
    getModules: () => require('./moduleRegistry').getModules()
});

module.exports = { ensureLinuxSchema, createLinuxRegister, LinuxError, RANGE, ...shared };
