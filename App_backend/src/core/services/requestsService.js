// "Request a feature or change": a button in the header of every page (core and modules) opens a box; what is written is kept
// here with the page it came from, the project, the person and the time. Support -> Requests lists them like the tickets.
//   REQ-<id>   the number of a request. A session that fixes one writes "REQ-123" in its commit message; when that commit
//              is pulled into production (core's start-up, Update all, Update of a module) the request is marked
//              "Done - installed in production" with the module, version and date, and the requester gets an e-mail.
//   core_requests_open   a read-only view of the requests still open, for prod-mff-core (and GET /requests/open).
const TABLES = [
    `CREATE TABLE IF NOT EXISTS core_requests (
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_request_notes (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        request_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        note TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        KEY idx_core_request_notes_request (request_id),
        CONSTRAINT fk_core_request_notes_request FOREIGN KEY (request_id) REFERENCES core_requests(id) ON DELETE CASCADE,
        CONSTRAINT fk_core_request_notes_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    // the last commit of each repository already read for REQ- numbers (core's own, at start-up)
    `CREATE TABLE IF NOT EXISTS core_request_marks (
        module_id VARCHAR(64) PRIMARY KEY,
        commit_hash VARCHAR(40) NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE OR REPLACE VIEW core_requests_open AS
        SELECT CONCAT('REQ-', r.id) AS code, r.id, r.status, r.text, r.page_path, r.page_title, r.project_label,
               u.username AS requested_by, r.created_at, r.updated_at
        FROM core_requests r JOIN setup_users u ON u.id = r.user_id
        WHERE r.status IN ('open','in_progress')`
];

async function ensureRequestsSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
}

class RequestError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const STATES = ['open', 'in_progress', 'declined', 'done'];
const MANUAL_STATES = ['open', 'in_progress', 'declined'];      // "done" comes only from an installed commit
const MAX_TEXT = 5000;
const REQ_RE = /\bREQ-(\d{1,12})\b/gi;

const clip = (value, max) => String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim().slice(0, max);
const codeOf = (id) => `REQ-${id}`;
const num = (v) => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v);

// The REQ numbers written in some text (commit messages), each once, in the order found.
function requestNumbers(text) {
    const found = [];
    for (const m of String(text || '').matchAll(REQ_RE)) {
        const id = Number(m[1]);
        if (Number.isSafeInteger(id) && id > 0 && !found.includes(id)) found.push(id);
    }
    return found;
}

const shown = (row) => ({
    id: Number(row.id), code: codeOf(row.id), text: row.text, pagePath: row.page_path, pageTitle: row.page_title,
    project: row.project_label || '', status: row.status, userId: Number(row.user_id), requestedBy: row.requested_by || '',
    requesterEmail: row.requester_email || '', assignedToId: row.assigned_to_id === null || row.assigned_to_id === undefined ? null : Number(row.assigned_to_id),
    assignedTo: row.assigned_to || '', doneModule: row.done_module || '', doneVersion: row.done_version || '', doneAt: row.done_at || null,
    createdAt: row.created_at, updatedAt: row.updated_at, notes: Number(row.note_count || 0)
});

const LIST_SQL = `SELECT r.*, u.username AS requested_by, u.email AS requester_email,
        a.username AS assigned_to, (SELECT COUNT(*) FROM core_request_notes n WHERE n.request_id = r.id) AS note_count
    FROM core_requests r JOIN setup_users u ON u.id = r.user_id LEFT JOIN setup_users a ON a.id = r.assigned_to_id`;

function createRequests({ pool, sendMail = async () => {}, git = null, appName = 'the facility app', link = () => '', now = () => new Date(), logger = console }) {
    const run = (sql, params) => pool.query(sql, params);

    async function create({ userId, text, pagePath, pageTitle, projectLabel }) {
        const body = String(text === null || text === undefined ? '' : text).replace(/\r\n/g, '\n').trim();
        if (body.length < 3) throw new RequestError(400, 'Write what you would like.');
        if (body.length > MAX_TEXT) throw new RequestError(400, `Keep it under ${MAX_TEXT} characters.`);
        const result = await run(
            'INSERT INTO core_requests (user_id, text, page_path, page_title, project_label) VALUES (?, ?, ?, ?, ?)',
            [userId, body, clip(pagePath, 500), clip(pageTitle, 255), clip(projectLabel, 255) || null]
        );
        const id = Number(result.insertId);
        return { id, code: codeOf(id) };
    }

    // Staff see every request, anyone else only their own.
    async function list({ userId, staff }) {
        const rows = await run(`${LIST_SQL} ${staff ? '' : 'WHERE r.user_id = ?'} ORDER BY r.id DESC`, staff ? [] : [userId]);
        return rows.map(shown);
    }

    async function open() {
        const rows = await run(`${LIST_SQL} WHERE r.status IN ('open','in_progress') ORDER BY r.id`);
        return rows.map(shown);
    }

    async function one(id) {
        const [row] = await run(`${LIST_SQL} WHERE r.id = ?`, [num(id)]);
        return row ? shown(row) : null;
    }

    async function seenBy(id, { userId, staff }) {
        const request = await one(id);
        if (!request || (!staff && request.userId !== Number(userId))) throw new RequestError(404, 'There is no such request.');
        return request;
    }

    async function notesOf(id) {
        const rows = await run(
            `SELECT n.id, n.note, n.created_at, n.user_id, u.username FROM core_request_notes n JOIN setup_users u ON u.id = n.user_id
             WHERE n.request_id = ? ORDER BY n.id`, [num(id)]);
        return rows.map((n) => ({ id: Number(n.id), note: n.note, createdAt: n.created_at, userId: Number(n.user_id), by: n.username }));
    }

    async function details(id, viewer) {
        const request = await seenBy(id, viewer);
        return { request, notes: await notesOf(id) };
    }

    async function addNote(id, viewer, text) {
        await seenBy(id, viewer);
        const note = String(text === null || text === undefined ? '' : text).trim();
        if (!note) throw new RequestError(400, 'Write the note first.');
        if (note.length > MAX_TEXT) throw new RequestError(400, `Keep it under ${MAX_TEXT} characters.`);
        await run('INSERT INTO core_request_notes (request_id, user_id, note) VALUES (?, ?, ?)', [num(id), viewer.userId, note]);
        return details(id, viewer);
    }

    async function setStatus(id, status) {
        if (!MANUAL_STATES.includes(status)) throw new RequestError(400, 'The state can be open, in progress or declined; "done" is set when the change is installed.');
        const request = await one(id);
        if (!request) throw new RequestError(404, 'There is no such request.');
        await run('UPDATE core_requests SET status = ? WHERE id = ?', [status, num(id)]);
        return one(id);
    }

    async function assign(id, userId) {
        const request = await one(id);
        if (!request) throw new RequestError(404, 'There is no such request.');
        if (userId) {
            const [who] = await run('SELECT id FROM setup_users WHERE id = ?', [num(userId)]);
            if (!who) throw new RequestError(400, 'There is no such person.');
        }
        await run('UPDATE core_requests SET assigned_to_id = ? WHERE id = ?', [userId ? num(userId) : null, num(id)]);
        return one(id);
    }

    const dd = (date) => {
        const p = (n) => String(n).padStart(2, '0');
        return `${p(date.getDate())}/${p(date.getMonth() + 1)}/${date.getFullYear()}`;
    };

    // Commits that were pulled into production: every REQ-<id> in their messages is marked done (the module, its version, the
    // date) and its requester is told by e-mail. commits = [{ hash, message }]. A request that is already done, or does not
    // exist, is left alone; a mail that cannot be sent is logged and does not stop the rest.
    async function markInstalled({ moduleId, version, commits }) {
        const marked = [];
        const when = now();
        for (const commit of commits || []) {
            for (const id of requestNumbers(commit.message)) {
                const [row] = await run(
                    `SELECT r.id, r.status, r.text, u.email, u.first_name, u.username FROM core_requests r
                     JOIN setup_users u ON u.id = r.user_id WHERE r.id = ?`, [id]);
                if (!row || row.status === 'done') continue;
                await run(
                    `UPDATE core_requests SET status = 'done', done_module = ?, done_version = ?, done_commit = ?, done_at = ? WHERE id = ?`,
                    [clip(moduleId, 64), clip(version, 64) || null, String(commit.hash || '').slice(0, 40) || null, when, id]);
                let mailed = false;
                if (row.email) {
                    try {
                        await sendMail(row.email, `${codeOf(id)} is coded and installed in production`,
                            `Hello ${row.first_name || row.username},\n\nYour request ${codeOf(id)} has been coded and installed in production`
                            + ` (${moduleId}${version ? ` ${version}` : ''}, ${dd(when)}).\n\nYour request:\n${row.text}\n\n${link()}Best regards,\n${appName}`);
                        mailed = true;
                    } catch (err) {
                        logger.warn(`requests: could not e-mail the requester of ${codeOf(id)}: ${err.message}`);
                    }
                }
                marked.push({ id, code: codeOf(id), moduleId, mailed });
            }
        }
        return marked;
    }

    // The commits between two positions of one repository -> [{ hash, message }]
    async function commitsBetween(dir, before, after) {
        if (!git || !before || !after || before === after) return [];
        const out = await git(dir, ['log', '--format=%H%x1f%B%x1e', `${before}..${after}`]);
        if (!out.ok) return [];
        return out.stdout.split('\x1e').map((s) => s.trim()).filter(Boolean).map((entry) => {
            const [hash, ...rest] = entry.split('\x1f');
            return { hash: hash.trim(), message: rest.join('\x1f') };
        });
    }

    // An Update of a module (or of core): read what was pulled and mark what it fixes.
    async function markPulled({ moduleId, dir, before, after, version }) {
        return markInstalled({ moduleId, version, commits: await commitsBetween(dir, before, after) });
    }

    // Core's own start-up: the commits since the last start are what an update pulled into this production checkout. The first
    // start only remembers where it is.
    async function markCoreSinceLastStart({ dir, version }) {
        if (!git) return [];
        const head = await git(dir, ['rev-parse', 'HEAD']);
        if (!head.ok) return [];
        const current = head.stdout.trim();
        const [mark] = await run('SELECT commit_hash FROM core_request_marks WHERE module_id = ?', ['core']);
        let marked = [];
        if (mark && mark.commit_hash !== current) marked = await markPulled({ moduleId: 'core', dir, before: mark.commit_hash, after: current, version });
        await run('INSERT INTO core_request_marks (module_id, commit_hash) VALUES (?, ?) ON DUPLICATE KEY UPDATE commit_hash = VALUES(commit_hash)', ['core', current]);
        return marked;
    }

    return { create, list, open, details, addNote, setStatus, assign, markInstalled, markPulled, markCoreSinceLastStart, commitsBetween };
}

// The one service of this process, set by index.js, for Update / Update all (they have no way to be handed it)
let shared = null;
const setShared = (service) => { shared = service; };
const getShared = () => shared;

module.exports = { setShared, getShared, createRequests, ensureRequestsSchema, RequestError, requestNumbers, STATES, MANUAL_STATES };
