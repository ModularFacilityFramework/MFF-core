// The daily report: just after midnight every module is asked about the day that ended (dailyReportParts.js), core adds
// its own line, keeps the report, and sends each recipient an e-mail with a PDF holding only the modules they can open.
// Never twice for a day; a midnight missed while MFF was off is made at start. A report made by hand ("Make today's
// report now") is about today so far and goes to the person who asked only.
const fs = require('fs');
const path = require('path');
const { buildView, subject, printHtml, emailHtml, emailText, graphSvg, graphKey } = require('./dailyReportRender');
const { formatDateTime, toIsoDate } = require('../utils/dates');
const { holdsFixedRole } = require('./fixedRoles');
const { MAY_BE_PRIVATE } = require('./moduleRestrictions');

const DEFAULT_DIR = path.join(__dirname, '../../../daily-reports');
const START_AFTER_MIDNIGHT_MS = 60 * 1000;
const RETRY_AFTER_MS = 15 * 60 * 1000;
const PAGE_PATH = '/dashboard?tab=daily_reports';

// The tables, also for a deployment whose schema was never applied again. The page is for administrators until the
// Page Access list says otherwise.
const TABLES = [
    `CREATE TABLE IF NOT EXISTS core_daily_reports (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        report_day DATE NOT NULL,
        kind ENUM('night') NULL,
        made_by BIGINT NULL,
        data MEDIUMTEXT NULL,
        delivered TINYINT(1) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_daily_report_night (report_day, kind),
        CONSTRAINT fk_daily_report_maker FOREIGN KEY (made_by) REFERENCES setup_users(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_daily_report_sends (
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
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_daily_report_recipients (
        user_id BIGINT PRIMARY KEY,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT fk_daily_recipient_user FOREIGN KEY (user_id) REFERENCES setup_users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `CREATE TABLE IF NOT EXISTS core_signin_failures (
        day DATE PRIMARY KEY,
        failures INT NOT NULL DEFAULT 0
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    `INSERT IGNORE INTO setup_page_access (page_key, page_name, parent_key, page_order, allowed_roles, is_enabled)
        VALUES ('daily_reports', 'Daily reports', NULL, 3, 'developer,administrator', 1)`
];

async function ensureDailyReportSchema(pool) {
    for (const sql of TABLES) await pool.query(sql);
}

const two = (n) => String(n).padStart(2, '0');
const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const dayBefore = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
const parse = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch (_) { return fallback; } };
const short = (err) => String((err && err.message) || err).split('\n')[0].slice(0, 300);
const nameOf = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;
const count = (n, one, many) => `${n || 'no'} ${n === 1 ? one : many}`;

class ReportError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

// Core's own part: failed sign-ins of the day, tickets open now, module updates that are not finished.
function corePart({ failures, tickets, unfinished }) {
    const signins = count(failures, 'failed sign-in', 'failed sign-ins');
    return {
        light: unfinished.length ? 'watch' : 'ok',
        sentence: `${signins[0].toUpperCase()}${signins.slice(1)}, ${count(tickets, 'open ticket', 'open tickets')}, ${count(unfinished.length, 'unfinished module update', 'unfinished module updates')}.`,
        needs: unfinished.map((label) => ({ text: `The update of ${label} is not finished.`, link: { label: 'Open Setup', path: '/dashboard?tab=setup' } })),
        figures: [{ label: 'Failed sign-ins', value: String(failures) }, { label: 'Open tickets', value: String(tickets) }, { label: 'Unfinished updates', value: String(unfinished.length) }],
        graph: null,
        links: [{ label: 'Tickets', path: '/dashboard?tab=support' }]
    };
}

// getModules() -> [{ id, label }]; canAccess(user, moduleId); loadUser(id) -> { id, username, roles } | null;
// coreNumbers(day) -> { failures, tickets, unfinished: [label] }; renderPdf(html) -> Buffer; sendMail(message)
function createDailyReports({ pool, parts, getModules, canAccess, loadUser, coreNumbers, renderPdf, sendMail, encrypt, decrypt,
    dir = DEFAULT_DIR, from: sender, superuserRole, now = () => new Date(), logger }) {
    const run = (sql, params) => pool.query(sql, params);
    const log = () => logger || require('./logger').getLogger('daily-report');
    let working = null;      // the night's work in progress
    let failedAt = 0;
    let timer = null;

    // ── collecting ─────────────────────────────────────────────────────────
    async function collect({ day, from, to }) {
        const installed = new Map(getModules().map((m) => [m.id, m.label || m.id]));
        const registered = new Map(parts.registered().map((p) => [p.moduleId, p.area]));
        const out = await Promise.all([...installed].map(async ([id, label]) => {
            const answer = registered.has(id) ? await parts.collect(id, { day, from, to }) : { state: 'nothing' };
            return { id, label, area: registered.get(id) || 'other', state: answer.state, ...(answer.part ? { part: answer.part } : {}) };
        }));
        let own;
        try {
            own = { id: 'core', label: 'MFF', area: 'mff', state: 'answered', part: corePart(await coreNumbers(day)) };
        } catch (err) {
            log().warn({ error: short(err) }, 'daily report: core could not make its own line');
            own = { id: 'core', label: 'MFF', area: 'mff', state: 'failed' };
        }
        return [...out, own];
    }

    // ── who sees what ──────────────────────────────────────────────────────
    const isAdmin = (user) => holdsFixedRole(user, superuserRole);
    // the ids of a report's parts this user may see: the modules they can open (Desk: only whom Desk's own rule lets in);
    // core's own line, and a module that is no longer installed, administrators only
    // asked: answers already had in this request (a list asks about the same modules once per report)
    async function allowedFor(user, data, asked = new Map()) {
        const installed = new Set(getModules().map((m) => m.id));
        const out = [];
        for (const p of data.parts) {
            // a private module's part (Desk) is never shown by the administrators' right to old parts, only by its own rule
            if (p.id === 'core' || !installed.has(p.id)) { if (isAdmin(user) && !MAY_BE_PRIVATE.includes(p.id)) out.push(p.id); continue; }
            if (!asked.has(p.id)) asked.set(p.id, await canAccess(user, p.id));
            if (asked.get(p.id)) out.push(p.id);
        }
        return out;
    }
    const viewOf = (data, ids) => buildView(data, (id) => ids.includes(id));

    // ── sending ────────────────────────────────────────────────────────────
    const pdfName = (day) => `MFF-daily-report-${day}.pdf`;

    async function sendTo(report, data, recipient) {
        const user = await loadUser(recipient.id);
        if (!user) return;
        const ids = await allowedFor(user, data);
        // claimed before anything is sent: after a stop half way, nobody gets the same report again
        const claim = await run('INSERT IGNORE INTO core_daily_report_sends (report_id, user_id, name, email, modules) VALUES (?, ?, ?, ?, ?)',
            [report.id, recipient.id, nameOf(recipient), recipient.email || '', JSON.stringify(ids)]);
        if (!claim.affectedRows) return;
        const sendId = Number(claim.insertId);
        const view = viewOf(data, ids);
        const notes = [];
        let pdf = null;
        let pdfFile = null;
        try {
            pdf = await renderPdf(printHtml(view));
            pdfFile = `${report.id}-${sendId}.pdf.enc`;
            await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
            await fs.promises.writeFile(path.join(dir, pdfFile), encrypt(pdf), { mode: 0o600 });
        } catch (err) {
            if (!pdf) notes.push(`No PDF is attached: it could not be made (${short(err)}).`);
            else notes.push(`The PDF could not be kept on the server (${short(err)}).`);
            pdfFile = null;
        }
        const note = pdf ? '' : notes[0];
        let ok = 0;
        try {
            if (!recipient.email) throw new Error('this account has no e-mail address');
            const reportPath = `${PAGE_PATH}&report=${report.id}`;
            await sendMail({
                from: sender, to: recipient.email, subject: subject(view),
                html: emailHtml(view, { note, reportPath }), text: emailText(view, { note, reportPath }),
                ...(pdf ? { attachments: [{ filename: pdfName(view.day), content: pdf, contentType: 'application/pdf' }] } : {})
            });
            ok = 1;
        } catch (err) {
            notes.push(`The e-mail was not sent: ${short(err)}.`);
            log().warn({ reportId: report.id, error: short(err) }, 'daily report: an e-mail was not sent');
        }
        await run('UPDATE core_daily_report_sends SET ok = ?, note = ?, pdf_file = ?, sent_at = NOW() WHERE id = ?',
            [ok, notes.join(' ').slice(0, 500) || null, pdfFile, sendId]);
    }

    const activeRecipients = (ids) => run(`SELECT u.id, u.username, u.first_name, u.last_name, u.email FROM setup_users u
        WHERE u.status = 'active' AND u.registration_pending = 0 AND u.id IN (${ids ? ids.map(() => '?').join(',') : 'SELECT user_id FROM core_daily_report_recipients'}) ORDER BY u.id`, ids || []);

    async function deliver(report, data, ids) {
        for (const recipient of await activeRecipients(ids)) {
            try { await sendTo(report, data, recipient); } catch (err) { log().warn({ reportId: report.id, error: short(err) }, 'daily report: could not prepare one recipient\'s report'); }
        }
        await run('UPDATE core_daily_reports SET delivered = 1 WHERE id = ?', [report.id]);
    }

    // ── the night ──────────────────────────────────────────────────────────
    async function night() {
        const at = now();
        const today = startOfDay(at);
        if (at - today < START_AFTER_MIDNIGHT_MS) return null;
        const from = dayBefore(today);
        const day = toIsoDate(from);
        await run("INSERT IGNORE INTO core_daily_reports (report_day, kind) VALUES (?, 'night')", [day]);
        const [row] = await run("SELECT id, data, delivered FROM core_daily_reports WHERE report_day = ? AND kind = 'night'", [day]);
        if (Number(row.delivered)) return null;
        const report = { id: Number(row.id) };
        let data = parse(row.data, null);
        if (!data) {
            data = { day, parts: await collect({ day, from, to: today }) };
            await run('UPDATE core_daily_reports SET data = ? WHERE id = ?', [JSON.stringify(data), report.id]);
        }
        await deliver(report, data);
        return report.id;
    }

    // Safe to call at any time and often: one run at a time, and nothing to do once the night's report has gone.
    function tick() {
        if (working) return working;
        if (now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(null);
        working = night()
            .catch((err) => { failedAt = now().getTime(); log().warn({ error: short(err) }, 'daily report: could not make the night\'s report'); return null; })
            .finally(() => { working = null; });
        return working;
    }

    function start() {
        if (timer) return;
        tick();
        timer = setInterval(tick, 60 * 1000);
        timer.unref();
    }
    const stop = () => { clearInterval(timer); timer = null; };

    async function makeFor(user) {
        const at = now();
        const from = startOfDay(at);
        const day = toIsoDate(from);
        const data = { day, until: `${two(at.getHours())}:${two(at.getMinutes())}`, test: true, parts: await collect({ day, from, to: at }) };
        const result = await run('INSERT INTO core_daily_reports (report_day, made_by, data) VALUES (?, ?, ?)', [day, user.id, JSON.stringify(data)]);
        const report = { id: Number(result.insertId) };
        await deliver(report, data, [user.id]);
        const [sent] = await run('SELECT ok, note FROM core_daily_report_sends WHERE report_id = ? AND user_id = ?', [report.id, user.id]);
        return { id: report.id, sent: !!(sent && Number(sent.ok)), note: sent ? sent.note : 'Your account is not active, so nothing was sent.' };
    }

    // one at a time: asking every module takes up to a minute
    const making = new Set();
    function makeNow(user) {
        if (making.size) return Promise.reject(new ReportError(409, 'A report is already being made.'));
        making.add(Number(user.id));
        return makeFor(user).finally(() => making.delete(Number(user.id)));
    }
    const isMaking = (user) => making.has(Number(user.id));

    // ── the page ───────────────────────────────────────────────────────────
    const emailWord = (sends) => {
        if (!sends.length) return 'none';
        const ok = sends.filter((s) => Number(s.ok) === 1).length;
        if (ok === sends.length) return 'sent';
        return ok ? 'partly' : 'failed';
    };
    const sendsOf = async (ids) => (ids.length
        ? run(`SELECT report_id, user_id, name, ok, note, modules, pdf_file, sent_at FROM core_daily_report_sends WHERE report_id IN (${ids.map(() => '?').join(',')}) ORDER BY name`, ids)
        : []);
    // what this viewer is shown of a report: what was sent to them, else the modules they can open now
    async function partsFor(viewer, data, sends, asked) {
        const mine = sends.find((s) => Number(s.user_id) === Number(viewer.id));
        const open = await allowedFor(viewer, data, asked);
        // a module they can no longer open is not shown again, also when it was in their e-mail
        return mine ? parse(mine.modules, []).filter((id) => open.includes(id)) : open;
    }

    async function list(viewer, search = '') {
        const reports = await run('SELECT id, report_day, kind, data, created_at FROM core_daily_reports WHERE data IS NOT NULL ORDER BY report_day DESC, id DESC');
        const sends = await sendsOf(reports.map((r) => r.id));
        const asked = new Map();
        const wanted = String(search || '').trim().toLowerCase();
        const out = [];
        for (const r of reports) {
            const data = parse(r.data, null);
            if (!data) continue;
            const its = sends.filter((s) => Number(s.report_id) === Number(r.id));
            const view = viewOf(data, await partsFor(viewer, data, its, asked));
            if (wanted) {
                const words = [view.date, view.when, ...view.quiet, ...view.areas.flatMap((a) => a.modules.flatMap((m) => [m.label, m.sentence, ...m.needs.map((n) => n.text)]))];
                if (!words.join('\n').toLowerCase().includes(wanted)) continue;
            }
            out.push({ id: Number(r.id), day: data.day, date: view.date, test: r.kind !== 'night', problems: view.problems, watch: view.watch, email: emailWord(its), madeAt: formatDateTime(r.created_at) });
        }
        return out;
    }

    async function load(id) {
        const [row] = await run('SELECT id, kind, data, created_at FROM core_daily_reports WHERE id = ? AND data IS NOT NULL', [Number(id) || 0]);
        if (!row) throw new ReportError(404, 'That report does not exist.');
        return { row, data: parse(row.data, { day: '', parts: [] }), sends: await sendsOf([row.id]) };
    }

    async function get(viewer, id) {
        const { row, data, sends } = await load(id);
        const view = viewOf(data, await partsFor(viewer, data, sends));
        return {
            id: Number(row.id), test: row.kind !== 'night', date: view.date, when: view.when, problems: view.problems, watch: view.watch,
            needs: view.needs,
            areas: view.areas.map((a) => ({ ...a, modules: a.modules.map(({ graph, ...m }) => ({ ...m, graph: graph ? { title: graph.title, svg: graphSvg(graph), key: graphKey(graph) } : null })) })),
            quiet: view.quiet,
            sends: sends.map((s) => ({ name: s.name, sent: s.ok === null ? null : Number(s.ok) === 1, note: s.note, at: formatDateTime(s.sent_at) })),
            fileName: pdfName(data.day)
        };
    }

    // The PDF as this viewer was sent it; made now from the same report when they were not sent one.
    async function pdf(viewer, id) {
        const { data, sends } = await load(id);
        const ids = await partsFor(viewer, data, sends);
        const mine = sends.find((s) => Number(s.user_id) === Number(viewer.id));
        // the kept file holds what was sent: only while they may still open every module in it
        const unchanged = mine && mine.pdf_file && parse(mine.modules, []).length === ids.length;
        if (unchanged) {
            try { return { name: pdfName(data.day), content: decrypt(await fs.promises.readFile(path.join(dir, path.basename(mine.pdf_file)))) }; }
            catch (err) { log().warn({ error: short(err) }, 'daily report: a kept PDF could not be read'); }
        }
        try {
            return { name: pdfName(data.day), content: await renderPdf(printHtml(viewOf(data, ids))) };
        } catch (err) {
            throw new ReportError(503, `The PDF could not be made: ${short(err)}.`);
        }
    }

    const recipients = async () => (await run(`SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.status
        FROM core_daily_report_recipients r JOIN setup_users u ON u.id = r.user_id ORDER BY u.last_name, u.first_name`))
        .map((u) => ({ id: Number(u.id), name: nameOf(u), username: u.username, email: u.email, active: u.status === 'active' }));

    async function addRecipient(userId) {
        const id = Number(userId) || 0;
        const [user] = await run("SELECT status, email FROM setup_users WHERE id = ? AND registration_pending = 0", [id]);
        if (!user || user.status !== 'active') throw new ReportError(400, 'Only an active account can receive the report.');
        if (!user.email) throw new ReportError(400, 'That account has no e-mail address.');
        await run('INSERT IGNORE INTO core_daily_report_recipients (user_id) VALUES (?)', [id]);
    }
    const removeRecipient = (userId) => run('DELETE FROM core_daily_report_recipients WHERE user_id = ?', [Number(userId) || 0]);

    return { tick, start, stop, makeNow, isMaking, list, get, pdf, recipients, addRecipient, removeRecipient };
}

module.exports = { createDailyReports, ensureDailyReportSchema, corePart, ReportError };
