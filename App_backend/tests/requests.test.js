// "Request a feature or change": the service (fake database), the routes, and REQ-<id> read from pulled commits.
const request = require('supertest');
const express = require('express');
const { createRequests, requestNumbers, RequestError } = require('../src/core/services/requestsService');
const { createRequestsRouter } = require('../src/core/routes/requestsRoutes');
const { runUpdateAll } = require('../src/core/services/moduleUpdateAll');

// a small stand-in for the three tables
function fakePool() {
    const state = { requests: [], notes: [], marks: {}, users: { 7: { id: 7, username: 'ann', email: 'ann@x.org', first_name: 'Ann' }, 8: { id: 8, username: 'bob', email: 'bob@x.org', first_name: 'Bob' } }, next: 1, nextNote: 1 };
    const joined = (r) => ({ ...r, requested_by: state.users[r.user_id].username, requester_email: state.users[r.user_id].email, assigned_to: r.assigned_to_id ? state.users[r.assigned_to_id].username : null, note_count: state.notes.filter((n) => n.request_id === r.id).length });
    const pool = {
        state,
        query: async (sql, params = []) => {
            if (/^INSERT INTO core_requests /.test(sql)) {
                const [user_id, text, page_path, page_title, project_label] = params;
                state.requests.push({ id: state.next, user_id, text, page_path, page_title, project_label, status: 'open', assigned_to_id: null, done_module: null, done_version: null, done_commit: null, done_at: null, created_at: new Date(2026, 11, 18, 10, 5), updated_at: new Date(2026, 11, 18, 10, 5) });
                return { insertId: state.next++ };
            }
            if (/FROM core_requests r JOIN setup_users u ON u.id = r.user_id LEFT JOIN/.test(sql)) {
                let rows = state.requests;
                if (/WHERE r\.user_id = \?/.test(sql)) rows = rows.filter((r) => r.user_id === params[0]);
                if (/WHERE r\.id = \?/.test(sql)) rows = rows.filter((r) => r.id === params[0]);
                if (/status IN/.test(sql)) rows = rows.filter((r) => ['open', 'in_progress'].includes(r.status));
                return rows.map(joined).sort((a, b) => (/DESC/.test(sql) ? b.id - a.id : a.id - b.id));
            }
            if (/FROM core_request_notes n/.test(sql)) return state.notes.filter((n) => n.request_id === params[0]).map((n) => ({ ...n, username: state.users[n.user_id].username }));
            if (/^INSERT INTO core_request_notes/.test(sql)) { state.notes.push({ id: state.nextNote++, request_id: params[0], user_id: params[1], note: params[2], created_at: new Date() }); return {}; }
            if (/^UPDATE core_requests SET status = \?/.test(sql)) { state.requests.find((r) => r.id === params[1]).status = params[0]; return {}; }
            if (/^UPDATE core_requests SET assigned_to_id/.test(sql)) { state.requests.find((r) => r.id === params[1]).assigned_to_id = params[0]; return {}; }
            if (/SELECT id FROM setup_users/.test(sql)) return state.users[params[0]] ? [{ id: params[0] }] : [];
            if (/SELECT r\.id, r\.status, r\.text, u\.email/.test(sql)) { const r = state.requests.find((x) => x.id === params[0]); return r ? [{ ...r, ...state.users[r.user_id] }] : []; }
            if (/^UPDATE core_requests SET status = 'done'/.test(sql)) {
                Object.assign(state.requests.find((r) => r.id === params[4]), { status: 'done', done_module: params[0], done_version: params[1], done_commit: params[2], done_at: params[3] });
                return {};
            }
            if (/SELECT commit_hash FROM core_request_marks/.test(sql)) return state.marks[params[0]] ? [{ commit_hash: state.marks[params[0]] }] : [];
            if (/INSERT INTO core_request_marks/.test(sql)) { state.marks[params[0]] = params[1]; return {}; }
            throw new Error(`unexpected sql: ${sql}`);
        }
    };
    return pool;
}

const mails = [];
const make = (extra = {}) => {
    const pool = fakePool();
    mails.length = 0;
    return { pool, service: createRequests({ pool, sendMail: async (to, subject, body) => { mails.push({ to, subject, body }); }, now: () => new Date(2026, 11, 20, 9, 0), appName: 'Test app', ...extra }) };
};

test('REQ numbers are found in commit messages, once each, in any case', () => {
    expect(requestNumbers('Fix the date box (REQ-12)\n\nreq-7 and REQ-12 again, REQ-x, XREQ-5, REQ-')).toEqual([12, 7]);
    expect(requestNumbers('')).toEqual([]);
});

test('a request keeps the page, the project, the person and the time; a user sees only their own, staff see all', async () => {
    const { service } = make();
    const made = await service.create({ userId: 7, text: '  Please add a colour column  ', pagePath: '/dashboard?tab=lab', pageTitle: 'Lab > Equipment', projectLabel: 'P1' });
    expect(made).toEqual({ id: 1, code: 'REQ-1' });
    await service.create({ userId: 8, text: 'Another thing', pagePath: '/search', pageTitle: 'Advanced Search' });
    const mine = await service.list({ userId: 7, staff: false });
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ code: 'REQ-1', text: 'Please add a colour column', pagePath: '/dashboard?tab=lab', pageTitle: 'Lab > Equipment', project: 'P1', requestedBy: 'ann', status: 'open' });
    expect((await service.list({ userId: 7, staff: true })).map((r) => r.code)).toEqual(['REQ-2', 'REQ-1']);
    await expect(service.create({ userId: 7, text: ' ' })).rejects.toMatchObject({ status: 400 });
    await expect(service.details(2, { userId: 7, staff: false })).rejects.toMatchObject({ status: 404 });
});

test('notes by the owner and by staff; state and assignee only the allowed ones', async () => {
    const { service } = make();
    await service.create({ userId: 7, text: 'Something useful' });
    await service.addNote(1, { userId: 7, staff: false }, 'More detail');
    const d = await service.addNote(1, { userId: 8, staff: true }, 'Planned for Lab');
    expect(d.notes.map((n) => [n.by, n.note])).toEqual([['ann', 'More detail'], ['bob', 'Planned for Lab']]);
    expect((await service.setStatus(1, 'in_progress')).status).toBe('in_progress');
    await expect(service.setStatus(1, 'done')).rejects.toMatchObject({ status: 400 });
    expect((await service.assign(1, 8)).assignedTo).toBe('bob');
    await expect(service.assign(1, 99)).rejects.toMatchObject({ status: 400 });
    expect((await service.open()).map((r) => r.code)).toEqual(['REQ-1']);
});

test('commits with REQ-1 mark it done with module, version and date, and mail the requester once', async () => {
    const { service, pool } = make();
    await service.create({ userId: 7, text: 'Add the colour column' });
    await service.create({ userId: 8, text: 'Other' });
    const marked = await service.markInstalled({ moduleId: 'lab', version: '0.1.40', commits: [{ hash: 'a'.repeat(40), message: 'Lab: colour column\n\nREQ-1' }, { hash: 'b'.repeat(40), message: 'unrelated REQ-99' }] });
    expect(marked).toEqual([{ id: 1, code: 'REQ-1', moduleId: 'lab', mailed: true }]);
    expect(pool.state.requests[0]).toMatchObject({ status: 'done', done_module: 'lab', done_version: '0.1.40' });
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe('ann@x.org');
    expect(mails[0].subject).toBe('REQ-1 is coded and installed in production');
    expect(mails[0].body).toContain('lab 0.1.40, 20/12/2026');
    expect(await service.markInstalled({ moduleId: 'lab', version: '0.1.41', commits: [{ hash: 'c', message: 'REQ-1 again' }] })).toEqual([]);
    expect(mails).toHaveLength(1);
});

test('a mail that cannot be sent is not fatal', async () => {
    const warnings = [];
    const { service, pool } = make({ sendMail: async () => { throw new Error('smtp down'); }, logger: { warn: (m) => warnings.push(m) } });
    await service.create({ userId: 7, text: 'Add the colour column' });
    const marked = await service.markInstalled({ moduleId: 'core', version: '0.1.1', commits: [{ hash: 'a', message: 'REQ-1' }] });
    expect(marked[0].mailed).toBe(false);
    expect(pool.state.requests[0].status).toBe('done');
    expect(warnings[0]).toContain('REQ-1');
});

test('pulled commits are read with git log before..after; core reads since its last start', async () => {
    const calls = [];
    const git = async (dir, args) => {
        calls.push(args.join(' '));
        if (args[0] === 'rev-parse') return { ok: true, stdout: 'new\n', stderr: '' };
        return { ok: true, stdout: 'h1\x1fCore: thing\n\nREQ-1\x1e', stderr: '' };
    };
    const { service, pool } = make({ git });
    await service.create({ userId: 7, text: 'Core thing' });
    expect(await service.markCoreSinceLastStart({ dir: '/core', version: '0.1.5' })).toEqual([]);   // first start: remembers only
    expect(pool.state.marks.core).toBe('new');
    pool.state.marks.core = 'old';
    const marked = await service.markCoreSinceLastStart({ dir: '/core', version: '0.1.5' });
    expect(marked.map((m) => m.code)).toEqual(['REQ-1']);
    expect(calls.some((c) => c.includes('old..new'))).toBe(true);
    expect(pool.state.marks.core).toBe('new');
});

test('Update all marks the requests of each pulled module after its update', async () => {
    const seen = [];
    const result = await runUpdateAll({
        modules: [{ id: 'lab' }, { id: 'fin' }], requiresOf: () => [],
        deps: {
            backup: async () => {}, pull: async (id) => (id === 'lab' ? { before: 'a', after: 'b' } : { before: 'c', after: 'c' }),
            installDeps: async () => {}, schema: async () => ({}), config: async () => ({}),
            installed: async (id, range) => { seen.push([id, range]); return [{ code: 'REQ-1' }]; }
        },
        report: () => {}, log: () => {}
    });
    expect(result.failed).toEqual([]);
    expect(seen).toEqual([['lab', { before: 'a', after: 'b' }]]);
});

describe('routes', () => {
    const app = (user) => {
        const { service } = make();
        const a = express();
        a.use(express.json());
        a.use('/requests', createRequestsRouter({ service, authenticate: (req, res, next) => { req.user = user; next(); }, logger: { error() {} } }));
        return { a, service };
    };
    test('anyone signed in can ask and list their own; only administrators or developers act and read /open', async () => {
        const { a } = app({ id: 7, roles: ['facility_user'] });
        const made = await request(a).post('/requests').send({ text: 'Please', pagePath: '/x', pageTitle: 'X' });
        expect(made.status).toBe(201);
        expect(made.body.request.code).toBe('REQ-1');
        expect((await request(a).get('/requests')).body.requests).toHaveLength(1);
        expect((await request(a).get('/requests/open')).status).toBe(403);
        expect((await request(a).put('/requests/1/status').send({ status: 'declined' })).status).toBe(403);
        expect((await request(a).post('/requests').send({ text: '' })).status).toBe(400);
        expect((await request(a).get('/requests/9')).status).toBe(404);
    });
    test('an administrator sets the state and the assignee and reads the open list', async () => {
        const { a, service } = app({ id: 8, roles: ['administrator'] });
        await service.create({ userId: 7, text: 'From Ann' });
        expect((await request(a).put('/requests/1/status').send({ status: 'in_progress' })).body.request.status).toBe('in_progress');
        expect((await request(a).put('/requests/1/assign').send({ userId: 8 })).body.request.assignedTo).toBe('bob');
        expect((await request(a).get('/requests/open')).body.requests.map((r) => r.code)).toEqual(['REQ-1']);
        expect((await request(a).get('/requests')).body.staff).toBe(true);
    });
});

test('RequestError carries its status', () => {
    expect(new RequestError(404, 'x').status).toBe(404);
});
