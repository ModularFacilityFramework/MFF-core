// The daily report (services/dailyReportService.js): one a night and never twice, made at start when midnight was
// missed, each recipient only the modules they can open, the e-mail also without a PDF, and the page's routes.
// Real SQL; run with scripts/isolated-db.sh, skips otherwise. Every name and figure is made up.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
process.env.FRONTEND_URL = 'https://mff.example.org';
const fs = require('fs');
const os = require('os');
const path = require('path');
const mariadb = require('mariadb');
const express = require('express');
const request = require('supertest');
const { createDailyReports, ensureDailyReportSchema } = require('../src/core/services/dailyReportService');
const { createDailyReportParts } = require('../src/core/services/dailyReportParts');
const { createCoreNumbers } = require('../src/core/services/dailyReportCore');
const { createDailyReportsRouter } = require('../src/core/routes/dailyReportsRoutes');
const { recordSigninFailure } = require('../src/core/services/signinFailures');
const { buildView, subject, printHtml, emailHtml, graphSvg } = require('../src/core/services/dailyReportRender');
const { htmlToPdf, findChrome } = require('../src/core/services/pdfService');

const quiet = { warn: () => {}, error: () => {} };
const sample = {
    day: '2030-03-04',
    parts: [
        { id: 'jobs', label: 'Jobs', area: 'computing', state: 'answered', part: { light: 'problem', sentence: '<b>3</b> failed.', needs: [], figures: [{ label: 'Failed', value: '3' }], graph: { type: 'bars', title: 'Per <day>', labels: ['03/03', '04/03'], series: [{ name: 'done', values: [4, 5] }, { name: 'failed', values: [0, 3], bad: true }] }, links: [{ label: 'Jobs', path: '/dashboard?tab=jobs' }] } },
        { id: 'shop', label: 'Shop', area: 'people', state: 'failed' },
        { id: 'idle', label: 'Idle', area: 'data', state: 'nothing' },
        { id: 'core', label: 'MFF', area: 'mff', state: 'answered', part: { light: 'ok', sentence: 'Quiet.', needs: [], figures: [], graph: null, links: [] } }
    ]
};

describe('the report as it is shown', () => {
    test('counts, what needs you, areas, and everything from a module escaped', () => {
        const view = buildView(sample, () => true);
        expect([view.problems, view.watch, view.quiet]).toEqual([1, 1, ['Idle']]);
        expect(subject(view)).toBe('MFF daily report 04/03/2030: 1 problem, 1 to watch');
        expect(view.when).toBe('Monday 04/03/2030, 00:00 to 24:00');
        expect(view.needs).toEqual([{ module: 'Jobs', light: 'problem', text: '<b>3</b> failed.', link: { label: 'Jobs', path: '/dashboard?tab=jobs' } }]);
        expect(view.areas.map((a) => a.label)).toEqual(['Computing', 'Lab and people', 'MFF itself']);
        const page = printHtml(view);
        expect(page).toContain('&lt;b&gt;3&lt;/b&gt; failed.');
        expect(page).toContain('Per &lt;day&gt;');
        expect(page).toContain('href="https://mff.example.org/dashboard?tab=jobs"');
        expect(page).toContain('Did not answer.');
        // every module that answered has its block, on pages of their own; a day with next to nothing stays on one page
        expect(page.match(/<section class="blk">/g)).toHaveLength(2);
        expect(page).not.toContain('class="blocks apart"');
        expect(printHtml(buildView({ ...sample, parts: [...sample.parts, { ...sample.parts[0], id: 'more', label: 'More' }] }, () => true))).toContain('class="blocks apart"');
        expect(page).toContain('3 failed');
        expect(page).not.toMatch(/<script|<img|src=/i);
        const mail = emailHtml(view, { note: 'No PDF.', reportPath: '/dashboard?tab=daily_reports&report=1' });
        expect(mail).not.toContain('<svg');
        expect(mail).toContain('1 module had nothing to report.');
        expect(mail).toContain('Open this report in MFF');
        expect(subject(buildView(sample, (id) => id === 'core'))).toBe('MFF daily report 04/03/2030: all well');
        for (const graph of [sample.parts[0].part.graph, { type: 'line', labels: ['a', 'b'], values: [1, 2], goal: 5 }, { type: 'meters', rows: [{ name: 'disc', percent: 96, light: 'problem' }] }, { type: 'nights', labels: ['a'], lights: ['ok'] }]) {
            expect(graphSvg(graph)).toMatch(/^<svg .*<\/svg>$/);
            expect(graphSvg(graph)).not.toMatch(/NaN|Infinity|undefined/);
        }
    });

    (findChrome() ? test : test.skip)('Chrome makes a PDF of it', async () => {
        const pdf = await htmlToPdf(printHtml(buildView(sample, () => true)));
        expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    }, 120000);

    test('without Chrome the reason is said', async () => {
        await expect(htmlToPdf('<p>x</p>', { chrome: null })).rejects.toThrow('no Chrome or Chromium');
        expect(findChrome({ CHROME_PATH: '/nowhere/chrome' })).toBeNull();
    });
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_daily_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});
const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('dailyReport.test.js: the database part is skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('the daily report (real SQL)', () => {
    let admin, pool, reports, parts, dir, mails, clock, asked, pdfFails, mailFails;
    const ids = {};
    const users = { adm: ['administrator'], ann: ['facility_user'], bob: ['facility_user'], dee: ['facility_user'] };
    const loadUser = async (id) => {
        const name = Object.keys(ids).find((n) => ids[n] === Number(id));
        return name ? { id: ids[name], username: name, roles: users[name] } : null;
    };
    const make = () => createDailyReports({
        pool, parts, dir, loadUser, logger: quiet, now: () => new Date(clock),
        getModules: () => [{ id: 'jobs', label: 'Jobs' }, { id: 'shop', label: 'Shop' }, { id: 'desk', label: 'Desk' }, { id: 'idle', label: 'Idle' }],
        // Desk is private: its own rule alone decides, administrators included (here only dee)
        canAccess: async (user, moduleId) => (moduleId === 'desk' ? user.username === 'dee' : user.username === 'adm') || (user.username === 'ann' && moduleId === 'jobs'),
        coreNumbers: createCoreNumbers({ pool, getModules: () => [], folders: () => [], health: { reasons: () => [], hasRecordedFailure: () => false } }),
        renderPdf: async (html) => { if (pdfFails) throw new Error('no Chrome'); return Buffer.from(`%PDF-${html}`); },
        sendMail: async (message) => { if (mailFails) throw new Error('no mail server'); mails.push(message); },
        encrypt: (b) => Buffer.concat([Buffer.from('x'), b]), decrypt: (b) => b.subarray(1)
    });
    const rows = (table) => pool.query(`SELECT * FROM ${table}`);

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '..', 'install', 'schema.sql'), 'utf8'));
        await ensureDailyReportSchema(pool);
        for (const name of Object.keys(users)) {
            ids[name] = (await pool.query(`INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending)
                VALUES (?, 'x', ?, 'Person', ?, 'active', 'standard', 0)`, [name, name, `${name}@example.org`])).insertId;
        }
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-daily-'));
    }, 60000);
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });
    beforeEach(async () => {
        for (const t of ['core_daily_reports', 'core_daily_report_recipients', 'core_signin_failures', 'core_tickets']) await pool.query(`DELETE FROM ${t}`);
        mails = []; asked = []; pdfFails = false; mailFails = false;
        clock = new Date(2030, 2, 5, 0, 2).getTime();
        parts = createDailyReportParts({ logger: quiet });
        parts.register('jobs', (when) => { asked.push(when); return { light: 'problem', sentence: '3 jobs failed.', links: [{ label: 'Jobs', path: '/dashboard?tab=jobs' }] }; }, { area: 'computing' });
        parts.register('shop', () => ({ light: 'watch', sentence: 'Stock is low.' }), { area: 'people' });
        parts.register('desk', () => ({ light: 'watch', sentence: 'Two desks are full.' }), { area: 'people' });
        reports = make();
    });

    test('after midnight: asks about the day that ended and sends each recipient only what they can open', async () => {
        await reports.addRecipient(ids.adm);
        await reports.addRecipient(ids.ann);
        await recordSigninFailure(pool, new Date(2030, 2, 4, 9));
        await recordSigninFailure(pool, new Date(2030, 2, 4, 10));
        await pool.query("INSERT INTO core_tickets (user_id, title, description) VALUES (?, 'x', 'y')", [ids.bob]);
        await reports.tick();
        expect(asked).toEqual([{ day: '2030-03-04', from: new Date(2030, 2, 4), to: new Date(2030, 2, 5), jobStates: null }]);
        const [toAdm, toAnn] = ['adm', 'ann'].map((n) => mails.find((m) => m.to === `${n}@example.org`));
        expect(toAdm.subject).toBe('MFF daily report 04/03/2030: 1 problem, 1 to watch');
        expect(toAdm.html).toContain('2 failed sign-ins, 1 open ticket, no unfinished module updates.');
        expect(toAdm.html).toContain('Stock is low.');
        expect(toAdm.attachments).toMatchObject([{ filename: 'MFF-daily-report-2030-03-04.pdf', contentType: 'application/pdf' }]);
        expect(toAnn.subject).toBe('MFF daily report 04/03/2030: 1 problem');
        expect(toAnn.html).not.toMatch(/Stock is low|failed sign-ins|Shop|Idle|Desk/);
        expect(toAnn.attachments[0].content.toString()).not.toMatch(/Stock is low|failed sign-ins/);
        expect(toAdm.html).not.toContain('Desk');

        // never twice for a day, also after a restart
        await reports.tick();
        await make().tick();
        expect(mails).toHaveLength(2);
        expect(await rows('core_daily_reports')).toHaveLength(1);
        // the next night is a new report
        clock = new Date(2030, 2, 6, 0, 2).getTime();
        await reports.tick();
        expect(mails).toHaveLength(4);
    });

    test('Desk reports too, but its line is only in the copy of the person Desk\'s own rule lets in', async () => {
        for (const n of ['adm', 'ann', 'dee']) await reports.addRecipient(ids[n]);
        await reports.tick();
        const to = (n) => mails.find((m) => m.to === `${n}@example.org`);
        expect(to('dee').html).toContain('Two desks are full.');
        expect(to('dee').html).not.toContain('Stock is low.');
        expect(to('adm').html).not.toContain('Two desks are full.');
        expect(to('ann').html).not.toContain('Two desks are full.');
        const names = async (n) => { const me = await loadUser(ids[n]); const [r] = await reports.list(me); return JSON.stringify(await reports.get(me, r.id)); };
        expect(await names('dee')).toContain('Two desks are full.');
        expect(await names('adm')).not.toContain('Two desks are full.');
        expect(await names('ann')).not.toContain('Two desks are full.');
    });

    test('a midnight missed while MFF was off is made at start; just before the minute is up nothing is', async () => {
        clock = new Date(2030, 2, 5, 0, 0, 30).getTime();
        await reports.tick();
        expect(await rows('core_daily_reports')).toHaveLength(0);
        clock = new Date(2030, 2, 5, 14, 0).getTime();
        await reports.tick();
        expect((await reports.list(await loadUser(ids.adm))).map((r) => [r.date, r.email])).toEqual([['04/03/2030', 'none']]);
    });

    test('a stop half way never sends one person the same report again, and the others still get it', async () => {
        await reports.addRecipient(ids.adm);
        await reports.addRecipient(ids.ann);
        await reports.tick();
        await pool.query('UPDATE core_daily_reports SET delivered = 0');
        await pool.query('DELETE FROM core_daily_report_sends WHERE user_id = ?', [ids.ann]);
        mails = [];
        await make().tick();
        expect(mails.map((m) => m.to)).toEqual(['ann@example.org']);
    });

    test('without a PDF the e-mail still goes, saying so; an e-mail that fails is kept and said', async () => {
        await reports.addRecipient(ids.adm);
        pdfFails = true;
        await reports.tick();
        expect(mails[0].attachments).toBeUndefined();
        expect(mails[0].html).toContain('No PDF is attached: it could not be made (no Chrome).');
        mails = [];
        pdfFails = false;
        mailFails = true;
        clock = new Date(2030, 2, 6, 0, 2).getTime();
        await reports.tick();
        const me = await loadUser(ids.adm);
        const list = await reports.list(me);
        expect(list.map((r) => r.email)).toEqual(['failed', 'sent']);
        const open = await reports.get(me, list[0].id);
        expect(open.sends).toMatchObject([{ name: 'adm Person', sent: false, note: 'The e-mail was not sent: no mail server.' }]);
        expect((await reports.pdf(me, list[0].id)).content.toString()).toMatch(/^%PDF-/);
    });

    test('"make today\'s report now" is about today so far and goes to the person who asked only', async () => {
        await reports.addRecipient(ids.ann);
        clock = new Date(2030, 2, 5, 9, 30).getTime();
        const made = await reports.makeNow(await loadUser(ids.adm));
        expect(made).toMatchObject({ sent: true });
        expect(mails.map((m) => [m.to, m.subject])).toEqual([['adm@example.org', 'MFF daily report 05/03/2030: 1 problem, 1 to watch (test)']]);
        expect(mails[0].html).toContain('Tuesday 05/03/2030, 00:00 to 09:30');
        expect(asked).toEqual([{ day: '2030-03-05', from: new Date(2030, 2, 5), to: new Date(2030, 2, 5, 9, 30), jobStates: null }]);
        // the night's report is not taken by it
        clock = new Date(2030, 2, 6, 0, 2).getTime();
        await reports.tick();
        expect(mails.map((m) => m.to)).toEqual(['adm@example.org', 'ann@example.org']);
    });

    test('the page: opened by those Page Access allows, each sees only their modules, search, recipients by administrators', async () => {
        await reports.addRecipient(ids.ann);
        await reports.tick();
        let who = 'adm';
        const app = express().use(express.json()).use('/d', createDailyReportsRouter({
            reports, pool, logger: quiet,
            authenticate: (req, res, next) => { req.user = { id: ids[who], username: who, roles: users[who] }; next(); },
            checkRole: (allowed) => (req, res, next) => (allowed.some((r) => req.user.roles.includes(r)) ? next() : res.status(403).json({}))
        }));
        const id = (await request(app).get('/d/')).body.reports[0].id;
        const full = (await request(app).get(`/d/${id}`)).body.report;
        expect(full.areas.flatMap((a) => a.modules.map((m) => m.label))).toEqual(['Jobs', 'Shop', 'MFF']);
        expect((await request(app).get('/d/?search=stock')).body.reports).toHaveLength(1);
        expect((await request(app).get('/d/?search=nothing-like-this')).body.reports).toHaveLength(0);
        const file = await request(app).get(`/d/${id}/pdf`).buffer(true).parse((res, done) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => done(null, Buffer.concat(chunks))); });
        expect([file.headers['content-type'], file.headers['content-disposition']]).toEqual(['application/pdf', 'attachment; filename="MFF-daily-report-2030-03-04.pdf"']);
        expect((await request(app).get('/d/999999')).statusCode).toBe(404);

        who = 'ann';
        expect((await request(app).get('/d/')).statusCode).toBe(403);
        await pool.query("UPDATE setup_page_access SET allowed_roles = 'facility_user' WHERE page_key = 'daily_reports'");
        const mine = (await request(app).get(`/d/${id}`)).body.report;
        expect(mine.areas.flatMap((a) => a.modules.map((m) => m.label))).toEqual(['Jobs']);
        expect((await request(app).get('/d/?search=stock')).body.reports).toHaveLength(0);
        expect((await request(app).get('/d/')).body.mayManage).toBe(false);
        expect((await request(app).put(`/d/recipients/${ids.bob}`)).statusCode).toBe(403);
        expect((await request(app).delete(`/d/recipients/${ids.ann}`)).statusCode).toBe(403);
        who = 'adm';
        await pool.query("UPDATE setup_users SET status = 'inactive' WHERE id = ?", [ids.bob]);
        expect((await request(app).put(`/d/recipients/${ids.bob}`)).body.message).toBe('Only an active account can receive the report.');
        expect((await request(app).delete(`/d/recipients/${ids.ann}`)).statusCode).toBe(200);
        expect((await request(app).get('/d/')).body.recipients).toEqual([]);
        await pool.query("UPDATE setup_page_access SET allowed_roles = 'developer,administrator' WHERE page_key = 'daily_reports'");
        await pool.query("UPDATE setup_users SET status = 'active' WHERE id = ?", [ids.bob]);
    });

    test('a report that takes long goes on by itself, and only one is made at a time', async () => {
        let release;
        parts.register('jobs', () => new Promise((resolve) => { release = resolve; }), { area: 'computing' });
        const app = express().use(express.json()).use('/d', createDailyReportsRouter({
            reports, pool, logger: quiet, answerWithinMs: 20,
            authenticate: (req, res, next) => { req.user = { id: ids.adm, username: 'adm', roles: users.adm }; next(); },
            checkRole: () => (req, res, next) => next()
        }));
        expect((await request(app).post('/d/now')).body).toEqual({ success: true, report: null });
        expect((await request(app).get('/d/')).body.making).toBe(true);
        expect((await request(app).post('/d/now')).body.message).toBe('A report is already being made.');
        release({ light: 'ok', sentence: 'Fine.' });
        for (let i = 0; i < 100 && !mails.length; i++) await new Promise((r) => setTimeout(r, 20));
        expect(mails).toHaveLength(1);
        await new Promise((r) => setTimeout(r, 50));
        expect((await request(app).get('/d/')).body.making).toBe(false);
    });

    test('unfinished module updates are named on core\'s line', async () => {
        const numbers = createCoreNumbers({
            pool, getModules: () => [{ id: 'jobs', label: 'Jobs' }], folders: () => [{ name: 'jobs', moduleDir: __dirname }, { name: 'gone', moduleDir: '/nowhere' }, { name: 'broken', moduleDir: __dirname }, { name: 'cloned', moduleDir: __dirname }],
            hasDatabase: (id) => id === 'broken',
            health: { reasons: () => [{ code: 'failed' }], hasRecordedFailure: () => false }
        });
        expect(await numbers('2030-03-04')).toEqual({ failures: 0, tickets: 0, unfinished: ['Jobs', 'broken'] });
    });
});
