// Shared chart data helper, the two Users & Groups statistics endpoints, job positions on users, and the startup
// self-heal that creates the job-position table/column on an existing deployment. The database is an in-memory
// stand-in that answers the exact queries the code runs (and records them, so filters can be asserted).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const USERS = {
    1: { id: 1, username: 'dev', email: 'dev@x', group_id: null, roles: ['developer'] },
    2: { id: 2, username: 'fu', email: 'fu@x', group_id: null, roles: ['facility_user'] },
    3: { id: 3, username: 'fs', email: 'fs@x', group_id: null, roles: ['facility_staff'] },
    4: { id: 4, username: 'adm', email: 'adm@x', group_id: null, roles: ['administrator'] }
};
const JOB_POSITIONS = [{ id: 1, name: 'PhD student' }, { id: 2, name: 'Postdoc' }];
const log = [];
let updated = null;

const fakeConn = {
    async query(sql, p = []) {
        const q = sql.replace(/\s+/g, ' ').trim();
        log.push({ q, p });
        if (/FROM setup_users u LEFT JOIN setup_user_roles ur/.test(q)) {
            const u = USERS[Number(p[0])];
            return u ? u.roles.map((role) => ({ username: u.username, email: u.email, group_id: u.group_id, role })) : [];
        }
        if (/^SELECT id FROM setup_users WHERE id = \?/.test(q)) return USERS[Number(p[0])] ? [{ id: Number(p[0]) }] : [];
        if (/COUNT\(\*\) AS members FROM setup_users u LEFT JOIN setup_groups g/.test(q)) {
            return [{ group_id: 1, group_name: 'Smith lab', members: 4n }, { group_id: 2, group_name: 'Jones lab', members: '2' }, { group_id: null, group_name: 'No group', members: 1 }];
        }
        if (/COUNT\(\*\) AS users FROM setup_users u LEFT JOIN setup_job_positions jp/.test(q)) {
            return [{ position_id: 1, position: 'PhD student', users: 3 }, { position_id: null, position: 'Not set', users: 1 }];
        }
        if (/^SELECT id FROM setup_job_positions WHERE id = \?/.test(q)) return JOB_POSITIONS.filter((j) => j.id === p[0]).map((j) => ({ id: j.id }));
        if (/^SELECT id, name FROM setup_job_positions ORDER BY/.test(q)) return JOB_POSITIONS;
        if (/^UPDATE setup_users SET (.+) WHERE id = \?/.test(q)) { updated = { q, p }; return { affectedRows: 1 }; }
        if (/FROM setup_user_roles ur JOIN setup_roles r/.test(q)) return [];
        return [];
    },
    release() {}
};

jest.mock('../src/core/config/database', () => ({
    getConnection: async () => fakeConn,
    query: (...a) => fakeConn.query(...a),
    end: async () => {}
}));

const request = require('supertest');
const app = require('../src/core/index');
const { signAccessToken } = require('../src/core/services/jwtService');
const { toChartSlices, chartResponse } = require('../src/core/utils/chartData');
const { ensureJobPositionsSchema, DEFAULT_JOB_POSITIONS } = require('../src/core/services/jobPositionsService');

const API = process.env.API_BASE_PATH || '/api';
const auth = (id) => ({ Authorization: `Bearer ${signAccessToken({ sub: id, username: USERS[id].username })}` });

describe('toChartSlices', () => {
    test('numbers become numbers, BigInt/strings normalised, empty names named, zero dropped, biggest first', () => {
        const out = toChartSlices([
            { id: 1, label: 'Small', n: '2' },
            { id: 2n, label: null, n: 5n },
            { id: 3, label: 'Zero', n: 0 },
            { id: 4, label: 'Bad', n: 'x' },
            { id: 5, label: '  ', n: 3 }
        ], { key: 'id', name: 'label', value: 'n', unknownName: 'Not set' });
        expect(out).toEqual([
            { key: 2, name: 'Not set', value: 5 },
            { key: 5, name: 'Not set', value: 3 },
            { key: 1, name: 'Small', value: 2 }
        ]);
    });
    test('defaults, null key falls back to the name, meta columns, sort off, non-array input', () => {
        expect(toChartSlices([{ key: null, name: 'A', value: 1 }, { key: 'b', name: 'B', value: 2 }])[1]).toEqual({ key: 'A', name: 'A', value: 1 });
        expect(toChartSlices([{ name: 'A', value: 1, extra: 9n }], { meta: ['extra'] })[0].meta).toEqual({ extra: 9 });
        expect(toChartSlices([{ name: 'A', value: 1 }, { name: 'B', value: 2 }], { sort: false }).map((s) => s.name)).toEqual(['A', 'B']);
        expect(toChartSlices(undefined)).toEqual([]);
        expect(chartResponse([{ name: 'A', value: 1 }])).toEqual({ success: true, data: [{ key: 'A', name: 'A', value: 1 }] });
    });
});

describe('GET /reports/groups-distribution', () => {
    test('needs a login and a staff-level role', async () => {
        expect((await request(app).get(`${API}/reports/groups-distribution`)).statusCode).toBe(401);
        expect((await request(app).get(`${API}/reports/groups-distribution`).set(auth(2))).statusCode).toBe(403);
    });
    test.each([[3], [4], [1]])('answers the shared shape for user %i', async (id) => {
        const res = await request(app).get(`${API}/reports/groups-distribution`).set(auth(id));
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({
            success: true,
            data: [
                { key: 1, name: 'Smith lab', value: 4 },
                { key: 2, name: 'Jones lab', value: 2 },
                { key: 'No group', name: 'No group', value: 1 }
            ]
        });
    });
});

describe('GET /reports/job-roles-distribution', () => {
    const last = () => log.filter((l) => /COUNT\(\*\) AS users/.test(l.q)).pop();
    test('needs a login and a staff-level role', async () => {
        expect((await request(app).get(`${API}/reports/job-roles-distribution`)).statusCode).toBe(401);
        expect((await request(app).get(`${API}/reports/job-roles-distribution`).set(auth(2))).statusCode).toBe(403);
    });
    test('counts active users only, everyone by default, "Not set" for users without a position', async () => {
        const res = await request(app).get(`${API}/reports/job-roles-distribution`).set(auth(3));
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual([{ key: 1, name: 'PhD student', value: 3 }, { key: 'Not set', name: 'Not set', value: 1 }]);
        expect(last().q).toContain("u.status = 'active'");
        expect(last().q).not.toContain('u.group_id');
        expect(last().p).toEqual([]);
    });
    test('groupId filters by that group, groupId=0 means no group, junk is a 400', async () => {
        await request(app).get(`${API}/reports/job-roles-distribution?groupId=7`).set(auth(3));
        expect(last().q).toContain('u.group_id = ?');
        expect(last().p).toEqual([7]);
        await request(app).get(`${API}/reports/job-roles-distribution?groupId=0`).set(auth(3));
        expect(last().q).toContain('u.group_id IS NULL');
        for (const bad of ['abc', '-1', '1.5']) {
            expect((await request(app).get(`${API}/reports/job-roles-distribution?groupId=${bad}`).set(auth(3))).statusCode).toBe(400);
        }
    });
});

describe('job position on users', () => {
    test('GET /users/job-positions lists them for any logged-in user and is not read as a user id', async () => {
        expect((await request(app).get(`${API}/users/job-positions`)).statusCode).toBe(401);
        const res = await request(app).get(`${API}/users/job-positions`).set(auth(2));
        expect(res.statusCode).toBe(200);
        expect(res.body.jobPositions).toEqual([{ id: 1, name: 'PhD student' }, { id: 2, name: 'Postdoc' }]);
    });
    test('PUT stores a valid position, clears with empty, rejects an unknown one without touching the user', async () => {
        updated = null;
        let res = await request(app).put(`${API}/users/3`).set(auth(4)).send({ job_position_id: 2 });
        expect(res.statusCode).toBe(200);
        expect(updated.q).toContain('job_position_id = ?');
        expect(updated.p).toEqual([2, 3]);
        updated = null;
        res = await request(app).put(`${API}/users/3`).set(auth(4)).send({ job_position_id: '' });
        expect(res.statusCode).toBe(200);
        expect(updated.p).toEqual([null, 3]);
        updated = null;
        for (const bad of [99, 'abc', 1.5]) {
            res = await request(app).put(`${API}/users/3`).set(auth(4)).send({ job_position_id: bad });
            expect(res.statusCode).toBe(400);
            expect(res.body.message).toBe('Unknown job position');
        }
        expect(updated).toBeNull();
    });
    test('a user who is not an admin cannot set it', async () => {
        expect((await request(app).put(`${API}/users/3`).set(auth(2)).send({ job_position_id: 1 })).statusCode).toBe(403);
    });
});

describe('ensureJobPositionsSchema (startup self-heal)', () => {
    function schemaPool({ hasColumn }) {
        const calls = [];
        const conn = {
            async query(sql, p) {
                const q = sql.replace(/\s+/g, ' ').trim();
                calls.push({ q, p });
                if (/FROM information_schema\.COLUMNS/.test(q)) return hasColumn ? [{ 1: 1 }] : [];
                return { affectedRows: 1 };
            },
            release() {}
        };
        return { calls, pool: { getConnection: async () => conn } };
    }
    test('on a deployment without it: creates the table, seeds every position, adds the column and the FK', async () => {
        const { calls, pool } = schemaPool({ hasColumn: false });
        expect(await ensureJobPositionsSchema(pool)).toEqual({ addedColumn: true });
        expect(calls[0].q).toMatch(/^CREATE TABLE IF NOT EXISTS setup_job_positions/);
        const seeded = calls.filter((c) => /^INSERT IGNORE INTO setup_job_positions/.test(c.q)).map((c) => c.p[0]);
        expect(seeded).toEqual(DEFAULT_JOB_POSITIONS);
        expect(calls.some((c) => /ADD COLUMN job_position_id/.test(c.q))).toBe(true);
        expect(calls.some((c) => /FOREIGN KEY \(job_position_id\)/.test(c.q))).toBe(true);
    });
    test('already healed: nothing is altered, seeding is INSERT IGNORE so admin edits survive', async () => {
        const { calls, pool } = schemaPool({ hasColumn: true });
        expect(await ensureJobPositionsSchema(pool)).toEqual({ addedColumn: false });
        expect(calls.some((c) => /ALTER TABLE/.test(c.q))).toBe(false);
    });
    test('the facility list is the old app\'s job_position values', () => {
        expect(DEFAULT_JOB_POSITIONS).toEqual(['PhD student', 'Master student', 'PI', 'Staff', 'Postdoc', 'Senior Postdoc', 'RA', 'SRA', 'Technician', 'SO', 'SSO', 'Other']);
    });
});

test('coreApi exposes the chart helpers to modules', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../src/core/index.js'), 'utf8');
    expect(src).toMatch(/toChartSlices:/);
    expect(src).toMatch(/chartResponse:/);
});
