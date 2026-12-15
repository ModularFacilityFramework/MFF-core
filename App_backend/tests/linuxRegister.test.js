// The register of Linux accounts (compare only): numbers, hand-over, refusals, what each machine is asked, and that a
// recorded person cannot be renamed. Real SQL and the real routes with a made-up machine provider; run with
// scripts/isolated-db.sh, skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const mariadb = require('mariadb');

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const DB = `mff_test_linux_${process.pid}`;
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
if (!SOCKET) console.warn('linuxRegister.test.js skipped: run it with scripts/isolated-db.sh (MFF_TEST_DB_SOCKET)');

d('Linux account register (real SQL)', () => {
    let admin, pool, app, request, signAccessToken, linux, registry, changes;
    const ids = {}, roles = {};
    let groupId;
    const API = process.env.API_BASE_PATH || '/api';
    const as = (name) => ({ Authorization: `Bearer ${signAccessToken({ sub: ids[name], username: name })}` });
    const get = (url, who = 'adm') => request(app).get(`${API}/resources${url}`).set(as(who));
    const post = (url, body, who = 'adm') => request(app).post(`${API}/resources${url}`).set(as(who)).send(body);
    const put = (url, body, who = 'adm') => request(app).put(`${API}/resources${url}`).set(as(who)).send(body);

    // made-up machines: the app's own server, a compute server that is off, and a workstation
    const account = (name, uid, more = {}) => ({ name, uid, gid: 5000, group: 'staff', fullName: '', protected: null, ...more });
    let machines, reports, asked, applied;
    const provider = {
        machines: async () => machines,
        check: async (id) => reports[id],
        plan: async (id, wanted) => {
            asked[id] = wanted;
            return {
                accounts: wanted.accounts.map((a) => {
                    const there = reports[id].accounts.find((x) => x.name === a.name);
                    if (!there) return a.enabled ? { name: a.name, uid: a.uid, result: 'change', actions: [{ do: 'create' }] } : { name: a.name, uid: a.uid, result: 'ok' };
                    return { name: a.name, uid: a.uid, result: a.takeOver ? 'ok' : 'take-over' };
                })
            };
        },
        apply: () => { applied += 1; }
    };
    const overview = async () => (await get('/linux')).body;
    const recorded = async (name) => (await overview()).accounts.find((a) => a.name === name);
    const compare = async () => { linux.check(); await linux.check(); };

    async function addUser(name, role, group = null) {
        const r = await pool.query(
            `INSERT INTO setup_users (username, password_hash, first_name, last_name, email, status, account_type, registration_pending, totp_enabled, group_id)
             VALUES (?, 'x', ?, 'Person', ?, 'active', 'standard', 0, 1, ?)`, [name, name, `${name}@example.org`, group]);
        ids[name] = r.insertId;
        await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [r.insertId, roles[role]]);
    }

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
        registry = require('../src/core/services/moduleRegistry');
        changes = require('../src/core/services/usernameChange');
        for (const r of await pool.query('SELECT id, role FROM setup_roles')) roles[r.role] = r.id;
        groupId = (await pool.query("INSERT INTO setup_groups (group_name) VALUES ('Blue lab')")).insertId;
        await addUser('adm', 'administrator');
        await addUser('mgr', 'facility_manager');
        await addUser('old1', 'facility_user', groupId);
        await addUser('new1', 'facility_user', groupId);
        await addUser('split', 'facility_user');
        await addUser('out1', 'facility_user');
        await addUser('root', 'facility_user');
        await addUser('Capital', 'facility_user');
    });
    afterAll(async () => {
        if (pool) await pool.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
    });
    beforeEach(async () => {
        for (const t of ['setup_linux_accounts', 'setup_linux_grants', 'setup_linux_signin', 'core_linux_windows_yes', 'core_linux_machines', 'core_linux_settings', 'core_grant_changes']) {
            await pool.query(`DELETE FROM ${t}`);
        }
        machines = [
            { id: '1', name: 'main', role: 'mff', state: 'ready' },
            { id: '2', name: 'compute', role: 'server', state: 'off', reason: 'switched off' },
            { id: '3', name: 'desk1', role: 'workstation', state: 'ready' }
        ];
        reports = {
            1: { accounts: [account('old1', 40001), account('split', 40002), account('svc1', 1002, { gid: 1002, group: 'svc1' }), account('someone', 40009)], groups: [{ name: 'staff', gid: 5000 }] },
            3: { accounts: [account('old1', 40001), account('split', 49999)], groups: [] }
        };
        asked = {};
        applied = 0;
    });

    it('offers nothing until a module registers a provider', async () => {
        expect((await overview())).toEqual({ success: true, available: false });
        expect((await post('/linux/check', {})).statusCode).toBe(404);
        registry.registerModule({ id: 'machines', label: 'Machines', version: '1.0.0', mountPath: '/machines' });
        expect(linux.registerProvider('machines', { machines: () => [] })).toBe(false);
        expect(linux.registerProvider('machines', provider)).toBe(true);
        expect(linux.registerProvider('intruder', provider)).toBe(false);
        expect((await overview()).available).toBe(true);
        expect((await get('/linux', 'mgr')).statusCode).toBe(403);
    });

    it('records nothing before a machine has been read', async () => {
        const res = await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
        expect([res.statusCode, /Check the machines first/.test(res.body.message)]).toEqual([409, true]);
    });

    it('takes over an existing account only on a yes, with its own number', async () => {
        await compare();
        const looked = (await get(`/linux/candidate?userId=${ids.old1}`)).body;
        expect(looked.problems).toEqual([]);
        expect(looked.found.map((f) => [f.machine, f.uid])).toEqual([['desk1', 40001], ['main', 40001]]);
        expect((await post('/linux/accounts', { userId: ids.old1, kind: 'university' })).statusCode).toBe(409);
        const res = await post('/linux/accounts', { userId: ids.old1, kind: 'university', takeOver: true, uid: 12345 });
        expect(res.body.account.uid).toBe(40001);
        await compare();
        expect((await recorded('old1')).status.state).toBe('waiting');   // the compute server is off
        machines = machines.filter((m) => m.id !== '2');
        await compare();
        expect((await recorded('old1')).status).toEqual({ state: 'ready', details: [{ machine: 'main', result: 'ready' }] });
        expect(applied).toBe(0);
    });

    it('asks servers for every account and workstations for none', async () => {
        await compare();
        await put('/linux/settings', { homeBase: '/home/people', orgGroup: { name: 'staff', gid: 5000 }, managedGroups: [{ name: 'jobs', gid: 6000 }] });
        await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
        await post('/linux/accounts', { name: 'svc1', kind: 'service', takeOver: true });
        await compare();
        expect(asked['3'].accounts).toEqual([]);
        expect(asked['1'].protected).toContain('root');
        expect(asked['1'].accounts).toEqual([
            { name: 'new1', uid: 41000, kind: 'university', group: { name: 'staff', gid: 5000 }, groups: ['jobs'], enabled: true, takeOver: false, reopen: false,
                fullName: 'new1 Person', shell: '/bin/bash', home: '/home/people/new1', makeHome: true },
            { name: 'svc1', uid: 1002, kind: 'service', group: { name: 'svc1', gid: 1002 }, groups: [], enabled: true, takeOver: true, reopen: false,
                fullName: '', shell: '/usr/sbin/nologin', home: '/home/people/svc1', makeHome: false }
        ]);
        const row = await recorded('new1');
        expect(row.status.details[0]).toEqual({ machine: 'compute', result: 'waiting', reason: 'switched off' });
        expect(row.status.details[1]).toEqual({ machine: 'main', result: 'change', actions: ['create'] });
    });

    it('gives an outside person a number from its own range and their own group, never reused', async () => {
        await compare();
        const first = (await post('/linux/accounts', { userId: ids.out1, kind: 'outside' })).body.account;
        expect(first.uid).toBe(1100000);
        expect(await recorded('out1')).toMatchObject({ group: 'out1', gid: 1100000, wanted: true });
        await put(`/linux/accounts/${first.id}`, { wanted: false });
        await compare();
        expect(await recorded('out1')).toMatchObject({ wanted: false });
        expect(asked['1'].accounts).toEqual([]);    // never made, so nothing to disable
        const second = (await post('/linux/accounts', { name: 'robot', kind: 'service' })).body.account;
        expect(second.uid).toBe(1100001);
    });

    it('refuses protected names, names Linux cannot hold, and numbers in use', async () => {
        await compare();
        const problems = async (id) => (await get(`/linux/candidate?userId=${id}`)).body.problems.join(' ');
        expect(await problems(ids.root)).toMatch(/protected/);
        expect(await problems(ids.Capital)).toMatch(/cannot be a Linux name/);
        expect(await problems(ids.split)).toMatch(/Different numbers/);
        expect((await post('/linux/accounts', { userId: ids.split, kind: 'university', takeOver: true })).statusCode).toBe(409);
        await put('/linux/settings', { homeBase: '/home', orgGroup: { name: 'staff', gid: 5000 } });
        const taken = await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 40009 });
        expect(taken.body.message).toMatch(/belongs to someone on main/);
        expect((await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 1100005 })).statusCode).toBe(400);
        expect((await put('/linux/settings', { homeBase: '../x' })).statusCode).toBe(400);
        expect((await put('/linux/settings', { homeBase: '/home', managedGroups: [{ name: 'sudo', gid: 27 }] })).statusCode).toBe(400);
    });

    it('lists the members of a ticked group as to be added, and records nothing for them', async () => {
        await put('/linux/grants', { kind: 'group', id: groupId, enabled: true });
        const answer = await overview();
        expect(answer.wishedBy[ids.new1]).toEqual(['group Blue lab']);
        expect(answer.accounts).toEqual([]);
    });

    it('refuses to rename someone who has a Linux account', async () => {
        await compare();
        await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
        const problem = await changes.problem(pool, { userId: ids.out1, from: 'out1', to: 'out2' });
        expect(problem.status).toBe(409);
        expect(problem.message).toMatch(/Linux account "out1"/);
    });

    describe('changing machines', () => {
        let calls, fail;
        const changing = {
            ...provider,
            plan: async (id, wanted) => {
                asked[id] = wanted;
                return {
                    accounts: wanted.accounts.map((a) => {
                        const there = reports[id].accounts.find((x) => x.name === a.name);
                        const as = { name: a.name, uid: a.uid };
                        if (!there) return a.enabled ? { ...as, result: 'change', actions: [{ do: 'create' }] } : { ...as, result: 'ok' };
                        if (!a.takeOver && !there.managed) return { ...as, result: 'take-over' };
                        return !!there.expired === !a.enabled ? { ...as, result: 'ok' } : { ...as, result: 'change', actions: [{ do: a.enabled ? 'enable' : 'disable' }] };
                    })
                };
            },
            apply: async (id, wanted, { actor }) => {
                calls.push({ id, actor, accounts: wanted.accounts.map((a) => `${a.name}:${a.enabled ? 'on' : 'off'}`) });
                return {
                    accounts: wanted.accounts.map((a) => {
                        if (fail.includes(`${id}:${a.name}`)) return { name: a.name, done: false, error: 'disk full' };
                        reports[id].accounts = [...reports[id].accounts.filter((x) => x.name !== a.name), account(a.name, a.uid, { managed: true, expired: !a.enabled })];
                        return { name: a.name, done: true, error: null };
                    })
                };
            }
        };
        const testOn = (id, testMachine = true) => put(`/linux/machines/${id}`, { testMachine });
        const apply = async () => {
            await linux.sync();     // the compare that follows every change, finished
            return post('/linux/apply', { expect: (await overview()).pending.hash });
        };
        const ready = async () => {
            linux.registerProvider('machines', changing);
            machines = [
                { id: '1', name: 'main', role: 'mff', state: 'ready', applyEnabled: true },
                { id: '2', name: 'compute', role: 'server', state: 'ready', applyEnabled: true },
                { id: '3', name: 'spare', role: 'workstation', state: 'ready', applyEnabled: true }
            ];
            reports = { 1: { accounts: [] }, 2: { accounts: [] }, 3: { accounts: [] } };
            await compare();
            await put('/linux/settings', { homeBase: '/home', orgGroup: { name: 'staff', gid: 5000 } });
        };
        const addPerson = async () => {
            await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
            await linux.sync();
        };
        beforeEach(async () => {
            calls = [];
            fail = [];
            registry.registerModule({ id: 'machines', label: 'Machines', version: '1.0.0', mountPath: '/machines' });
        });
        const settled = () => linux.sync();

        it('changes nothing until a test machine is chosen, and then only that one', async () => {
            await ready();
            await addPerson();
            expect(calls).toEqual([]);
            expect((await overview()).pending.changes).toEqual([]);
            expect((await put('/linux/machines/1', { mode: 'on' })).statusCode).toBe(400);     // there is no such setting
            machines[2].applyEnabled = false;
            await compare();
            expect((await testOn('3')).statusCode).toBe(409);
            machines[2].applyEnabled = true;
            await compare();
            expect((await testOn('3')).statusCode).toBe(200);
            await settled();
            expect(calls).toEqual([]);     // listed, waiting for the yes
            expect((await overview()).pending.changes).toMatchObject([{ name: 'new1', machine: 'spare', actions: ['create'] }]);
        });

        it('does what was seen after a yes, then catches up by itself, and closes without a second yes', async () => {
            await ready();
            await addPerson();
            await testOn('3');
            await settled();
            expect((await post('/linux/apply', { expect: 'something else' })).statusCode).toBe(409);
            expect((await apply()).body.message).toBe('The changes were made.');
            expect(calls).toEqual([{ id: '3', actor: 'adm', accounts: ['new1:on'] }]);
            expect((await overview()).testPassed).toBe(true);

            calls = [];
            await settled();     // every other machine that allows it, with nothing to switch on
            expect(calls).toEqual([{ id: '1', actor: 'automatic', accounts: ['new1:on'] }, { id: '2', actor: 'automatic', accounts: ['new1:on'] }]);

            calls = [];
            const id = (await recorded('new1')).id;
            await put(`/linux/accounts/${id}`, { wanted: false });
            await settled();
            expect(calls).toEqual([{ id: '1', actor: 'automatic', accounts: ['new1:off'] }, { id: '2', actor: 'automatic', accounts: ['new1:off'] }]);
            const log = await pool.query("SELECT actor, machine, actions, ok FROM core_linux_log WHERE account = 'new1' ORDER BY id");
            expect(log.map((l) => [l.actor, l.machine, l.actions, l.ok])).toEqual([
                ['adm', 'spare', 'create', 1], ['automatic', 'main', 'create', 1], ['automatic', 'compute', 'create', 1],
                ['automatic', 'main', 'disable', 1], ['automatic', 'compute', 'disable', 1]]);
        });

        it('makes nothing anywhere when one machine would refuse, and closes what a failure left behind', async () => {
            await ready();
            await testOn('3');
            await post('/linux/accounts', { userId: ids.old1, kind: 'university', uid: 42000 });
            await apply();
            await settled();
            calls = [];

            await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
            await settled();
            reports[2].accounts.push(account('new1', 41000));     // then made by hand on one machine: not handed over
            await settled();
            let { pending } = await overview();
            expect(pending.changes).toEqual([]);
            expect(pending.blocked).toMatchObject([{ name: 'new1', reason: expect.stringContaining('compute') }]);
            expect(calls).toEqual([]);

            reports[2].accounts = reports[2].accounts.filter((a) => a.name !== 'new1');
            await compare();
            fail = ['2:new1'];
            const res = await apply();
            expect(res.body.failed).toEqual([{ name: 'new1', reason: 'compute: disk full' }]);
            expect(reports[1].accounts.find((a) => a.name === 'new1').expired).toBe(true);
            calls = [];
            await settled();     // no yes any more: not tried again by itself
            expect(calls.flatMap((c) => c.accounts).filter((a) => a === 'new1:on')).toEqual([]);
        });

        it('sends no outside person to a machine without the rule', async () => {
            await ready();
            await testOn('3');
            await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
            await settled();
            const { pending } = await overview();
            expect(pending.changes).toEqual([]);
            expect(pending.blocked).toMatchObject([{ name: 'out1' }]);
            expect(calls).toEqual([]);
        });

        it('ends open sessions of a switched-off account only when asked, and lists removed machines', async () => {
            const sent = [];
            await ready();
            linux.registerProvider('machines', {
                ...changing,
                removed: async () => [{ name: 'gone', removedAt: '2026-12-01T10:00:00Z', accounts: [{ name: 'new1', uid: 41000, enabled: false }] }],
                plan: async (id, wanted) => {
                    const answer = await changing.plan(id, wanted);
                    return { ...answer, accounts: answer.accounts.map((a) => (wanted.accounts.find((w) => w.name === a.name).enabled ? a : { ...a, sessions: 2 })) };
                },
                apply: async (id, wanted, more) => {
                    sent.push(...wanted.accounts.map((a) => ({ id, name: a.name, enabled: a.enabled, endSessions: a.endSessions })));
                    return changing.apply(id, wanted, more);
                }
            });
            machines = machines.map((m) => ({ ...m, canEndSessions: m.id === '3' }));
            await compare();
            await testOn('3');
            await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
            await apply();
            const { id } = await recorded('new1');
            const end = () => post(`/linux/accounts/${id}/end-sessions`, {});
            expect((await end()).statusCode).toBe(409);       // switched on: nothing to end
            await put(`/linux/accounts/${id}`, { wanted: false });
            await apply();
            expect(sent.some((a) => a.endSessions !== undefined)).toBe(false);
            expect((await recorded('new1')).sessions).toEqual([{ machineId: '3', machine: 'spare', count: 2, canEnd: true }]);
            expect((await overview()).removedMachines).toHaveLength(1);
            sent.length = 0;
            expect((await end()).body).toMatchObject({ done: 1, message: 'The sessions were ended.' });
            expect(sent).toEqual([{ id: '3', name: 'new1', enabled: false, endSessions: true }]);
        });

        describe('a Windows PC', () => {
            // A stand-in for the machine module: a Windows PC keeps only the list of campus logins that may sign in, and the
            // app server (id 1) can also make the account and windows_home of a person allowed on a PC.
            let stored, held, winCalls, mffCalls, windowsHomes, homeFails, companion;
            const WIN = new Set(['5']);
            const withHome = (a) => a.windowsHome === true;
            const standIn = {
                ...changing,
                check: async (id) => (WIN.has(id)
                    ? { accounts: [...stored[id].map((name) => ({ name, signIn: true })), ...held[id].map((name) => ({ name, signIn: false }))] }
                    : reports[id]),
                plan: async (id, wanted) => {
                    if (id === '1' && wanted.accounts.some(withHome)) {
                        companion = wanted;
                        return {
                            accounts: wanted.accounts.map((a) => {
                                const there = reports[id].accounts.find((x) => x.name === a.name);
                                const actions = [...(there ? [] : [{ do: 'create' }, { do: 'make-home' }]), ...(windowsHomes.has(a.name) ? [] : [{ do: 'make-windows-home' }])];
                                return actions.length ? { name: a.name, uid: a.uid, result: 'change', actions } : { name: a.name, uid: a.uid, result: 'ok' };
                            })
                        };
                    }
                    if (!WIN.has(id)) return changing.plan(id, wanted);
                    asked[id] = wanted;
                    return {
                        accounts: wanted.accounts.map((a) => {
                            const now = stored[id].includes(a.campusLogin);
                            if (a.signIn === now) return { name: a.campusLogin, result: 'ok' };
                            return { name: a.campusLogin, result: 'change', actions: [{ do: a.signIn ? 'add' : 'remove' }] };     // the machine module's own words
                        })
                    };
                },
                apply: async (id, wanted, more) => {
                    if (id === '1' && wanted.accounts.some(withHome)) {
                        mffCalls.push({ actor: more.actor, accounts: wanted.accounts });
                        return {
                            accounts: wanted.accounts.map((a) => {
                                if (homeFails.has(a.name)) return { name: a.name, done: false, error: 'home folder is not yours' };
                                if (!reports[id].accounts.some((x) => x.name === a.name)) reports[id].accounts.push(account(a.name, a.uid, { shell: a.shell, managed: true }));
                                windowsHomes.add(a.name);
                                return { name: a.name, done: true, error: null, windowsHome: 'made' };
                            })
                        };
                    }
                    if (!WIN.has(id)) return changing.apply(id, wanted, more);
                    winCalls.push({ actor: more.actor, list: wanted.accounts.map((a) => `${a.campusLogin}:${a.signIn ? 'in' : 'out'}`) });
                    stored[id] = wanted.accounts.filter((a) => a.signIn).map((a) => a.campusLogin);
                    held[id] = wanted.accounts.filter((a) => !a.signIn).map((a) => a.campusLogin);
                    return { accounts: wanted.accounts.map((a) => ({ name: a.campusLogin, done: true, error: null })) };
                }
            };
            const tick = (kind, id, enabled = true, uid) => put('/linux/signin', { kind, id, machineId: '5', enabled, ...(uid ? { uid } : {}) });
            const settings = async () => JSON.parse((await pool.query('SELECT value FROM core_linux_settings WHERE id = 1'))[0]?.value || '{}');
            const accountRows = () => pool.query('SELECT id, user_id, name, uid, gid, group_name, wanted, taken_over, approved, windows_only FROM setup_linux_accounts ORDER BY id');
            const yes = async () => (await overview()).pending.windows;
            const applyPc = async () => {
                await linux.sync();
                return post('/linux/windows/apply', { expect: (await yes()).hash });
            };
            const others = () => calls.filter((c) => c.id !== '1');
            // Linux machines that all allow changes, one Windows PC; the people already have an account on the app server
            const withPc = async (onServer = ['new1', 'split', 'old1']) => {
                await ready();
                linux.registerProvider('machines', standIn);
                stored = { 5: [] };
                held = { 5: [] };
                winCalls = [];
                mffCalls = [];
                windowsHomes = new Set();
                homeFails = new Set();
                companion = null;
                machines[0].windowsHome = true;
                machines.push({ id: '5', name: 'pc1', role: 'workstation', os: 'windows', state: 'ready', applyEnabled: true });
                reports[1].accounts = onServer.map((n, i) => account(n, 41000 + i, { shell: '/bin/bash' }));
                await compare();
                calls = [];
            };

            it('is sent only campus logins, with no number, home folder or password, and the app server is asked only about the folder', async () => {
                await withPc();
                expect((await tick('user', ids.new1)).statusCode).toBe(200);
                await settled();
                expect(asked['5']).toEqual({ version: 3, os: 'windows', accounts: [{ mffUserId: ids.new1, username: 'new1', campusLogin: 'new1', signIn: true }] });
                expect((await overview()).machines.find((m) => m.id === '5')).toMatchObject({ role: 'workstation', os: 'windows', mode: 'off', testMachine: false });
                // an account that is there is used as it is: its own number, group and shell, no takeover, and the folder asked for
                expect(companion.accounts).toMatchObject([{ name: 'new1', uid: 41000, group: { name: 'staff', gid: 5000 }, shell: '/bin/bash', takeOver: false, enabled: true, makeHome: false, windowsHome: true }]);
                expect(await accountRows()).toEqual([]);
                expect((await yes()).changes).toMatchObject([{ name: 'new1', machine: 'pc1', actions: ['make-windows-home', 'allow-sign-in'] }]);
            });

            it('sends nothing to any other Linux machine through the whole path, and changes neither the test state nor a Linux account', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.split, kind: 'university', uid: 41001, takeOver: true });
                await put(`/linux/accounts/${(await recorded('split')).id}`, { wanted: false });
                await settled();
                calls = [];
                const rowsBefore = await accountRows();
                const settingsBefore = await settings();
                const nusbfBefore = JSON.stringify(reports[1].accounts);

                await tick('user', ids.new1);
                await tick('user', ids.split);                // has a Linux account that is switched off: still a campus login
                await settled();                              // the 5-minute compare
                expect(winCalls).toEqual([]);                 // waits for the yes
                expect((await yes()).changes.map((c) => c.name).sort()).toEqual(['new1', 'split']);
                expect((await applyPc()).statusCode).toBe(200);
                expect(stored['5'].sort()).toEqual(['new1', 'split']);
                await settled();
                await settled();
                expect((await yes()).changes).toEqual([]);

                await tick('user', ids.new1, false);          // untick: at once
                await settled();
                expect(stored['5']).toEqual(['split']);
                await tick('user', ids.split, false);
                await settled();
                expect(stored['5']).toEqual([]);

                expect(calls).toEqual([]);                    // not one normal Linux change, on any machine
                expect(others()).toEqual([]);
                expect(mffCalls.length).toBe(1);              // the app server was asked once, for the folders only
                expect(mffCalls[0].accounts.map((a) => a.name).sort()).toEqual(['new1', 'split']);
                expect(JSON.stringify(reports[1].accounts)).toBe(nusbfBefore);     // the existing accounts are exactly as they were
                expect(await accountRows()).toEqual(rowsBefore);
                expect(await settings()).toEqual(settingsBefore);
                expect(settingsBefore.testPassed).toBeFalsy();
                expect(settingsBefore.signInTested).toBeFalsy();
                expect((await overview()).machines.filter((m) => m.os !== 'windows').map((m) => m.mode)).toEqual(['off', 'off', 'off']);
                expect(asked['2'].accounts.map((a) => a.name)).not.toContain('new1');
                expect(asked['3'].accounts.map((a) => a.name)).not.toContain('new1');
            });

            it('does the same when the Linux machines are already switched on, and a Windows yes never counts for a Linux one', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.old1, kind: 'university', uid: 41002, takeOver: true });
                await testOn('3');
                await settled();
                await post('/linux/apply', { expect: (await overview()).pending.hash });
                await settled();
                await testOn('3', false);
                await settled();
                expect((await settings()).testPassed).toBe(true);
                expect((await overview()).machines.filter((m) => m.os !== 'windows').map((m) => m.mode)).toEqual(['on', 'on', 'on']);
                calls = [];
                const rowsBefore = await accountRows();

                await tick('user', ids.new1);
                await settled();
                expect((await applyPc()).statusCode).toBe(200);
                await settled();
                await tick('user', ids.new1, false);
                await settled();
                expect(stored['5']).toEqual([]);
                expect(winCalls.length).toBe(2);
                expect(calls).toEqual([]);                    // the Linux machines got nothing
                expect(await accountRows()).toEqual(rowsBefore);
                await tick('user', ids.new1);
                await settled();
                expect((await overview()).pending.changes).toEqual([]);
                expect((await post('/linux/apply', { expect: '' })).statusCode).toBe(409);
                expect(winCalls.length).toBe(2);
            });

            it('makes a new person a no-login account on the app server only, with their University number, and leaves it all in place on untick', async () => {
                await withPc(['split']);
                // nobody knows the number: say so, do nothing
                const none = await tick('user', ids.new1);
                expect([none.statusCode, /University number/.test(none.body.message)]).toEqual([409, true]);
                expect(await accountRows()).toEqual([]);
                expect((await overview()).windowsNeedsNumber).toContain(ids.new1);
                expect((await tick('user', ids.new1, true, 120)).statusCode).toBe(409);       // not a University number
                expect((await tick('user', ids.new1, true, 41555)).statusCode).toBe(200);
                expect(await accountRows()).toMatchObject([{ name: 'new1', uid: 41555, gid: 5000, group_name: 'staff', wanted: 0, windows_only: 1 }]);
                await settled();
                expect((await yes()).changes).toMatchObject([{ name: 'new1', machine: 'pc1', actions: ['create', 'make-home', 'make-windows-home', 'allow-sign-in'] }]);
                expect(winCalls).toEqual([]);                  // not before the yes

                expect((await applyPc()).statusCode).toBe(200);
                // the account and the folder come first, then the sign-in
                expect(mffCalls).toHaveLength(1);
                expect(mffCalls[0].accounts).toMatchObject([{ name: 'new1', uid: 41555, group: { name: 'staff', gid: 5000 }, shell: '/usr/sbin/nologin',
                    makeHome: true, home: '/home/new1', takeOver: false, enabled: true, windowsHome: true }]);
                expect(reports[1].accounts.find((a) => a.name === 'new1')).toMatchObject({ uid: 41555, shell: '/usr/sbin/nologin' });
                expect(stored['5']).toEqual(['new1']);
                expect(others()).toEqual([]);                  // no other Linux machine was asked to do anything
                expect(reports[2]).toEqual({ accounts: [] });
                expect(reports[3]).toEqual({ accounts: [] });
                expect((await settings()).testPassed).toBeFalsy();
                expect((await overview()).accounts.find((a) => a.name === 'new1')).toMatchObject({ windowsOnly: true, wanted: false, uid: 41555 });
                await settled();
                await settled();
                expect((await yes()).changes).toEqual([]);
                expect(asked['2'].accounts.map((a) => a.name)).not.toContain('new1');      // the Linux compare does not know them

                // untick: only the sign-in goes; the account, the number, the folder stay
                const calmBefore = JSON.stringify([await accountRows(), reports[1].accounts, [...windowsHomes]]);
                mffCalls = [];
                await tick('user', ids.new1, false);
                await settled();
                expect(stored['5']).toEqual([]);
                expect(mffCalls).toEqual([]);
                expect(JSON.stringify([await accountRows(), reports[1].accounts, [...windowsHomes]])).toBe(calmBefore);
                expect(others()).toEqual([]);
            });

            it('turns the same account into a login account when Linux access is given later, with the same number', async () => {
                await withPc(['split']);
                await tick('user', ids.new1, true, 41555);
                await settled();
                await applyPc();
                const row = (await accountRows()).find((r) => r.name === 'new1');
                expect(row).toMatchObject({ uid: 41555, wanted: 0, windows_only: 1 });
                expect((await put(`/linux/accounts/${row.id}`, { wanted: true })).statusCode).toBe(200);
                expect((await accountRows()).find((r) => r.name === 'new1')).toMatchObject({ uid: 41555, gid: 5000, wanted: 1, windows_only: 0 });
                await settled();
                // now the Linux machines are asked for it like any other account
                expect(asked['2'].accounts.find((a) => a.name === 'new1')).toMatchObject({ uid: 41555, enabled: true, shell: '/bin/bash', home: '/home/new1' });
                expect(calls).toEqual([]);                     // and still nothing is done without the Linux yes
            });

            it('does not let a person in when their account or folder on the app server fails, and says why', async () => {
                await withPc(['split']);
                await tick('user', ids.new1, true, 41555);
                await settled();
                homeFails.add('new1');
                const result = await applyPc();
                expect(result.body.message).toMatch(/home folder is not yours/);
                expect(winCalls).toEqual([]);                  // the PC was never asked
                expect(stored['5']).toEqual([]);
                expect((await pool.query('SELECT 1 FROM core_linux_windows_yes')).length).toBe(0);
                expect((await yes()).changes).toMatchObject([{ name: 'new1', actions: expect.arrayContaining(['allow-sign-in']) }]);
                homeFails.clear();
                expect((await applyPc()).statusCode).toBe(200);
                expect(stored['5']).toEqual(['new1']);
                expect(others()).toEqual([]);
            });

            it('holds a person back, with the reason, until the app server can make the windows_home folder', async () => {
                await withPc();
                machines[0].windowsHome = false;
                await compare();
                await tick('user', ids.new1);
                await settled();
                expect((await yes()).changes).toEqual([]);
                expect((await yes()).blocked).toMatchObject([{ name: 'new1', reason: expect.stringMatching(/cannot make the windows_home folder yet/) }]);
                expect((await post('/linux/windows/apply', { expect: '' })).statusCode).toBe(409);
                expect(winCalls).toEqual([]);
                expect(mffCalls).toEqual([]);
            });

            it('is never the test machine, has no sign-in rule to switch, and a failed apply sets nothing', async () => {
                await withPc();
                const test = await testOn('5');
                expect([test.statusCode, /never the test machine/.test(test.body.message)]).toEqual([409, true]);
                const rule = await put('/linux/machines/5', { signIn: 'enforce' });
                expect(rule.statusCode).toBe(409);
                expect((await overview()).machines.find((m) => m.id === '5')).toMatchObject({ mode: 'off', testMachine: false });
                await tick('user', ids.new1);
                await settled();
                const failing = { ...standIn, apply: async (id, wanted, more) => (WIN.has(id)
                    ? { accounts: wanted.accounts.map((a) => ({ name: a.campusLogin, done: false, error: 'directory down' })) }
                    : standIn.apply(id, wanted, more)) };
                linux.registerProvider('machines', failing);
                const result = await applyPc();
                expect(result.body.message).toMatch(/directory down/);
                expect((await settings()).testPassed).toBeFalsy();
                expect(calls).toEqual([]);
                expect((await pool.query('SELECT 1 FROM core_linux_windows_yes')).length).toBe(0);     // a failed yes is not kept
            });

            it('has no tick for an outside person, who has no campus login, and lists a ticked group by its people', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                const outside = await tick('user', ids.out1);
                expect([outside.statusCode, /no campus login/.test(outside.body.message)]).toEqual([409, true]);
                expect((await tick('group', groupId)).statusCode).toBe(200);     // old1 and new1
                await settled();
                expect(asked['5'].accounts.map((a) => a.campusLogin)).toEqual(['new1', 'old1']);
                // a person who is no longer active is not allowed, whatever is ticked
                await pool.query("UPDATE setup_users SET status = 'inactive' WHERE id = ?", [ids.old1]);
                await settled();
                expect(asked['5'].accounts.map((a) => a.campusLogin)).toEqual(['new1']);
                await pool.query("UPDATE setup_users SET status = 'active' WHERE id = ?", [ids.old1]);
            });

            it('holds back a member of a ticked group whose University number is not known, and asks for it', async () => {
                await withPc(['new1']);
                expect((await tick('group', groupId)).statusCode).toBe(200);     // old1 has no account anywhere
                await settled();
                const pending = await yes();
                expect(pending.changes.map((c) => c.name)).toEqual(['new1']);
                expect(pending.blocked).toMatchObject([{ name: 'old1', reason: expect.stringMatching(/University number is needed/) }]);
                expect((await overview()).windowsNeedsNumber).toContain(ids.old1);
            });

            it('does not make an account with a wrong group: without the main group of university accounts nobody is created', async () => {
                await withPc(['split']);
                await put('/linux/settings', { homeBase: '/home', orgGroup: null });
                const refused = await tick('user', ids.new1, true, 41555);
                expect([refused.statusCode, /main group of university accounts/.test(refused.body.message)]).toEqual([409, true]);
                expect(await accountRows()).toEqual([]);
                expect((await tick('group', groupId)).statusCode).toBe(200);
                await settled();
                expect((await yes()).blocked).toMatchObject([{ reason: expect.stringMatching(/main group of university accounts is not set/) }, { reason: expect.stringMatching(/main group/) }]);
                expect(mffCalls).toEqual([]);
            });

            it('asks for a yes before letting a person in, takes a person off without one, and a tick put back needs a new yes', async () => {
                await withPc();
                await tick('user', ids.new1);
                await settled();
                expect(winCalls).toEqual([]);
                expect(stored['5']).toEqual([]);
                expect((await yes()).changes).toMatchObject([{ name: 'new1', machine: 'pc1', actions: ['make-windows-home', 'allow-sign-in'], os: 'windows' }]);
                expect((await post('/linux/windows/apply', { expect: 'stale' })).statusCode).toBe(409);
                await applyPc();
                expect(stored['5']).toEqual(['new1']);
                expect(winCalls).toEqual([{ actor: 'adm', list: ['new1:in'] }]);
                await settled();
                expect((await yes()).changes).toEqual([]);

                winCalls = [];
                await tick('user', ids.new1, false);
                await settled();
                expect(stored['5']).toEqual([]);
                expect(winCalls).toEqual([{ actor: 'automatic', list: ['new1:out'] }]);
                await tick('user', ids.new1);               // put back: a new yes is needed
                await settled();
                expect(stored['5']).toEqual([]);
                expect((await yes()).changes).toMatchObject([{ name: 'new1', actions: ['allow-sign-in'] }]);     // the folder is there already
            });

            it('keeps out a person the PC holds but does not allow, and never lets a person in through another person\'s change', async () => {
                await withPc();
                await tick('user', ids.new1);
                await tick('user', ids.split);
                await settled();
                await applyPc();
                expect(stored['5'].sort()).toEqual(['new1', 'split']);
                await tick('user', ids.new1, false);
                await settled();
                expect([stored['5'], held['5']]).toEqual([['split'], ['new1']]);
                await tick('user', ids.new1);               // waits for a yes
                await tick('user', ids.split, false);       // goes at once
                await settled();
                expect(winCalls[winCalls.length - 1].list.sort()).toEqual(['new1:out', 'split:out']);
                expect(stored['5']).toEqual([]);
                expect((await yes()).changes).toMatchObject([{ name: 'new1', machine: 'pc1', actions: ['allow-sign-in'] }]);
                await applyPc();
                expect(stored['5']).toEqual(['new1']);
            });

            it('hands back whoever the PC holds that MFF does not know, and keeps the campus login when the person is renamed', async () => {
                await withPc();
                stored[5] = ['stranger'];
                await compare();
                await tick('user', ids.new1);
                await settled();
                expect(asked['5'].accounts).toEqual([
                    { mffUserId: ids.new1, username: 'new1', campusLogin: 'new1', signIn: true },
                    { mffUserId: null, username: 'stranger', campusLogin: 'stranger', signIn: true }
                ]);
                await applyPc();
                expect(stored['5'].sort()).toEqual(['new1', 'stranger']);
                const problem = await changes.problem(pool, { userId: ids.new1, from: 'new1', to: 'new9' });
                expect([problem.status, /campus login on pc1/.test(problem.message)]).toEqual([409, true]);
                await tick('user', ids.new1, false);
                await settled();
                await settled();
                expect(await changes.problem(pool, { userId: ids.new1, from: 'new1', to: 'new9' })).toMatchObject({ message: expect.stringMatching(/campus login on pc1/) });     // still held (signIn false)
            });
        });

        describe('signing in', () => {
            const HASH = `$2b$10$${'a'.repeat(53)}`;
            const rules = { ...changing,
                plan: async (id, wanted) => {
                    const answer = await changing.plan(id, wanted);
                    return {
                        ...answer, echo: wanted,     // a careless helper: no hash may be kept from this
                        signIn: wanted.accounts.filter((a) => a.signIn !== undefined).map((a) => ({
                            name: a.name, allowed: a.signIn, allowedNow: !!(reports[id].allowed || []).includes(a.name) }))
                    };
                },
                apply: async (id, wanted, more) => {
                    const answer = await changing.apply(id, wanted, more);
                    if (wanted.signInRule === 'enforce') {
                        reports[id].allowed = [...new Set([...(reports[id].allowed || []).filter((n) => !wanted.accounts.some((a) => a.name === n)),
                            ...wanted.accounts.filter((a) => a.signIn).map((a) => a.name)])];
                    }
                    return answer;
                } };
            const v2 = async (outsideRule = true) => {
                await ready();
                linux.registerProvider('machines', rules);
                machines = machines.map((m) => ({ ...m, wantedVersion: 2, outsideRule }));
                await pool.query('UPDATE setup_users SET password_hash = ? WHERE id = ?', [HASH, ids.out1]);
                await compare();
            };
            const sent = (id, name) => asked[id].accounts.find((a) => a.name === name);

            it('lets anyone in on the app server, administrators on compute servers and the ticked on workstations', async () => {
                await v2();
                machines[2].role = 'workstation';
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                await post('/linux/accounts', { userId: ids.adm, kind: 'university', uid: 43000 });
                await settled();
                expect([sent('1', 'out1').signIn, sent('2', 'out1').signIn, sent('2', 'adm').signIn]).toEqual([true, false, true]);
                expect(sent('1', 'out1').passwordHash).toBeUndefined();     // compare only: no password leaves
                await testOn('1');
                await settled();
                expect(sent('1', 'out1').passwordHash).toBe(HASH);
                expect(sent('2', 'out1').passwordHash).toBeUndefined();
                expect(sent('1', 'adm').passwordHash).toBeUndefined();     // university people keep their university password
                expect(asked['3']).toMatchObject({ version: 2, signInRule: 'report', accounts: [] });

                expect((await put('/linux/signin', { kind: 'user', id: ids.out1, machineId: '1', enabled: true })).statusCode).toBe(404);
                await put('/linux/signin', { kind: 'user', id: ids.out1, machineId: '3', enabled: true });
                expect((await testOn('3')).statusCode).toBe(200);
                await settled();
                expect(sent('3', 'out1')).toMatchObject({ signIn: true, passwordHash: HASH });
                const kept = await pool.query('SELECT plan, report FROM core_linux_machines');
                expect(JSON.stringify(kept)).not.toContain(HASH);
                expect(JSON.stringify(await overview())).not.toContain(HASH);
            });

            it('sends no password to a machine without the outside rule', async () => {
                await v2(false);
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                await testOn('1');
                await settled();
                expect(sent('1', 'out1')).toMatchObject({ signIn: true });
                expect(sent('1', 'out1').passwordHash).toBeUndefined();
            });

            it('only reports the rule until it is enforced, a test machine first', async () => {
                await v2();
                machines[2].role = 'workstation';
                await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
                await settled();
                expect((await overview()).signInReport).toContainEqual({ machine: 'main', name: 'new1', allowed: true, reason: null });
                const rule = (id, signIn) => put(`/linux/machines/${id}`, { signIn });
                expect((await rule('1', 'enforce')).body.message).toBe('Try the sign-in rule on the test machine first.');
                await testOn('3');
                await put('/linux/signin', { kind: 'user', id: ids.new1, machineId: '3', enabled: true });
                await apply();
                expect((await rule('1', 'enforce')).body.message).toBe('Try the sign-in rule on the test machine first.');
                expect((await rule('3', 'enforce')).statusCode).toBe(200);
                await settled();
                expect((await overview()).pending.changes).toMatchObject([{ machine: 'spare', actions: ['allow-sign-in'] }]);
                expect((await apply()).body.failed).toEqual([]);
                // both tests passed: the test machine is a machine like the others
                expect((await overview()).machines.find((m) => m.id === '3')).toMatchObject({ mode: 'on', testMachine: true });
                expect((await rule('1', 'enforce')).statusCode).toBe(200);
            });

            it('shuts nobody out by itself when a rule is switched to enforce', async () => {
                await v2();
                machines[2].role = 'workstation';
                await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
                await testOn('3');
                await put('/linux/signin', { kind: 'user', id: ids.new1, machineId: '3', enabled: true });
                await apply();
                await put('/linux/machines/3', { signIn: 'enforce' });
                await apply();
                reports['2'].allowed = ['new1'];      // not an administrator, yet can get into the compute server today
                await settled();
                calls = [];
                expect((await put('/linux/machines/2', { signIn: 'enforce' })).statusCode).toBe(200);
                await settled();
                expect(calls).toEqual([]);
                expect((await overview()).pending.changes).toMatchObject([{ name: 'new1', machine: 'compute', actions: ['refuse-sign-in'] }]);
                await apply();
                expect(calls.map((c) => c.id)).toEqual(['2']);
            });

            it('asks again for a new workstation tick', async () => {
                await v2();
                machines[2].role = 'workstation';
                machines.push({ id: '4', name: 'desk4', role: 'workstation', state: 'ready', applyEnabled: true, wantedVersion: 2, outsideRule: true });
                reports['4'] = { accounts: [] };
                await settled();
                await testOn('3');
                await post('/linux/accounts', { userId: ids.new1, kind: 'university', uid: 41000 });
                await apply();
                await settled();
                calls = [];
                await put('/linux/signin', { kind: 'group', id: groupId, machineId: '4', enabled: true });
                await settled();
                expect(calls).toEqual([]);
                expect((await overview()).pending.changes).toMatchObject([{ name: 'new1', machine: 'desk4', actions: ['create'] }]);
                await apply();
                expect(calls.map((c) => [c.id, c.accounts])).toEqual([['4', ['new1:on']]]);
            });
        });
    });
});
