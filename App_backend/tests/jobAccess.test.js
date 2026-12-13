// The job system column: who is added and in what order, what is blocked first, and draining compute servers. Real SQL
// and the real routes with made-up machine and job providers; run with scripts/isolated-db.sh, skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_jobs_${process.pid}`;
const conf = (database) => ({
    socketPath: SOCKET, user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined,
    database, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true
});

const mockState = { pool: null };
jest.mock('../src/core/config/database', () => ({
    getConnection: (...a) => mockState.pool.getConnection(...a),
    query: (...a) => mockState.pool.query(...a),
    end: async () => {}
}));

const d = SOCKET ? describe : describe.skip;
if (!SOCKET) console.warn('jobAccess.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('job system access (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, linux, jobs, registry;
    const ids = {}, roles = {};
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const get = (url, who = 'adm') => request(app).get(`${API}/resources${url}`).set(as(who));
    const post = (url, body, who = 'adm') => request(app).post(`${API}/resources${url}`).set(as(who)).send(body);
    const put = (url, body, who = 'adm') => request(app).put(`${API}/resources${url}`).set(as(who)).send(body);

    // a made-up job system and two made-up servers
    let inJobs, calls, down, drained, machines, onMachine;
    const jobSystem = {
        key: 'jobs', label: 'Queue',
        status: async (users) => Object.fromEntries(users.map((u) => [u.id, { state: down ? 'unknown' : inJobs[u.username] || 'not_added' }])),
        choices: async () => ({ accounts: ['blue', 'green'], groupAccount: {} }),
        add: async (u, { account }, o) => {
            if (o.dryRun) return { commands: [`add ${u.username} to ${account}`] };
            calls.push(`add ${u.username} ${account}`);
            inJobs[u.username] = 'ready';
        },
        disable: async (u, o) => {
            if (o.dryRun) return { commands: [`block ${u.username}`] };
            calls.push(`block ${u.username}${o.cancelRunning ? ' all' : ''}`);
            inJobs[u.username] = 'blocked';
        },
        enable: async (u) => { calls.push(`enable ${u.username}`); inJobs[u.username] = 'ready'; },
        nodeState: async (name) => (name === 'node1' ? { state: 'idle' } : null),
        drain: async (name, owner) => { calls.push(`drain ${name} ${owner}`); drained.add(name); },
        resume: async (name, owner) => { calls.push(`resume ${name} ${owner}`); drained.delete(name); }
    };
    const machineProvider = {
        machines: async () => machines,
        check: async (id) => ({ accounts: onMachine[id].map((name, i) => ({ name, uid: 40000 + i, gid: 5000, group: 'staff', protected: null })) }),
        plan: async (id, wanted) => ({
            accounts: wanted.accounts.map((a) => {
                const there = onMachine[id].includes(a.name);
                if (there === a.enabled) return { name: a.name, result: 'ok' };
                return { name: a.name, result: 'change', actions: [{ do: a.enabled ? 'create' : 'disable' }] };
            })
        }),
        apply: async (id, wanted) => {
            for (const a of wanted.accounts) {
                calls.push(`linux ${a.enabled ? 'on' : 'off'} ${a.name} ${id}`);
                onMachine[id] = onMachine[id].filter((n) => n !== a.name).concat(a.enabled ? [a.name] : []);
            }
            return { accounts: wanted.accounts.map((a) => ({ name: a.name, done: true })) };
        }
    };

    async function addUser(name, role, storage = 0) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled, workspace_storage_enabled)
             VALUES (?, 'x', ?, 'Person', ?, 'active', 'standard', 0, 1, ?)`, [name, name, `${name}@example.org`, storage]);
        ids[name] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [r.insertId, roles[role]]);
    }
    const overview = async () => (await get('/jobs')).body;
    const person = async (name) => (await overview()).people[ids[name]];
    const want = (name, body) => put(`/jobs/users/${ids[name]}`, body);
    const linuxAccount = async (name, uid) => {
        await put('/linux/settings', { homeBase: '/home', orgGroup: { name: 'staff', gid: 5000 }, managedGroups: [], protected: [] });
        linux.check();
        await linux.check();
        const made = await post('/linux/accounts', { userId: ids[name], kind: 'university', uid });
        expect(made.body.message || '').toBe('');
        await linux.sync();
    };
    const applyLinux = async () => {
        await linux.sync();
        return post('/linux/apply', { expect: (await get('/linux')).body.pending.hash });
    };

    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}`);
        pool = mariadb.createPool(conf(DB));
        await pool.query(fs.readFileSync(path.join(__dirname, '../install/schema.sql'), 'utf8'));
        mockState.pool = pool;
        ({ signAccessToken } = require('../src/core/services/jwtService'));
        app = require('../src/core/index');
        request = require('supertest');
        linux = require('../src/core/services/linuxRegisterService');
        jobs = require('../src/core/services/jobAccessService');
        linux.setBeforeDisable(jobs.beforeDisable);
        registry = require('../src/core/services/moduleRegistry');
        for (const r of await pool.query('SELECT id, role FROM setup_roles')) roles[r.role] = r.id;
        await addUser('adm', 'administrator');
        await addUser('mgr', 'facility_manager');
        await addUser('amy', 'facility_user', 1);
        await addUser('bob', 'facility_user', 0);
    });
    afterAll(async () => {
        await pool.end();
        await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
        await admin.end();
    });
    beforeEach(async () => {
        for (const t of ['setup_job_access', 'setup_job_grants', 'core_job_drains', 'core_job_settings', 'setup_linux_accounts', 'core_linux_machines', 'core_linux_settings']) {
            await pool.query(`DELETE FROM ${t}`);
        }
        await pool.query("UPDATE setup_users SET status = 'active'");
        inJobs = {};
        calls = [];
        down = false;
        drained = new Set();
    });

    it('offers nothing without a job module', async () => {
        expect((await overview()).available).toBe(false);
        expect((await want('amy', { account: 'blue' })).statusCode).toBe(404);
        registry.registerModule({ id: 'queue', label: 'Queue', version: '1.0.0', mountPath: '/queue' });
        jobs.registerProvider('queue', jobSystem);
        expect(await overview()).toMatchObject({ available: true, label: 'Queue', drainBehind: false, choices: { accounts: ['blue', 'green'] } });
        expect((await get('/jobs', 'mgr')).statusCode).toBe(403);
    });

    it('shows what would be run, waits for server storage, then adds; blocking never deletes', async () => {
        const preview = await post(`/jobs/users/${ids.amy}/preview`, { wanted: true, account: 'blue' });
        expect(preview.body.commands).toEqual(['add amy to blue']);
        expect(calls).toEqual([]);
        expect((await want('amy', { wanted: true })).body.message).toBe('Choose the Queue account first.');
        expect((await want('amy', { wanted: true, account: 'red' })).statusCode).toBe(400);

        await want('bob', { wanted: true, account: 'green' });
        expect(await person('bob')).toMatchObject({ state: 'waiting', reason: 'Server storage comes first' });
        await want('amy', { wanted: true, account: 'blue' });
        expect(calls).toEqual(['add amy blue']);
        expect(await person('amy')).toMatchObject({ state: 'ready', account: 'blue' });
        await put('/storage', { kind: 'user', id: ids.bob, enabled: true });
        await jobs.sync();
        expect(calls).toEqual(['add amy blue', 'add bob green']);

        await want('amy', { wanted: false, cancelRunning: true });
        expect((await person('amy')).state).toBe('blocked');
        await pool.query("UPDATE setup_users SET status = 'inactive' WHERE id = ?", [ids.bob]);
        await jobs.sync();
        expect(calls.slice(2)).toEqual(['block amy all', 'block bob']);
    });

    it('keeps a failure with its reason and tries again', async () => {
        const add = jobSystem.add;
        jobSystem.add = async () => { throw new Error('the accounting server is away'); };
        await want('amy', { wanted: true, account: 'blue' });
        expect(await person('amy')).toMatchObject({ state: 'failed', reason: 'the accounting server is away' });
        jobSystem.add = add;
        await jobs.sync();
        expect((await person('amy')).state).toBe('ready');
    });

    it('waits for the Linux account, drains a server that lacks it only when told to, and gives it back', async () => {
        registry.registerModule({ id: 'machines', label: 'Machines', version: '1.0.0', mountPath: '/machines' });
        linux.registerProvider('machines', machineProvider);
        machines = [
            { id: '1', name: 'main', role: 'mff', state: 'ready', applyEnabled: true },
            { id: '2', name: 'node1', role: 'server', state: 'ready', applyEnabled: true }
        ];
        onMachine = { 1: [], 2: [] };
        await want('amy', { wanted: true, account: 'blue' });
        expect((await person('amy')).reason).toBe('The Linux account comes first');
        await linuxAccount('amy', 41000);
        expect((await person('amy')).reason).toBe('The Linux account is not yet on main');

        onMachine[1] = ['amy'];
        await put('/linux/accounts/' + (await get('/linux')).body.accounts[0].id, { takeOver: true });
        await linux.sync();
        await jobs.sync();
        expect(await person('amy')).toMatchObject({ state: 'waiting', reason: 'The Linux account is not yet on node1' });
        expect((await overview()).behind).toEqual([{ node: 'node1', people: ['amy'], managed: false }]);
        expect(calls).toEqual([]);

        expect((await put('/jobs/draining', { enabled: true })).statusCode).toBe(200);
        await jobs.sync();
        expect(calls).toEqual([]);                       // a machine MFF may not change is not drained
        await put('/linux/machines/2', { testMachine: true });
        await linux.sync();
        await jobs.sync();
        expect(calls).toEqual(['drain node1 core', 'add amy blue']);
        expect((await overview()).drained).toEqual([{ node: 'node1', why: 'accounts missing: amy' }]);

        onMachine[2] = ['amy'];
        await linux.sync();
        await jobs.sync();
        expect(calls.slice(2)).toEqual(['resume node1 core']);
        expect((await overview()).drained).toEqual([]);
    });

    it('counts a server as lacking an account only for what it needs to run work there', async () => {
        const plan = machineProvider.plan;
        let actions = ['refuse-sign-in', 'set-password', 'record'];
        machineProvider.plan = async (id, wanted) => ({ accounts: wanted.accounts.map((a) => ({ name: a.name, result: 'change', actions: actions.map((x) => ({ do: x })) })) });
        machines = [{ id: '2', name: 'node1', role: 'server', state: 'ready', applyEnabled: true }];
        onMachine = { 2: [] };
        await linux.sync();
        await linuxAccount('amy', 41000);
        const has = async () => (await linux.onServers([ids.amy])).get(ids.amy).machines[0].has;
        expect(await has()).toBe(true);
        actions = ['add-group'];
        linux.check();
        await linux.check();
        expect(await has()).toBe(false);
        machineProvider.plan = plan;
    });

    it('does not claim a drain the job system left alone', async () => {
        const drain = jobSystem.drain;
        jobSystem.drain = async () => ({ changed: false });
        machines = [{ id: '2', name: 'node1', role: 'server', state: 'ready', applyEnabled: true }];
        onMachine = { 2: [] };
        await linux.sync();
        await put('/linux/machines/2', { testMachine: true });
        await linuxAccount('amy', 41000);
        await put('/jobs/draining', { enabled: true });
        await want('amy', { wanted: true, account: 'blue' });
        expect((await overview()).drained).toEqual([]);
        jobSystem.drain = drain;
    });

    it('lets nobody take the name of a recorded account that no person has', async () => {
        await pool.query("INSERT INTO setup_linux_accounts (user_id, name, uid, group_name, gid, kind) VALUES (NULL, 'robot', 1100000, 'robot', 1100000, 'service')");
        const rename = require('../src/core/services/usernameChange');
        expect((await rename.problem(pool, { userId: ids.bob, from: 'bob', to: 'Robot' }))?.message).toMatch(/Linux account on record/);
    });

    it('blocks jobs before a Linux account is switched off, and waits when the job system cannot be read', async () => {
        machines = [{ id: '1', name: 'main', role: 'mff', state: 'ready', applyEnabled: true }];
        onMachine = { 1: [] };
        await linux.sync();
        await put('/linux/machines/1', { testMachine: true });
        await linuxAccount('amy', 41000);
        await applyLinux();
        await want('amy', { wanted: true, account: 'blue' });
        calls = [];

        const [record] = (await get('/linux')).body.accounts;
        down = true;
        await put(`/linux/accounts/${record.id}`, { wanted: false });
        const held = await applyLinux();
        expect(held.body.failed).toEqual([{ name: 'amy', reason: 'waiting for Queue: it could not be read' }]);
        expect(calls).toEqual([]);

        down = false;
        await applyLinux();
        expect(calls).toEqual(['block amy', 'linux off amy 1']);

        calls = [];
        await put(`/linux/accounts/${record.id}`, { wanted: true });
        await applyLinux();
        await jobs.sync();
        expect(calls).toEqual(['linux on amy 1', 'enable amy']);

        // the way out when the job system stays away
        calls = [];
        down = true;
        await put(`/linux/accounts/${record.id}`, { wanted: false });
        await want('amy', { linuxWithoutWaiting: true });
        await applyLinux();
        expect(calls).toEqual(['linux off amy 1']);
    });

    it('keeps the user name of someone it added, and records group ticks as people to add', async () => {
        const rename = require('../src/core/services/usernameChange');
        await want('amy', { wanted: true, account: 'blue' });
        await pool.query('DELETE FROM setup_linux_accounts');
        expect((await rename.problem(pool, { userId: ids.amy, from: 'amy', to: 'amy2' }))?.message).toMatch(/job system/);
        const role = roles.facility_user;
        expect((await put('/jobs/grants', { kind: 'role', id: role, enabled: true })).body.changed).toBe(true);
        expect(await overview()).toMatchObject({ grants: { roles: [role], groups: [] }, wishedBy: { [ids.bob]: ['role facility_user'] } });
    });
});
