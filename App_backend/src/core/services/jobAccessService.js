// Users & Groups -> Resources, the job system column. A module that runs the job system registers a provider
// (coreApi.registerResourceProvider); core records who should be able to run jobs and calls it in the right order. Core
// runs no job system command itself and changes no node state itself: it asks the provider.
//
// Order. Adding: server storage, then the Linux account on this app's server, then every compute server that lacks the
// account is drained (or waited for), then the person is added. Taking away: the job system blocks first, then the Linux
// account is switched off (linuxRegisterService asks beforeDisable). Nothing is ever deleted.
//
// Draining compute servers that lack an account is off until switched on, and only touches machines MFF may change. A
// node is resumed only when core drained it.

const PROVIDER_TIMEOUT_MS = 30000;
const OWNER = 'core';
const NEEDED = ['status', 'choices', 'add', 'disable', 'enable'];
const NODE_CALLS = ['nodeState', 'drain', 'resume'];

const SCHEMA = [
    `CREATE TABLE IF NOT EXISTS setup_job_access (
        user_id BIGINT PRIMARY KEY,
        username VARCHAR(50) NOT NULL,
        account VARCHAR(64) NULL,
        wanted TINYINT(1) NOT NULL DEFAULT 1,
        cancel_running TINYINT(1) NOT NULL DEFAULT 0,
        linux_without_waiting TINYINT(1) NOT NULL DEFAULT 0,
        error VARCHAR(500) NULL,
        updated_by BIGINT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS setup_job_grants (
        subject_type ENUM('group','role') NOT NULL,
        subject_id BIGINT NOT NULL,
        PRIMARY KEY (subject_type, subject_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_job_drains (
        node VARCHAR(255) PRIMARY KEY,
        why VARCHAR(255) NOT NULL,
        since TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_job_settings (
        id TINYINT PRIMARY KEY,
        drain_behind TINYINT(1) NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

async function ensureJobSchema(pool) {
    for (const statement of SCHEMA) await pool.query(statement);
}

class JobError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const short = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 500);
const unique = (list) => [...new Set(list)];

function within(promise, what, ms = PROVIDER_TIMEOUT_MS) {
    let timer;
    return Promise.race([
        Promise.resolve(promise),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer`)), ms); })
    ]).finally(() => clearTimeout(timer));
}

function createJobAccess({ pool, getModules, linux }) {
    const run = (...args) => pool.query(...args);
    let registered = null;      // { moduleId, api }

    function registerProvider(moduleId, api) {
        if (!api || typeof api.key !== 'string' || NEEDED.some((k) => typeof api[k] !== 'function')) {
            throw new Error(`registerResourceProvider needs key and ${NEEDED.map((k) => `${k}()`).join(', ')}`);
        }
        if (registered && registered.moduleId !== moduleId) {
            require('./logger').getLogger('jobs').warn({ moduleId }, `only one module can provide the job system; '${registered.moduleId}' already does`);
            return;
        }
        registered = { moduleId, api };
    }
    const provider = () => (registered && getModules().some((m) => m.id === registered.moduleId) ? registered.api : null);
    const available = () => !!provider();
    const label = () => (provider() && provider().label) || 'Jobs';
    const canDrain = () => !!provider() && NODE_CALLS.every((k) => typeof provider()[k] === 'function');
    const ask = (what, promise) => within(promise, `${label()} (${what})`);

    // ── compute nodes, for core and for a module that wants one free ─────────
    const nodeState = async (name) => (canDrain() ? ask('node', provider().nodeState(String(name))) : null);
    const drainNode = async (owner, name, why) => (canDrain() ? ask('drain', provider().drain(String(name), owner, String(why || '').slice(0, 200))) : null);
    const resumeNode = async (owner, name) => (canDrain() ? ask('resume', provider().resume(String(name), owner)) : null);

    const drainSetting = async () => !!(await run('SELECT drain_behind FROM core_job_settings WHERE id = 1'))[0]?.drain_behind;
    async function setDrainBehind(on, by) {
        if (typeof on !== 'boolean') throw new JobError(400, 'enabled is needed');
        if (on && !canDrain()) throw new JobError(409, `${label()} cannot drain nodes.`);
        await run('INSERT INTO core_job_settings (id, drain_behind) VALUES (1, ?) ON DUPLICATE KEY UPDATE drain_behind = VALUES(drain_behind)', [on ? 1 : 0]);
        await linux.logChange(by.username, { name: '-', machine: label(), actions: [on ? 'draining on' : 'draining off'] }, true, null);
    }

    // ── what is wanted ──────────────────────────────────────────────────────
    const records = () => run(`SELECT j.*, u.status AS user_status, u.username AS name_now,
            (u.workspace_storage_enabled = 1
             OR EXISTS (SELECT 1 FROM setup_storage_grants s WHERE s.subject_type = 'group' AND s.subject_id = u.group_id)
             OR EXISTS (SELECT 1 FROM setup_storage_grants s JOIN setup_user_roles ur ON ur.role_id = s.subject_id
                        WHERE s.subject_type = 'role' AND ur.user_id = j.user_id)) AS storage
        FROM setup_job_access j LEFT JOIN setup_users u ON u.id = j.user_id`);

    // Should this person be able to run jobs now? Not when their account or their Linux account is switched off.
    const keep = (r, on) => !!r.wanted && r.user_status === 'active' && !(on && on.recorded && !on.wanted);

    // Why a person cannot be added yet (null when they can). `drainOn` lets a lagging node be drained instead of waited for.
    function blocker(r, on, drainOn) {
        if (!Number(r.storage)) return 'Server storage comes first';
        if (!linux.available()) return null;
        if (!on || !on.recorded || !on.wanted) return 'The Linux account comes first';
        const main = on.machines.find((m) => m.role === 'mff');
        if (main && main.has !== true) return `The Linux account is not yet on ${main.name}`;
        const behind = on.machines.filter((m) => m.role === 'server' && m.has === false && !(drainOn && canDrain() && m.mode !== 'off'));
        return behind.length ? `The Linux account is not yet on ${behind.map((m) => m.name).join(', ')}` : null;
    }

    const linuxOf = async (ids) => (linux.available() ? linux.onServers(ids) : new Map());

    // The compute servers that lack the account of someone who should run jobs: name -> { mode, people }.
    function behindNodes(rows, present) {
        const behind = new Map();
        for (const r of rows) {
            const on = present.get(Number(r.user_id));
            if (!keep(r, on) || !on) continue;
            for (const m of on.machines) {
                if (m.role !== 'server' || m.has !== false) continue;
                const node = behind.get(m.name) || { mode: m.mode, people: [] };
                node.people.push(r.username);
                behind.set(m.name, node);
            }
        }
        return behind;
    }

    async function drains(rows, present) {
        if (!canDrain()) return;
        const ours = new Set((await run('SELECT node FROM core_job_drains')).map((d) => d.node));
        const behind = behindNodes(rows, present);
        if (await drainSetting()) {
            for (const [node, { mode, people }] of behind) {
                if (mode === 'off' || ours.has(node)) continue;
                try {
                    if (!(await nodeState(node))) continue;      // not a compute node
                    const why = `accounts missing: ${unique(people).join(', ')}`.slice(0, 200);
                    const done = await drainNode(OWNER, node, why);
                    if (done && done.changed === false) continue;      // out of service for another reason: not ours
                    await run('INSERT IGNORE INTO core_job_drains (node, why) VALUES (?, ?)', [node, why]);
                    await linux.logChange('automatic', { name: '-', machine: node, actions: ['drain'] }, true, null);
                } catch (err) {
                    await linux.logChange('automatic', { name: '-', machine: node, actions: ['drain'] }, false, short(err));
                }
            }
        }
        // ours, and now known to lack nothing: give it back
        const checked = linux.available() ? (await linux.machines()).filter((m) => m.state === 'ready' && m.plan).map((m) => m.name) : [];
        for (const node of ours) {
            if (behind.has(node) || !checked.includes(node)) continue;
            try {
                await resumeNode(OWNER, node);
                await run('DELETE FROM core_job_drains WHERE node = ?', [node]);
                await linux.logChange('automatic', { name: '-', machine: node, actions: ['resume'] }, true, null);
            } catch (err) {
                await linux.logChange('automatic', { name: '-', machine: node, actions: ['resume'] }, false, short(err));
            }
        }
    }

    const statusOf = async (people) => (people.length ? ask('read', provider().status(people)) : {});
    const person = (r) => ({ id: Number(r.user_id), username: r.name_now || r.username });

    async function act(what, r, actor) {
        const who = person(r);
        const call = {
            add: () => provider().add(who, { account: r.account, makeDefault: true }, { actor }),
            enable: () => provider().enable(who, { actor }),
            disable: () => provider().disable(who, { actor, cancelRunning: !!r.cancel_running })
        }[what];
        try {
            const answer = await ask(what, call());
            if (answer && answer.error) throw new Error(answer.error);
            await run('UPDATE setup_job_access SET error = NULL, updated_at = updated_at WHERE user_id = ?', [r.user_id]);
            await linux.logChange(actor, { name: who.username, machine: label(), actions: [what] }, true, null);
        } catch (err) {
            await run('UPDATE setup_job_access SET error = ?, updated_at = updated_at WHERE user_id = ?', [short(err), r.user_id]);
            await linux.logChange(actor, { name: who.username, machine: label(), actions: [what] }, false, short(err));
            throw err;
        }
    }

    let queue = Promise.resolve();
    const oneAtATime = (fn) => {
        const next = queue.then(fn, fn);
        queue = next.catch(() => {});
        return next;
    };

    // Bring the job system to what is recorded.
    const sync = (actor = 'automatic') => oneAtATime(async () => {
        try {
            if (!provider()) return;
            const rows = await records();
            const present = await linuxOf(rows.map((r) => Number(r.user_id)));
            const drainOn = await drainSetting();
            await drains(rows, present);
            const status = await statusOf(rows.map(person));
            for (const r of rows) {
                const now = status[Number(r.user_id)]?.state;
                const on = present.get(Number(r.user_id));
                let what = null;
                if (keep(r, on)) {
                    if (now !== 'ready' && !blocker(r, on, drainOn)) {
                        if (now === 'blocked') what = 'enable';
                        else if ((now === 'not_added' || now === 'no_association') && r.account) what = 'add';
                    }
                } else if (now === 'ready') what = 'disable';
                if (what) await act(what, r, actor).catch(() => {});      // kept on the record, tried again
                else if (now === 'ready' && r.error) await run('UPDATE setup_job_access SET error = NULL, updated_at = updated_at WHERE user_id = ?', [r.user_id]);
            }
        } catch (err) {
            require('./logger').getLogger('jobs').warn({ error: short(err) }, 'could not bring the job system up to date');
        }
    });

    // linuxRegisterService, before it switches an account off: the job system blocks first.
    async function beforeDisable(userId) {
        if (!provider() || userId === null) return;
        let [row] = (await records()).filter((r) => Number(r.user_id) === Number(userId));
        if (row && row.linux_without_waiting) return;
        const [user] = await run('SELECT id AS user_id, username FROM setup_users WHERE id = ?', [userId]);
        if (!row && !user) return;
        const who = person(row || user);
        const now = (await statusOf([who]))[who.id]?.state;
        if (now === 'unknown' || now === undefined) throw new Error(`waiting for ${label()}: it could not be read`);
        if (now !== 'ready') return;
        if (!row) {
            // added outside this page: noted, so it is unblocked again if the Linux account comes back
            await run('INSERT IGNORE INTO setup_job_access (user_id, username, wanted) VALUES (?, ?, 1)', [who.id, who.username]);
            row = { user_id: who.id, username: who.username, cancel_running: 0 };
        }
        try {
            await act('disable', row, 'automatic');
        } catch (err) {
            throw new Error(`waiting for ${label()}: ${short(err)}`);
        }
    }

    function start(everyMs = 5 * 60 * 1000) {
        const timer = setInterval(async () => {
            try {
                if (provider() && (await run('SELECT 1 FROM setup_job_access UNION SELECT 1 FROM core_job_drains LIMIT 1')).length) await sync();
            } catch (_) { /* tried again next time */ }
        }, everyMs);
        timer.unref();
        return timer;
    }

    // ── the tab ─────────────────────────────────────────────────────────────
    async function overview() {
        const [rows, users, grants, drainOn, ours] = await Promise.all([
            records(),
            run(`SELECT u.id, u.username, u.group_id, g.group_name, ur.role_id, r.role FROM setup_users u
                 LEFT JOIN setup_groups g ON g.id = u.group_id
                 LEFT JOIN setup_user_roles ur ON ur.user_id = u.id
                 LEFT JOIN setup_roles r ON r.id = ur.role_id
                 WHERE u.status = 'active' AND u.registration_pending = 0`),
            run('SELECT subject_type, subject_id FROM setup_job_grants'),
            drainSetting(),
            run('SELECT node, why FROM core_job_drains ORDER BY node')
        ]);
        const everyone = new Map(users.map((u) => [Number(u.id), { id: Number(u.id), username: u.username }]));
        for (const r of rows) if (!everyone.has(Number(r.user_id))) everyone.set(Number(r.user_id), person(r));

        let status = {}, choices = { accounts: [], groupAccount: {} }, readError = null;
        try {
            [status, choices] = await Promise.all([statusOf([...everyone.values()]), ask('choices', provider().choices())]);
        } catch (err) {
            readError = short(err);
        }
        const present = await linuxOf(rows.map((r) => Number(r.user_id)));
        const byUser = new Map(rows.map((r) => [Number(r.user_id), r]));
        const groupOf = new Map(users.map((u) => [Number(u.id), u.group_id === null ? null : Number(u.group_id)]));

        const people = {};
        for (const { id } of everyone.values()) {
            const r = byUser.get(id);
            const now = status[id] || { state: 'unknown' };
            let shown, reason = null;
            if (r && keep(r, present.get(id))) {
                if (now.state === 'ready') shown = 'ready';
                else if (r.error) { shown = 'failed'; reason = r.error; }
                else {
                    reason = blocker(r, present.get(id), drainOn);
                    shown = reason ? 'waiting' : 'working';
                }
            } else if (r && now.state === 'ready') {
                shown = r.error ? 'failed' : 'working';
                reason = r.error || 'To be blocked';
            } else {
                shown = ['ready', 'blocked', 'unknown'].includes(now.state) ? now.state : 'none';
            }
            people[id] = {
                state: shown, reason, jobState: now.state,
                recorded: !!r, wanted: r ? !!r.wanted : null,
                account: (r && r.account) || now.defaultAccount || null,
                offered: (choices.groupAccount || {})[groupOf.get(id)] || null,
                accounts: now.accounts || []
            };
        }

        const wishedBy = {};
        for (const u of users) {
            const from = grants.map((g) => (g.subject_type === 'group' && u.group_id !== null && Number(g.subject_id) === Number(u.group_id) && `group ${u.group_name}`)
                || (g.subject_type === 'role' && u.role_id !== null && Number(g.subject_id) === Number(u.role_id) && `role ${u.role}`)).filter(Boolean);
            if (from.length) wishedBy[u.id] = unique([...(wishedBy[u.id] || []), ...from]);
        }
        const behind = behindNodes(rows, present);
        return {
            label: label(),
            readError,
            choices: { accounts: choices.accounts || [], groupAccount: choices.groupAccount || {} },
            canDrain: canDrain(),
            drainBehind: drainOn,
            drained: ours.map((d) => ({ node: d.node, why: d.why })),
            behind: [...behind].filter(([node]) => !ours.some((d) => d.node === node))
                .map(([node, b]) => ({ node, people: unique(b.people), managed: b.mode !== 'off' })),
            people,
            wishedBy,
            grants: {
                groups: grants.filter((g) => g.subject_type === 'group').map((g) => Number(g.subject_id)),
                roles: grants.filter((g) => g.subject_type === 'role').map((g) => Number(g.subject_id))
            }
        };
    }

    async function listedUser(userId) {
        const [user] = await run('SELECT id, username, status, registration_pending FROM setup_users WHERE id = ?', [userId]);
        if (!user) throw new JobError(404, 'That user no longer exists.');
        if (user.registration_pending) throw new JobError(409, 'This registration is waiting for approval.');
        return user;
    }

    // What the job system says it would run for one change.
    async function preview(userId, { wanted, account }, by) {
        const user = await listedUser(userId);
        const who = { id: Number(user.id), username: user.username };
        const now = (await statusOf([who]))[who.id]?.state;
        const opts = { actor: by.username, dryRun: true };
        let answer;
        if (!wanted) answer = await ask('preview', provider().disable(who, opts));
        else if (now === 'blocked') answer = await ask('preview', provider().enable(who, opts));
        else answer = await ask('preview', provider().add(who, { account, makeDefault: true }, opts));
        return { commands: (answer && answer.commands) || [] };
    }

    async function setUser(userId, { wanted, account, cancelRunning, linuxWithoutWaiting }, by) {
        const user = await listedUser(userId);
        const [before] = await run('SELECT * FROM setup_job_access WHERE user_id = ?', [userId]);
        const next = {
            wanted: wanted === undefined ? (before ? !!before.wanted : true) : !!wanted,
            account: account === undefined ? (before ? before.account : null) : String(account || '') || null,
            cancel: cancelRunning === undefined ? !!before?.cancel_running : !!cancelRunning,
            without: !!linuxWithoutWaiting
        };
        if (next.wanted && account !== undefined && next.account) {
            const choices = await ask('choices', provider().choices());
            if (!(choices.accounts || []).includes(next.account)) throw new JobError(400, `There is no ${label()} account "${next.account}".`);
        }
        if (next.wanted && !next.account) {
            const now = (await statusOf([{ id: Number(user.id), username: user.username }]))[Number(user.id)];
            if (!now || ['not_added', 'no_association', 'unknown'].includes(now.state)) throw new JobError(400, `Choose the ${label()} account first.`);
        }
        await run(`INSERT INTO setup_job_access (user_id, username, account, wanted, cancel_running, linux_without_waiting, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE username = VALUES(username), account = VALUES(account), wanted = VALUES(wanted),
                cancel_running = VALUES(cancel_running), linux_without_waiting = VALUES(linux_without_waiting), error = NULL, updated_by = VALUES(updated_by)`,
        [userId, user.username, next.account, next.wanted ? 1 : 0, next.cancel ? 1 : 0, next.without ? 1 : 0, by.id]);
        await linux.logChange(by.username, {
            name: user.username, machine: label(),
            actions: [next.without ? 'Linux account need not wait' : next.wanted ? 'asked for' : 'asked to block']
        }, true, null);
        await sync(by.username);
        if (next.without && linux.available()) linux.sync();
    }

    async function setGrant(kind, id, enabled, by) {
        const table = { group: 'setup_groups', role: 'setup_roles' }[kind];
        if (!table || !Number.isInteger(id) || typeof enabled !== 'boolean') throw new JobError(400, 'kind, id and enabled are needed');
        if (enabled && !(await run(`SELECT 1 FROM ${table} WHERE id = ?`, [id])).length) throw new JobError(404, `That ${kind} no longer exists.`);
        const result = await run(enabled
            ? 'INSERT IGNORE INTO setup_job_grants (subject_type, subject_id) VALUES (?, ?)'
            : 'DELETE FROM setup_job_grants WHERE subject_type = ? AND subject_id = ?', [kind, id]);
        if (!result.affectedRows) return false;
        await linux.logChange(by.username, { name: `${kind} ${id}`, machine: label(), actions: [enabled ? 'ticked' : 'unticked'] }, true, null);
        return true;
    }

    return {
        registerProvider, available, nodeState, drainNode, resumeNode, overview, preview, setUser, setGrant, setDrainBehind,
        sync, beforeDisable, start
    };
}

const shared = createJobAccess({
    pool: {
        query: (...a) => require('../config/database').query(...a)
    },
    getModules: () => require('./moduleRegistry').getModules(),
    linux: require('./linuxRegisterService')
});

module.exports = { ensureJobSchema, createJobAccess, JobError, ...shared };
