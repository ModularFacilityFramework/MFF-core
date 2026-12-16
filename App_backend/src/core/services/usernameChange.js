// Changing an account's user name (PUT /users/:id). Everything of core's is keyed by the account's id, so a rename is
// one column, recorded in core_username_changes. A module that keeps the NAME somewhere registers a handler
// (coreApi.onUsernameChange) and either follows the change or refuses it, so an account is never renamed by halves:
//   handler({ userId, from, to, dryRun })
//     dryRun true   change nothing; return { refuse: 'why' } (or throw) if it could not follow
//     dryRun false  follow it; throwing makes core put the old name back (handlers that had followed are told the way back)
const { refusedName } = require('./reservedNames');

// Letters, digits, ".", "_" and "-", at least one letter, not starting with "." or "-": a name every part of a facility
// (and a server account) can carry.
const USERNAME_RULE = /^(?=.*[A-Za-z])[A-Za-z0-9_][A-Za-z0-9._-]{0,49}$/;
const RULE_MESSAGE = 'A user name is 1 to 50 letters, digits, ".", "_" or "-", with at least one letter, and does not start with "." or "-".';
const TAKEN_MESSAGE = 'Another account already has this user name (capital letters do not make it different).';
const TIMEOUT_MS = 15 * 1000;

async function ensureUsernameChangeSchema(pool) {
    await pool.query(`CREATE TABLE IF NOT EXISTS core_username_changes (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        user_id BIGINT NOT NULL,
        old_username VARCHAR(50) NOT NULL,
        new_username VARCHAR(50) NOT NULL,
        changed_by BIGINT NULL,
        changed_by_username VARCHAR(50) NULL,
        KEY idx_username_changes_user (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
}

function createUsernameChanges({ logger, timeoutMs = TIMEOUT_MS, refused = refusedName } = {}) {
    const log = () => logger || require('./logger').getLogger('username');
    const handlers = new Map();      // moduleId -> [handler]

    // Called through moduleLoader.js, bound to the calling module's id.
    function register(moduleId, handler) {
        if (typeof handler !== 'function') throw new Error('onUsernameChange: the handler must be a function ({ userId, from, to, dryRun }) => {}');
        if (!handlers.has(moduleId)) handlers.set(moduleId, []);
        handlers.get(moduleId).push(handler);
    }

    function unregisterModule(moduleId) { handlers.delete(moduleId); }

    async function ask(handler, event) {
        let timer;
        try {
            return await Promise.race([
                Promise.resolve().then(() => handler({ ...event })),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('no answer in time')), timeoutMs); })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    const all = () => [...handlers].flatMap(([moduleId, list]) => list.map((handler) => ({ moduleId, handler })));
    const reasonOf = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 200);

    // Why `to` cannot be this account's name -> { status, message } | null. Changes nothing.
    async function problem(db, { userId, from, to }) {
        if (!USERNAME_RULE.test(to)) return { status: 400, message: RULE_MESSAGE };
        const waiting = await db.query('SELECT 1 FROM setup_registration_claims WHERE user_id = ?', [userId]);
        if (waiting.length) return { status: 409, message: 'This registration is waiting for approval. Approve or reject it before renaming the account.' };
        // A Linux account is the user name: it cannot be renamed on the machines.
        const linux = await db.query('SELECT name FROM setup_linux_accounts WHERE user_id = ?', [userId]);
        if (linux.length) return { status: 409, message: `The user name was not changed: this person has the Linux account "${linux[0].name}", which cannot be renamed.` };
        // a Windows PC knows the person by this name too (the campus login): ticked there, or held there
        const pcs = await db.query("SELECT machine_id, name, report FROM core_linux_machines WHERE os = 'windows'");
        for (const pc of pcs) {
            let held = false;
            try { held = ((JSON.parse(pc.report || 'null') || {}).accounts || []).some((x) => x.name === from); } catch (_) { held = false; }
            // in a box (or through a group or role: the list below), or on the computer's list of people
            const ticked = (await db.query("SELECT 1 FROM core_linux_windows_access WHERE subject_type = 'user' AND subject_id = ? AND machine_id = ?", [userId, pc.machine_id])).length > 0
                || (await db.query('SELECT 1 FROM core_linux_windows_people WHERE machine_id = ? AND (user_id = ? OR login = ?)', [pc.machine_id, userId, from])).length > 0;
            if (held || ticked) return { status: 409, message: `The user name was not changed: it is this person's campus login on ${pc.name}. Take them off that PC first.` };
        }
        // the job system knows people by their name too
        if ((await db.query('SELECT 1 FROM setup_job_access WHERE user_id = ?', [userId])).length) {
            return { status: 409, message: 'The user name was not changed: this person has been added to the job system under it.' };
        }
        // The column compares without regard to case; LOWER() says so even where a collation does not.
        const taken = await db.query('SELECT 1 FROM setup_users WHERE LOWER(username) = LOWER(?) AND id <> ?', [to, userId]);
        const claimed = await db.query('SELECT 1 FROM setup_registration_claims WHERE LOWER(requested_username) = LOWER(?)', [to]);
        if (taken.length || claimed.length) return { status: 409, message: TAKEN_MESSAGE };
        // (changing only the capitals of one's own name is not taking a new one)
        if (to.toLowerCase() !== String(from).toLowerCase()) {
            const reserved = await refused(db, to);
            if (reserved) return { status: reserved.status, message: reserved.message };
        }
        for (const { moduleId, handler } of all()) {
            let answer;
            try {
                answer = await ask(handler, { userId, from, to, dryRun: true });
            } catch (err) {
                log().warn({ moduleId, error: reasonOf(err) }, `module '${moduleId}' could not check a user name change`);
                return { status: 409, message: `The user name was not changed: the '${moduleId}' module could not check it (${reasonOf(err)}).` };
            }
            if (answer && answer.refuse) {
                return { status: 409, message: `The user name was not changed: the '${moduleId}' module cannot follow it. ${reasonOf(answer.refuse)}` };
            }
        }
        return null;
    }

    async function write(conn, { userId, from, to, by }) {
        await conn.beginTransaction();
        try {
            await conn.query('UPDATE setup_users SET username = ? WHERE id = ?', [to, userId]);
            await conn.query(
                'INSERT INTO core_username_changes (user_id, old_username, new_username, changed_by, changed_by_username) VALUES (?, ?, ?, ?, ?)',
                [userId, from, to, (by && by.id) || null, (by && by.username) || null]);
            await conn.commit();
        } catch (err) {
            try { await conn.rollback(); } catch (_) { /* the first error is the one to report */ }
            throw err;
        }
    }

    // Call problem() first. -> null when done, else { status, message } with the old name kept.
    async function rename(conn, change) {
        const { userId, from, to } = change;
        try {
            await write(conn, change);
        } catch (err) {
            if (err && (err.errno === 1062 || err.code === 'ER_DUP_ENTRY')) return { status: 409, message: TAKEN_MESSAGE };
            throw err;
        }
        const followed = [];
        for (const entry of all()) {
            try {
                await ask(entry.handler, { userId, from, to, dryRun: false });
                followed.push(entry);
            } catch (err) {
                log().warn({ moduleId: entry.moduleId, userId, error: reasonOf(err) }, `module '${entry.moduleId}' could not follow a user name change`);
                await write(conn, { ...change, from: to, to: from });
                const stuck = [];
                for (const done of followed) {
                    try { await ask(done.handler, { userId, from: to, to: from, dryRun: false }); } catch (_) { stuck.push(done.moduleId); }
                }
                const left = stuck.length ? ` The module(s) ${stuck.join(', ')} still hold the new name: tell the administrator of the app.` : '';
                return { status: 409, message: `The user name was not changed: the '${entry.moduleId}' module could not follow it (${reasonOf(err)}).${left}` };
            }
        }
        log().info({ userId, by: change.by && change.by.id }, 'user name changed');
        return null;
    }

    return { register, unregisterModule, problem, rename };
}

module.exports = { USERNAME_RULE, RULE_MESSAGE, TAKEN_MESSAGE, ensureUsernameChangeSchema, createUsernameChanges, ...createUsernameChanges() };
