// The register of Linux accounts (compare only): numbers, hand-over, refusals, what each machine is asked, and that a
// recorded person cannot be renamed. Real SQL and the real routes with a made-up machine provider; run with
// scripts/isolated-db.sh, skips otherwise.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const path = require('path');
const os = require('os');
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
        for (const t of ['setup_linux_accounts', 'setup_linux_grants', 'setup_linux_signin', 'core_linux_windows_access', 'core_linux_windows_people', 'core_linux_machines', 'core_linux_settings', 'core_grant_changes']) {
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
        expect((await post('/linux/apply', { expect: '' })).statusCode).toBe(404);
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

        describe('a Windows computer', () => {
            // A stand-in for the machine module: a Windows computer keeps the whole list of campus logins (signIn, admin) and
            // can be "off" (it stores the list and says it is waiting); the app server (id 1) can also make the account and
            // windows_home of a person allowed on a computer.
            const offersFolder = new Set();     // protected accounts the made-up machine would still make the folder for
            let held, winCalls, mffCalls, windowsHomes, homeFails, companion, pcOff, ignoreAdmin, pcFails, noProof;
            const WIN = new Set(['5']);
            const withHome = (a) => a.windowsHome === true;
            const heldOf = (name, pc = '5') => held[pc].find((e) => e.name === name);
            const standIn = {
                ...changing,
                check: async (id) => (WIN.has(id)
                    ? { accounts: held[id].map((e) => ({ name: e.name, signIn: e.signIn, ...(ignoreAdmin ? {} : { admin: e.admin }),
                        ...(pcOff ? { onPc: 'waiting', reason: 'The computer is off.' } : noProof ? {} : { onPc: 'present', confirmedAt: '2026-12-16T12:00:00Z' }) })) }
                    : reports[id]),
                plan: async (id, wanted) => {
                    if (id === '1' && wanted.accounts.some(withHome)) {
                        companion = wanted;
                        return {
                            accounts: wanted.accounts.map((a) => {
                                const there = reports[id].accounts.find((x) => x.name === a.name);
                                if ((wanted.protected.includes(a.name) || there?.protected) && !offersFolder.has(a.name)) return { name: a.name, uid: a.uid, result: 'refused', reason: 'a protected account' };
                                const actions = [...(there ? [] : [{ do: 'create' }, { do: 'make-home' }]), ...(there && there.homeMissing ? [{ do: 'make-home' }] : []),
                                    ...(windowsHomes.has(a.name) ? [] : [{ do: 'make-windows-home' }])];
                                return actions.length ? { name: a.name, uid: a.uid, result: 'change', actions } : { name: a.name, uid: a.uid, result: 'ok' };
                            })
                        };
                    }
                    if (!WIN.has(id)) return changing.plan(id, wanted);
                    asked[id] = wanted;
                    return {
                        accounts: wanted.accounts.map((a) => {
                            const e = heldOf(a.campusLogin, id);
                            if (a.delete) return e ? { name: a.campusLogin, result: 'change', actions: [{ do: 'delete' }] } : { name: a.campusLogin, result: 'ok' };
                            const actions = [];
                            if (a.signIn !== !!(e && e.signIn)) actions.push({ do: a.signIn ? 'allow' : 'refuse' });
                            if (!ignoreAdmin && e && a.signIn && e.admin !== a.admin) actions.push({ do: a.admin ? 'set-admin' : 'remove-admin' });
                            return actions.length ? { name: a.campusLogin, result: 'change', actions } : { name: a.campusLogin, result: 'ok' };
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
                                const there = reports[id].accounts.find((x) => x.name === a.name);
                                if (there) delete there.homeMissing;
                                return { name: a.name, done: true, error: null, windowsHome: 'made' };
                            })
                        };
                    }
                    if (!WIN.has(id)) return changing.apply(id, wanted, more);
                    winCalls.push({ actor: more.actor, list: wanted.accounts.map((a) => `${a.campusLogin}:${a.signIn ? 'in' : 'out'}${a.admin ? ':admin' : ''}${a.delete ? ':delete' : ''}`) });
                    const answer = wanted.accounts.map((a) => {
                        if (pcFails.has(a.campusLogin)) return { name: a.campusLogin, done: false, error: 'directory down' };
                        return pcOff ? { name: a.campusLogin, done: false, onPc: 'waiting', reason: 'The computer is off.' }
                            : { name: a.campusLogin, done: true, ...(noProof ? {} : { onPc: 'present' }) };
                    });
                    held[id] = wanted.accounts.filter((a) => !pcFails.has(a.campusLogin) && !(a.delete && !pcOff))
                        .map((a) => ({ name: a.campusLogin, signIn: a.signIn, admin: !!a.admin }));
                    return { accounts: answer };
                }
            };
            const settings = async () => JSON.parse((await pool.query('SELECT value FROM core_linux_settings WHERE id = 1'))[0]?.value || '{}');
            const accountRows = () => pool.query('SELECT id, user_id, name, uid, gid, group_name, wanted, taken_over, approved, windows_only FROM setup_linux_accounts ORDER BY id');
            const others = () => calls.filter((c) => c.id !== '1');
            const person = (id) => ({ type: 'user', id });
            // "Save and apply" for the computer with the id 5
            const save = (admins, users, who = 'adm') => put('/linux/windows/5/access', { admins, users }, who);
            const del = (login, who = 'adm') => request(app).delete(`${API}/resources/linux/windows/5/people/${login}`).set(as(who));
            const computer = async () => (await overview()).windows.computers.find((c) => c.id === '5');
            const peopleOf = async () => Object.fromEntries((await computer()).people.map((p) => [p.login, p]));
            const formerOf = async () => Object.fromEntries((await computer()).former.map((p) => [p.login, p]));
            const list = () => held['5'].map((e) => `${e.name}:${e.signIn ? 'in' : 'out'}${e.admin ? ':admin' : ''}`).sort();
            // Linux machines that all allow changes, one Windows computer; the people already have an account on the app server
            const withPc = async (onServer = ['new1', 'split', 'old1']) => {
                await ready();
                linux.forgetWindowsFailures();
                linux.registerProvider('machines', standIn);
                WIN.delete('6');
                held = { 5: [] };
                winCalls = [];
                mffCalls = [];
                windowsHomes = new Set();
                offersFolder.clear();
                homeFails = new Set();
                pcFails = new Set();
                pcOff = false;
                noProof = false;
                ignoreAdmin = false;
                companion = null;
                machines[0].windowsHome = true;
                machines.push({ id: '5', name: 'pc1', role: 'workstation', os: 'windows', state: 'ready', applyEnabled: true });
                reports[1].accounts = onServer.map((n, i) => account(n, 41000 + i, { shell: '/bin/bash' }));
                await pool.query('DELETE FROM core_linux_windows_access');
                await pool.query('DELETE FROM core_linux_windows_people');
                await compare();
                calls = [];
            };

            it('starts empty: nobody has access, not even an MFF administrator or developer, and nothing is sent', async () => {
                await withPc();
                await settled();
                await settled();
                expect(await computer()).toMatchObject({ id: '5', name: 'pc1', boxes: { admins: [], users: [] }, people: [], former: [] });
                expect(asked['5']).toEqual({ version: 3, os: 'windows', fullList: true, accounts: [] });
                expect(winCalls).toEqual([]);
                expect(mffCalls).toEqual([]);
            });

            it('"Save and apply" is the decision: no second yes, the whole list with admin goes to the computer, and each person has a result', async () => {
                await withPc();
                const res = await save([person(ids.new1)], [person(ids.new1), person(ids.split)]);      // new1 is in both boxes
                expect(res.statusCode).toBe(200);
                expect(res.body.message).toBe('Saved and applied.');
                expect(res.body.results.map((r) => [r.name, r.state]).sort()).toEqual([['new1', 'done'], ['split', 'done']]);
                expect(winCalls).toHaveLength(1);
                expect(winCalls[0]).toEqual({ actor: 'adm', list: ['new1:in:admin', 'split:in'] });
                expect(asked['5'].accounts).toEqual([
                    { mffUserId: ids.new1, username: 'new1', campusLogin: 'new1', signIn: true, admin: true },
                    { mffUserId: ids.split, username: 'split', campusLogin: 'split', signIn: true, admin: false }
                ]);
                // the app server was asked only about the folder of people who already have an account there
                expect(mffCalls).toHaveLength(1);
                expect(companion.accounts).toMatchObject([{ name: 'new1', uid: 41000, shell: '/bin/bash', takeOver: false, makeHome: true, windowsHome: true },
                    { name: 'split', takeOver: false, makeHome: true, windowsHome: true }]);
                expect(await accountRows()).toEqual([]);
                const c = await computer();
                expect(c.boxes.admins.map((g) => g.label)).toEqual(['new1 Person (new1)']);
                expect(c.boxes.users.map((g) => g.label)).toEqual(['new1 Person (new1)', 'split Person (split)']);
                expect(c.people.map((p) => [p.login, p.level, p.state])).toEqual([['new1', 'admin', 'done'], ['split', 'user', 'done']]);
                // the audit record names the computer, the person and the change
                const audit = await pool.query("SELECT page_key, subject_type, subject_id, old_value, new_value, changed_by_username FROM core_grant_changes WHERE module_id = 'core:linux' AND page_key = 'windows:pc1' ORDER BY subject_id");
                expect(audit).toEqual([
                    { page_key: 'windows:pc1', subject_type: 'user', subject_id: ids.new1, old_value: null, new_value: 'admin', changed_by_username: 'adm' },
                    { page_key: 'windows:pc1', subject_type: 'user', subject_id: ids.split, old_value: null, new_value: 'user', changed_by_username: 'adm' }
                ].sort((a, b) => a.subject_id - b.subject_id));
            });

            it('only an MFF administrator can change the boxes, and a vanished group or a wrong entry is refused', async () => {
                await withPc();
                expect((await save([], [person(ids.new1)], 'mgr')).statusCode).toBe(403);
                expect((await save([], [{ type: 'group', id: 999999 }])).statusCode).toBe(409);
                expect((await save([], [{ type: 'thing', id: 1 }])).statusCode).toBe(400);
                expect((await del('new1', 'mgr')).statusCode).toBe(403);
                expect(winCalls).toEqual([]);
                expect(await computer()).toMatchObject({ boxes: { admins: [], users: [] } });
            });

            it('sends nothing to any other Linux machine through the whole path, and changes neither the test state nor a Linux account', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.split, kind: 'university', uid: 41001, takeOver: true });
                await put(`/linux/accounts/${(await recorded('split')).id}`, { wanted: false });
                await settled();
                calls = [];
                const rowsBefore = await accountRows();
                const settingsBefore = await settings();
                const serverBefore = JSON.stringify(reports[1].accounts);

                await save([], [person(ids.new1), person(ids.split)]);
                await settled();
                expect(list()).toEqual(['new1:in', 'split:in']);
                await save([], [person(ids.split)]);
                await settled();
                expect(list()).toEqual(['new1:out', 'split:in']);
                await save([], []);
                await settled();
                expect(list()).toEqual(['new1:out', 'split:out']);

                expect(calls).toEqual([]);                    // not one normal Linux change, on any machine
                expect(others()).toEqual([]);
                expect(mffCalls.length).toBe(1);              // the app server was asked once, for the folders only
                expect(JSON.stringify(reports[1].accounts)).toBe(serverBefore);
                expect(await accountRows()).toEqual(rowsBefore);
                expect(await settings()).toEqual(settingsBefore);
                expect(settingsBefore.testPassed).toBeFalsy();
                expect((await overview()).machines.filter((m) => m.os !== 'windows').map((m) => m.mode)).toEqual(['off', 'off', 'off']);
                expect(asked['2'].accounts.map((a) => a.name)).not.toContain('new1');
                expect(asked['3'].accounts.map((a) => a.name)).not.toContain('new1');
            });

            it('does the same when the Linux machines are already switched on', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.old1, kind: 'university', uid: 41002, takeOver: true });
                await testOn('3');
                await settled();
                await post('/linux/apply', { expect: (await overview()).pending.hash });
                await settled();
                await testOn('3', false);
                await settled();
                expect((await settings()).testPassed).toBe(true);
                calls = [];
                const rowsBefore = await accountRows();
                await save([], [person(ids.new1)]);
                await settled();
                await save([], []);
                await settled();
                expect(list()).toEqual(['new1:out']);
                expect(winCalls.length).toBe(2);
                expect(calls).toEqual([]);
                expect(await accountRows()).toEqual(rowsBefore);
                expect((await post('/linux/apply', { expect: '' })).statusCode).toBe(409);
            });

            it('lets somebody who joins a shared group in, and sends somebody who leaves it out, without another save', async () => {
                await withPc();
                await save([], [{ type: 'group', id: groupId }]);                 // Blue lab: old1 and new1
                expect(list()).toEqual(['new1:in', 'old1:in']);
                await linux.watchWindows();                                       // the baseline
                await pool.query('UPDATE setup_users SET group_id = ? WHERE id = ?', [groupId, ids.split]);
                await linux.watchWindows();                                       // somebody joined: seen without anyone clicking
                expect(list()).toEqual(['new1:in', 'old1:in', 'split:in']);
                expect(await linux.watchWindows()).toBeUndefined();
                await pool.query('UPDATE setup_users SET group_id = NULL WHERE id = ?', [ids.split]);
                await linux.watchWindows();
                expect(list()).toEqual(['new1:in', 'old1:in', 'split:out']);      // the account is kept, sign-in refused
                expect((await formerOf()).split).toMatchObject({ why: 'left', state: 'blocked', userId: ids.split, name: 'split Person' });
                expect((await formerOf()).split.since).toBeTruthy();
                expect(others()).toEqual([]);
            });

            it('finds a Windows computer by itself shortly after start-up, on a site with no Linux account and no machine known yet', async () => {
                await withPc();
                await pool.query('DELETE FROM setup_linux_accounts');
                await pool.query('DELETE FROM core_linux_machines');
                await pool.query('DELETE FROM core_linux_windows_access');
                await pool.query('DELETE FROM core_linux_windows_people');
                expect((await overview()).windows.computers).toEqual([]);
                const timer = linux.start(1000000, 1000000, 30);
                try {
                    for (let i = 0; i < 100 && !(await overview()).windows.computers.length; i += 1) await new Promise((r) => setTimeout(r, 50));
                    expect((await overview()).windows.computers.map((c) => c.name)).toEqual(['pc1']);
                    expect(winCalls).toEqual([]);                                        // finding it changes nothing on it
                } finally {
                    clearInterval(timer);
                }
            });

            it('sends nothing when the database cannot be read completely (the list goes with fullList only when it was read whole)', async () => {
                await withPc();
                await save([], [{ type: 'group', id: groupId }]);
                await linux.watchWindows();
                const before = winCalls.length;
                const sentBefore = JSON.stringify(held['5']);
                await pool.query('UPDATE setup_users SET group_id = ? WHERE id = ?', [groupId, ids.split]);       // would let split in
                await pool.query('RENAME TABLE core_linux_windows_access TO core_linux_windows_access_off');
                try {
                    await linux.watchWindows().catch(() => {});
                    await Promise.resolve(linux.sync()).catch(() => {});
                    await settled();
                    expect(winCalls.length).toBe(before);
                    expect(JSON.stringify(held['5'])).toBe(sentBefore);
                } finally {
                    await pool.query('RENAME TABLE core_linux_windows_access_off TO core_linux_windows_access');
                }
                await linux.sync();
                await settled();
                expect(list()).toContain('split:in');                               // read whole again: now it is sent
                await pool.query('UPDATE setup_users SET group_id = NULL WHERE id = ?', [ids.split]);
            });

            it('works the same for a shared role, and being in the group and a box is not lost by leaving the box', async () => {
                await withPc(['new1', 'split', 'old1', 'mgr']);
                await save([{ type: 'role', id: roles.facility_manager }], [person(ids.new1), { type: 'group', id: groupId }]);
                expect(list()).toEqual(['mgr:in:admin', 'new1:in', 'old1:in']);
                await save([{ type: 'role', id: roles.facility_manager }], [{ type: 'group', id: groupId }]);   // new1 stays: the group
                expect(list()).toEqual(['mgr:in:admin', 'new1:in', 'old1:in']);
                expect(await formerOf()).toEqual({});
                await pool.query('DELETE FROM setup_user_roles WHERE user_id = ? AND role_id = ?', [ids.mgr, roles.facility_manager]);
                await settled();
                expect(list()).toEqual(['mgr:out', 'new1:in', 'old1:in']);
                expect((await formerOf()).mgr).toMatchObject({ why: 'left', state: 'blocked' });
                await pool.query('INSERT INTO setup_user_roles (user_id, role_id) VALUES (?, ?)', [ids.mgr, roles.facility_manager]);
                await settled();
                expect(list()).toEqual(['mgr:in:admin', 'new1:in', 'old1:in']);       // back, as they were
                expect(await formerOf()).toEqual({});
            });

            it('answers no from that moment for a person taken out, one who left, one disabled and one deleted, and keeps the login and the date', async () => {
                await addUser('gone1', 'facility_user');
                await withPc(['new1', 'split', 'old1', 'Capital', 'gone1']);
                await save([], [person(ids.split), person(ids.Capital), person(ids.gone1), { type: 'group', id: groupId }]);
                expect(list()).toEqual(['Capital:in', 'gone1:in', 'new1:in', 'old1:in', 'split:in']);
                // taken out of a box
                await save([], [person(ids.Capital), person(ids.gone1), { type: 'group', id: groupId }]);
                expect(list()).toEqual(['Capital:in', 'gone1:in', 'new1:in', 'old1:in', 'split:out']);
                expect((await formerOf()).split).toMatchObject({ why: 'removed', state: 'blocked' });
                // left the group
                await pool.query('UPDATE setup_users SET group_id = NULL WHERE id = ?', [ids.old1]);
                await settled();
                expect((await formerOf()).old1).toMatchObject({ why: 'left', state: 'blocked' });
                // the MFF user disabled
                await pool.query("UPDATE setup_users SET status = 'inactive' WHERE id = ?", [ids.Capital]);
                await settled();
                expect((await formerOf()).Capital).toMatchObject({ why: 'disabled', state: 'blocked' });
                // the MFF user deleted: no dangling share, and nobody disappears silently
                await pool.query('DELETE FROM setup_user_roles WHERE user_id = ?', [ids.gone1]);
                await pool.query('DELETE FROM setup_users WHERE id = ?', [ids.gone1]);
                await settled();
                expect(list()).toEqual(['Capital:out', 'gone1:out', 'new1:in', 'old1:out', 'split:out']);
                const gone = (await formerOf()).gone1;
                expect(gone).toMatchObject({ login: 'gone1', name: 'gone1 Person', why: 'deleted', state: 'blocked', userId: ids.gone1 });
                expect(gone.since).toBeTruthy();
                expect((await computer()).boxes.users.map((g) => g.label)).not.toContain('gone1 Person (gone1)');
                expect((await pool.query("SELECT 1 FROM core_linux_windows_access WHERE subject_type = 'user' AND subject_id = ?", [ids.gone1])).length).toBe(0);
                expect(Object.keys(await peopleOf())).toEqual(['new1']);
                // nothing on any Linux machine changed
                expect(others()).toEqual([]);
                expect(reports[1].accounts.map((a) => a.name).sort()).toEqual(['Capital', 'gone1', 'new1', 'old1', 'split']);
                expect(await accountRows()).toEqual([]);
                // the disabled person comes back with the same entry
                await pool.query("UPDATE setup_users SET status = 'active' WHERE id = ?", [ids.Capital]);
                await settled();
                expect(heldOf('Capital')).toMatchObject({ signIn: true });
                expect((await formerOf()).Capital).toBeUndefined();
            });

            it('says "waiting" while the computer is off, and "done" once it has been brought into line', async () => {
                await withPc();
                pcOff = true;
                const res = await save([], [person(ids.new1)]);
                expect(res.body.results).toMatchObject([{ name: 'new1', state: 'waiting', reason: 'The computer is off.' }]);
                expect(res.body.failed).toEqual([]);
                expect((await peopleOf()).new1).toMatchObject({ state: 'waiting', reason: 'The computer is off.' });
                await save([], []);
                expect((await formerOf()).new1).toMatchObject({ state: 'waiting', reason: 'The computer is off.' });
                pcOff = false;
                await settled();
                expect((await formerOf()).new1).toMatchObject({ state: 'blocked' });
                await save([], [person(ids.new1)]);
                expect((await peopleOf()).new1).toMatchObject({ state: 'done', reason: null });
            });

            it('says why a computer that cannot be asked is waiting, and sends nothing to it', async () => {
                await withPc();
                machines.find((m) => m.id === '5').state = 'off';
                machines.find((m) => m.id === '5').reason = 'Switched off in Settings.';
                await compare();
                const res = await save([], [person(ids.new1)]);
                expect(res.statusCode).toBe(200);
                expect(winCalls).toEqual([]);
                expect((await peopleOf()).new1).toMatchObject({ state: 'waiting', reason: expect.stringMatching(/Switched off in Settings/) });
                machines.find((m) => m.id === '5').state = 'ready';
                await compare();
                await settled();
                expect(list()).toEqual(['new1:in']);
            });

            it('deletes a person from the computer on the button only, never an active person, and never anything on a Linux machine', async () => {
                await withPc();
                await save([], [person(ids.new1), person(ids.split)]);
                const serverBefore = JSON.stringify(reports[1].accounts);
                const homesBefore = [...windowsHomes];
                const asks = mffCalls.length;
                expect((await del('new1')).statusCode).toBe(409);                  // still has access
                await save([], [person(ids.new1)]);
                expect(list()).toEqual(['new1:in', 'split:out']);                  // kept, refused, until deleted
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in', 'split:out']);
                expect((await del('nobody')).statusCode).toBe(404);
                const res = await del('split');
                expect(res.statusCode).toBe(200);
                expect(winCalls[winCalls.length - 1].list).toEqual(['new1:in', 'split:out:delete']);
                expect(list()).toEqual(['new1:in']);
                expect(await formerOf()).toEqual({});
                expect(JSON.stringify(reports[1].accounts)).toBe(serverBefore);    // the Linux account is still there
                expect([...windowsHomes]).toEqual(homesBefore);
                expect(mffCalls.length).toBe(asks);                                // the app server was not asked
                expect(others()).toEqual([]);
                expect(await accountRows()).toEqual([]);
                const audit = await pool.query("SELECT old_value, new_value FROM core_grant_changes WHERE page_key = 'windows:pc1' AND new_value = 'deleted'");
                expect(audit).toEqual([{ old_value: 'removed', new_value: 'deleted' }]);
                // the delete is not sent again
                const sent = winCalls.length;
                await settled();
                expect(winCalls.length).toBe(sent);
            });

            it('keeps a delete waiting while the computer is off and finishes it when it is on', async () => {
                await withPc();
                await save([], [person(ids.split)]);
                await save([], []);
                pcOff = true;
                const res = await del('split');
                expect(res.body.results).toMatchObject([{ name: 'split', state: 'waiting' }]);
                expect(res.body.message).toBe('Saved, but not everyone is done. Waiting: split (The computer is off).');
                expect((await formerOf()).split).toMatchObject({ deleting: true, state: 'waiting', reason: 'The computer is off.' });
                pcOff = false;
                await settled();
                await settled();
                expect(list()).toEqual([]);
                expect(await formerOf()).toEqual({});
            });

            it('brings a person back as they were when they are added again, before or after being deleted', async () => {
                await withPc();
                await save([], [person(ids.new1), person(ids.split)]);
                await save([], [person(ids.new1)]);
                expect((await formerOf()).split).toMatchObject({ why: 'removed' });
                await save([], [person(ids.new1), person(ids.split)]);               // again, before any delete
                expect(list()).toEqual(['new1:in', 'split:in']);
                expect(await formerOf()).toEqual({});
                expect(winCalls.some((c) => c.list.some((x) => x.endsWith(':delete')))).toBe(false);
                await save([], [person(ids.new1)]);
                await del('split');
                expect(list()).toEqual(['new1:in']);
                await save([], [person(ids.new1), person(ids.split)]);               // again, after the delete
                expect(list()).toEqual(['new1:in', 'split:in']);
                expect((await peopleOf()).split).toMatchObject({ state: 'done' });
            });

            it('sends the administrator flag, an administrator change by itself, and keeps working with a computer that does not know it', async () => {
                await withPc();
                await save([], [person(ids.new1)]);
                const calls0 = winCalls.length;
                await save([person(ids.new1)], [person(ids.new1)]);                  // only the flag changes
                expect(winCalls.length).toBe(calls0 + 1);
                expect(winCalls[winCalls.length - 1].list).toEqual(['new1:in:admin']);
                expect(list()).toEqual(['new1:in:admin']);
                await save([], [person(ids.new1)]);
                expect(list()).toEqual(['new1:in']);
                const audit = await pool.query("SELECT old_value, new_value FROM core_grant_changes WHERE page_key = 'windows:pc1' ORDER BY id");
                expect(audit.map((a) => [a.old_value, a.new_value])).toEqual([[null, 'user'], ['user', 'admin'], ['admin', 'user']]);
                // a computer that ignores admin: nothing is pushed for the flag alone, and the flag rides along with other changes
                ignoreAdmin = true;
                const before = winCalls.length;
                const res = await save([person(ids.new1)], [person(ids.new1)]);
                expect(res.statusCode).toBe(200);
                expect(winCalls.length).toBe(before);
                const more = await save([person(ids.new1)], [person(ids.new1), person(ids.split)]);
                expect(more.statusCode).toBe(200);
                expect(winCalls[winCalls.length - 1].list).toEqual(['new1:in:admin', 'split:in']);
            });

            it('says who cannot sign in and why: an outside person has no campus login', async () => {
                await withPc();
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                const res = await save([], [person(ids.out1), person(ids.new1)]);
                expect(res.statusCode).toBe(200);
                expect(list()).toEqual(['new1:in']);
                expect((await computer()).notAllowed).toMatchObject([{ name: 'out1', reason: expect.stringMatching(/no campus login/) }]);
            });

            it('lets a protected account that is already there onto a computer, as administrator too, and asks the app server nothing for it', async () => {
                // marked by the machine, and named in core's own list (which the machine does not mark)
                await withPc(['new1', 'split', 'old1']);
                reports[1].accounts[0].protected = 'a protected account';
                await put('/linux/settings', { homeBase: '/home', orgGroup: { name: 'staff', gid: 5000 }, protected: ['split'] });
                await compare();
                const server = JSON.stringify(reports[1].accounts);
                const res = await save([person(ids.new1)], [person(ids.split), person(ids.old1)]);
                expect(res.body.message).toBe('Saved and applied.');
                expect(list()).toEqual(['new1:in:admin', 'old1:in', 'split:in']);
                expect(mffCalls.flatMap((c) => c.accounts.map((a) => a.name))).toEqual(['old1']);
                expect([...windowsHomes]).toEqual(['old1']);
                expect(JSON.stringify(reports[1].accounts)).toBe(server);
                expect((await peopleOf()).new1).toMatchObject({ state: 'done', reason: null, level: 'admin' });
            });

            it('makes the windows_home folder of the account MFF runs as itself, only the folder, also when they were let in before', async () => {
                const me = os.userInfo().username;
                const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-own-home-'));
                const folder = path.join(home, 'windows_home');
                try {
                    await addUser(me, 'facility_user');
                    await withPc(['split', me]);
                    reports[1].accounts[1] = { ...reports[1].accounts[1], home, protected: 'a protected account' };
                    await compare();
                    const server = JSON.stringify(reports[1].accounts);
                    const res = await save([person(ids[me])], []);
                    expect(res.body.message).toBe('Saved and applied.');
                    expect(list()).toEqual([`${me}:in:admin`]);
                    expect(fs.statSync(folder).isDirectory()).toBe(true);
                    expect(fs.statSync(folder).mode & 0o077).toBe(0);
                    expect(mffCalls).toEqual([]);                  // the machine module is not asked to touch the account
                    expect(JSON.stringify(reports[1].accounts)).toBe(server);
                    // already on the computer and the folder is missing: made by the next round, without another save
                    fs.rmdirSync(folder);
                    await settled();
                    await linux.sync();
                    expect(fs.statSync(folder).isDirectory()).toBe(true);
                    const log = await pool.query("SELECT account, actions, ok FROM core_linux_log WHERE account = ? AND actions = 'make-windows-home'", [me]);
                    expect(log.map((l) => Number(l.ok))).toEqual([1, 1]);
                    // something else in its place is left alone, and the answer says so
                    fs.rmdirSync(folder);
                    fs.symlinkSync(os.tmpdir(), folder);
                    const again = await save([], [person(ids[me])]);
                    expect(again.body.message).toMatch(/Failed: .*could not be made: .*is not a folder/);
                    expect(fs.lstatSync(folder).isSymbolicLink()).toBe(true);
                } finally {
                    fs.rmSync(home, { recursive: true, force: true });
                    await pool.query('DELETE FROM setup_user_roles WHERE user_id = ?', [ids[me]]);
                    await pool.query('DELETE FROM setup_users WHERE id = ?', [ids[me]]);
                    await pool.query('DELETE FROM core_linux_log');
                }
            });

            it('asks for the windows_home folder of another protected account only where the machine offers just that', async () => {
                await withPc(['new1', 'split']);
                reports[1].accounts[0].protected = 'in the group sudo';
                offersFolder.add('new1');
                await compare();
                const res = await save([], [person(ids.new1)]);
                expect(res.body.message).toBe('Saved and applied.');
                expect(mffCalls.flatMap((c) => c.accounts.map((a) => a.name))).toEqual(['new1']);
                expect([...windowsHomes]).toEqual(['new1']);
                expect(list()).toEqual(['new1:in']);
            });

            it('still holds back a protected name that has no account on the app server: none is made', async () => {
                await withPc(['split']);
                await put('/linux/settings', { homeBase: '/home', orgGroup: { name: 'staff', gid: 5000 }, protected: ['new1'] });
                const res = await save([], [person(ids.new1)]);
                expect(res.body.message).toMatch(/^Saved, but not everyone is done\. Blocked: new1 \(/);
                expect(await accountRows()).toEqual([]);
                expect(mffCalls).toEqual([]);
                expect(winCalls).toEqual([]);
            });

            it('never says "applied" when somebody is blocked, waiting or cannot sign in: each is named with the reason', async () => {
                await withPc(['split', 'old1']);
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                reports[1].accounts[1].shell = '/bin/bash';
                const res = await save([], [person(ids.Capital), person(ids.out1), person(ids.split)]);
                expect(res.statusCode).toBe(200);
                expect(res.body.results.map((r) => r.name)).toEqual(['split']);
                expect(res.body.message).toMatch(/^Saved, but not everyone is done\. Blocked: Capital \(Account not yet made: This user name cannot be a Linux name.*out1 \(Has no campus login/);
                expect(res.body.message).not.toMatch(/applied|split/);
                expect(res.body.notDone.map((p) => [p.name, p.state])).toEqual([['Capital', 'blocked'], ['out1', 'blocked']]);
                // a computer that is off: nobody is done
                pcOff = true;
                const off = await save([], [person(ids.split), person(ids.old1)]);
                expect(off.body.message).toBe('Saved, but not everyone is done. Waiting: old1 (The computer is off); split (The computer is off).');
                pcOff = false;
                // a computer that only allows comparing
                machines.find((m) => m.id === '5').applyEnabled = false;
                await compare();
                const only = await save([], [person(ids.split)]);
                expect(only.body.message).toMatch(/Waiting: .*old1/);
                expect(only.body.message).not.toMatch(/Saved and applied/);
            });

            // the app server with people's homes in a folder of its own, and nothing set in the Linux settings
            const asFound = async (homes = '/srv/people') => {
                await withPc([]);
                await pool.query('DELETE FROM core_linux_settings');
                reports[1].accounts = [account('split', 41000, { home: `${homes}/split`, shell: '/bin/bash' })];
                await compare();
            };

            it('makes a person with no account a no-login one by itself, in MFF\'s own range, with the server\'s usual home folder and main group', async () => {
                await asFound();
                const res = await save([], [person(ids.new1)]);
                expect(res.body.message).toBe('Saved and applied.');
                expect(await accountRows()).toMatchObject([{ name: 'new1', uid: 1100000, gid: 5000, group_name: 'staff', wanted: 0, windows_only: 1 }]);
                expect(mffCalls[0].accounts).toMatchObject([{ name: 'new1', kind: 'university', uid: 1100000, group: { name: 'staff', gid: 5000 }, groups: [],
                    shell: '/usr/sbin/nologin', home: '/srv/people/new1', fullName: 'new1 Person', makeHome: true, windowsHome: true, enabled: true, takeOver: false }]);
                expect(list()).toEqual(['new1:in']);
                expect((await overview()).settings).toMatchObject({ homeBase: '/srv/people', orgGroup: { name: 'staff', gid: 5000 } });
                expect(others()).toEqual([]);
                expect((await settings()).testPassed).toBeFalsy();
                // losing access leaves the account, its home and windows_home where they are
                const server = JSON.stringify(reports[1].accounts);
                await save([], []);
                await del('new1');
                expect(JSON.stringify(reports[1].accounts)).toBe(server);
                expect(await accountRows()).toMatchObject([{ name: 'new1', windows_only: 1 }]);
                expect(windowsHomes.has('new1')).toBe(true);
            });

            it('takes the number a person already has on another machine', async () => {
                await asFound();
                reports[2].accounts = [account('new1', 41777)];
                await compare();
                await save([], [person(ids.new1)]);
                expect(await accountRows()).toMatchObject([{ name: 'new1', uid: 41777, windows_only: 1 }]);
                expect(list()).toEqual(['new1:in']);
            });

            it('takes the number of a home folder that is already there, and leaves one that belongs to another number alone', async () => {
                const homes = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-homes-'));
                try {
                    fs.mkdirSync(path.join(homes, 'new1'));
                    fs.mkdirSync(path.join(homes, 'mgr'));
                    await asFound(homes);
                    await save([], [person(ids.new1)]);
                    expect(await accountRows()).toMatchObject([{ name: 'new1', uid: process.getuid() }]);
                    const res = await save([], [person(ids.new1), person(ids.mgr)]);
                    expect(res.body.message).toMatch(/Blocked: mgr \(Account not yet made: .*mgr is there already and belongs to new1 \(recorded\): nothing was changed/);
                    expect(await accountRows()).toHaveLength(1);
                } finally {
                    fs.rmSync(homes, { recursive: true, force: true });
                }
            });

            it('takes an equipment group in a box: members follow, get a no-login account by themselves, and lose access when they leave', async () => {
                await asFound();
                await pool.query('DELETE FROM setup_equipment_group_members');
                await pool.query('DELETE FROM setup_equipment_groups');
                const robot = (await pool.query("INSERT INTO setup_equipment_groups (name) VALUES ('Robot users')")).insertId;
                const join = (user) => pool.query('INSERT INTO setup_equipment_group_members (group_id, user_id) VALUES (?, ?)', [robot, user]);
                await join(ids.new1);
                await join(ids.out1);
                await post('/linux/accounts', { userId: ids.out1, kind: 'outside' });
                const res = await save([], [{ type: 'equipment', id: robot }]);
                expect(res.statusCode).toBe(200);
                expect(list()).toEqual(['new1:in']);
                expect(await accountRows()).toContainEqual(expect.objectContaining({ name: 'new1', windows_only: 1 }));
                expect((await computer()).boxes.users).toEqual([{ type: 'equipment', id: robot, label: 'Robot users' }]);
                expect((await peopleOf()).new1).toMatchObject({ via: 'equipment', level: 'user', state: 'done' });
                // what the group's own page is told, with the reason where somebody cannot sign in
                expect(await linux.equipmentComputers(robot)).toEqual([{ id: '5', name: 'pc1', level: 'user', people: [
                    { login: 'new1', name: 'new1 Person', state: 'done', reason: null },
                    { login: 'out1', name: 'out1 Person', state: 'blocked', reason: expect.stringMatching(/no campus login/) }] }]);
                expect(await linux.equipmentComputers(robot + 1)).toEqual([]);

                // somebody joins: followed without another save
                await join(ids.split);
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in', 'split:in']);
                // and leaves: access ends, nothing of theirs on the server goes
                const server = JSON.stringify(reports[1].accounts);
                await pool.query('DELETE FROM setup_equipment_group_members WHERE user_id = ?', [ids.new1]);
                await settled();
                await settled();
                expect(list()).toEqual(['new1:out', 'split:in']);
                expect((await formerOf()).new1).toMatchObject({ why: 'left' });
                expect(JSON.stringify(reports[1].accounts)).toBe(server);
                // their own name in a box keeps them on
                await save([person(ids.new1)], [{ type: 'equipment', id: robot }]);
                expect(list()).toEqual(['new1:in:admin', 'split:in']);
                // an archived group gives nothing, and is shown as archived in its box
                await pool.query('UPDATE setup_equipment_groups SET archived_at = NOW() WHERE id = ?', [robot]);
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in:admin', 'split:out']);
                expect((await computer()).boxes.users.map((g) => g.label)).toEqual(['Robot users (archived)']);
                expect((await save([], [{ type: 'equipment', id: 999999 }])).body.message).toBe('The equipment group you chose no longer exists. Look at the boxes again.');
            });

            it('a computer attached to a Lab item: its users are the members of that item\'s groups, joined with the Administrators box', async () => {
                await asFound();
                await pool.query('DELETE FROM setup_equipment_group_members');
                await pool.query('DELETE FROM setup_equipment_groups');
                const group = async (name, item) => (await pool.query('INSERT INTO setup_equipment_groups (name, equipment_id) VALUES (?, ?)', [name, item])).insertId;
                const g1 = await group('Robot A', 77);
                const g2 = await group('Robot B', 77);
                const other = await group('Other item', 78);
                const join = (g, user) => pool.query('INSERT INTO setup_equipment_group_members (group_id, user_id) VALUES (?, ?)', [g, user]);
                await join(g1, ids.new1);
                await join(g2, ids.split);
                await join(other, ids.old1);
                // the Users box is kept, but not used while the computer is attached
                await save([], [person(ids.old1)]);
                expect(list()).toEqual(['old1:in']);
                const pc = machines.find((m) => m.id === '5');
                pc.equipmentId = 77;
                pc.equipmentName = 'Robot';
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in', 'old1:out', 'split:in']);
                const now = await computer();
                expect(now.equipment).toEqual({ id: 77, name: 'Robot', groups: ['Robot A', 'Robot B'], users: ['new1 Person', 'split Person'] });
                expect(now.boxes.users).toEqual([{ type: 'user', id: ids.old1, label: expect.any(String) }]);
                expect((await peopleOf()).new1).toMatchObject({ via: 'equipment', level: 'user' });
                // somebody in both is an administrator; an MFF administrator or developer gets nothing by being one
                await save([person(ids.new1)], []);
                expect(list()).toEqual(['new1:in:admin', 'old1:out', 'split:in']);
                expect(await linux.equipmentComputers(g1)).toMatchObject([{ id: '5', level: 'user', people: [{ login: 'new1' }] }]);
                // an archived group, and a member who leaves, are followed without another save
                await pool.query('UPDATE setup_equipment_groups SET archived_at = NOW() WHERE id = ?', [g2]);
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in:admin', 'old1:out', 'split:out']);
                expect((await computer()).equipment.groups).toEqual(['Robot A']);
                // detached: the Users box applies again
                pc.equipmentId = null;
                await settled();
                await settled();
                expect(list()).toEqual(['new1:in:admin', 'old1:in', 'split:out']);
                expect((await computer()).equipment).toBeNull();
                delete pc.equipmentId;
                delete pc.equipmentName;
            });

            it('needs no yes for somebody put into an equipment group: nobody presses anything, also as administrator', async () => {
                await asFound();
                await pool.query('DELETE FROM setup_equipment_group_members');
                await pool.query('DELETE FROM setup_equipment_groups');
                const robot = (await pool.query("INSERT INTO setup_equipment_groups (name) VALUES ('Robot users')")).insertId;
                await save([{ type: 'equipment', id: robot }], []);
                expect(list()).toEqual([]);
                await linux.watchWindows();                                       // the baseline
                await pool.query('INSERT INTO setup_equipment_group_members (group_id, user_id) VALUES (?, ?)', [robot, ids.new1]);
                await linux.watchWindows();                                       // no save, no apply
                expect(await accountRows()).toMatchObject([{ name: 'new1', windows_only: 1, wanted: 0 }]);
                expect(mffCalls[mffCalls.length - 1].accounts).toMatchObject([{ name: 'new1', shell: '/usr/sbin/nologin' }]);
                expect(list()).toEqual(['new1:in:admin']);
                expect((await overview()).pending).toMatchObject({ changes: [], hash: '' });
            });

            it('makes the missing home folder of an account that is there, also for somebody already on the computer', async () => {
                await withPc(['new1']);
                reports[1].accounts[0].homeMissing = true;
                await compare();
                const res = await save([], [person(ids.new1)]);
                expect(res.body.message).toBe('Saved and applied.');
                expect(mffCalls[0].accounts).toMatchObject([{ name: 'new1', makeHome: true, shell: '/bin/bash' }]);
                reports[1].accounts[0].homeMissing = true;
                await linux.sync();
                expect(mffCalls).toHaveLength(2);
                expect(reports[1].accounts[0].homeMissing).toBeUndefined();
            });

            it('says "done" only when the computer has read the account there, and keeps asking until it has', async () => {
                await withPc();
                noProof = true;
                const lines = async () => Number((await pool.query("SELECT COUNT(*) AS n FROM core_linux_log WHERE account = 'new1' AND machine = 'pc1'"))[0].n);
                const before = await lines();
                const res = await save([], [person(ids.new1)]);
                const waiting = 'Recorded, waiting for the PC: it has not confirmed that the account is there.';
                expect(res.body.message).toBe(`Saved, but not everyone is done. Waiting: new1 (${waiting.slice(0, -1)}).`);
                expect(res.body.results).toMatchObject([{ name: 'new1', state: 'waiting' }]);
                expect((await peopleOf()).new1).toMatchObject({ state: 'waiting', reason: waiting });
                const asked1 = winCalls.length;
                await linux.sync();
                await linux.sync();
                expect(winCalls.length).toBe(asked1 + 2);          // asked again although nothing differs on paper
                expect(await lines() - before).toBe(1);                     // asking again with the same answer is not recorded again
                noProof = false;
                await linux.sync();
                expect((await peopleOf()).new1).toMatchObject({ state: 'done', reason: null });
                const after = winCalls.length;
                await linux.sync();
                expect(winCalls.length).toBe(after);
                // taken out: not said to be shut out until the computer has confirmed that too
                noProof = true;
                await save([], []);
                expect((await formerOf()).new1).toMatchObject({ state: 'waiting', reason: 'Recorded, waiting for the PC: it has not confirmed that they cannot sign in.' });
                noProof = false;
                await linux.sync();
                expect((await formerOf()).new1).toMatchObject({ state: 'blocked', reason: null });
            });

            it('does not let a person in when their account or folder on the app server fails, says why, and tries again only on the next save', async () => {
                await asFound();
                homeFails.add('new1');
                const result = await save([], [person(ids.new1)]);
                expect(result.body.message).toMatch(/home folder is not yours/);
                expect(result.body.results).toMatchObject([{ name: 'new1', state: 'failed' }]);
                expect(winCalls).toEqual([]);                  // the computer was never asked
                expect((await peopleOf()).new1).toMatchObject({ state: 'failed', reason: expect.stringMatching(/not yours/) });
                const asks = mffCalls.length;
                await settled();
                await settled();
                expect(mffCalls.length).toBe(asks);            // not tried again by itself
                homeFails.clear();
                expect((await save([], [person(ids.new1)])).body.message).toBe('Saved and applied.');
                expect(list()).toEqual(['new1:in']);
                expect(others()).toEqual([]);
            });

            it('says when the computer refuses somebody, and does not repeat it by itself', async () => {
                await withPc();
                pcFails.add('new1');
                const res = await save([], [person(ids.new1), person(ids.split)]);
                expect(res.body.message).toMatch(/new1 \(pc1: directory down\)/);
                expect(res.body.results.map((r) => [r.name, r.state]).sort()).toEqual([['new1', 'failed'], ['split', 'done']]);
                expect((await peopleOf()).new1).toMatchObject({ state: 'failed', reason: expect.stringMatching(/directory down/) });
                const sent = winCalls.length;
                await settled();
                expect(winCalls.length).toBe(sent);
                pcFails.clear();
                await save([], [person(ids.new1), person(ids.split)]);
                expect(list()).toEqual(['new1:in', 'split:in']);
            });

            // a second Windows computer, and a gate that keeps one call about it waiting until it is opened
            const withSecondPc = async (call) => {
                await withPc();
                WIN.add('6');
                held['6'] = [];
                machines.push({ id: '6', name: 'pc2', role: 'workstation', os: 'windows', state: 'ready', applyEnabled: true });
                await compare();
                let open, entered;
                const gate = new Promise((done) => { open = done; });
                const reached = new Promise((done) => { entered = done; });
                const seen = [];
                linux.registerProvider('machines', {
                    ...standIn,
                    check: async (id) => {
                        seen.push(id);
                        if (call === 'check' && id === '6') { entered(); await gate; }
                        return standIn.check(id);
                    },
                    apply: async (id, wanted, more) => {
                        if (call === 'apply' && id === '6') { entered(); await gate; }
                        return standIn.apply(id, wanted, more);
                    }
                });
                return { open, reached, seen };
            };

            it('saves one computer without waiting for another that does not answer, reading only itself and the app server', async () => {
                const { open, reached, seen } = await withSecondPc('check');
                const everything = linux.check();      // the regular read of all machines, stuck on pc2
                await reached;
                seen.length = 0;
                const res = await save([], [person(ids.new1)]);
                expect(res.body.message).toBe('Saved and applied.');
                expect(list()).toEqual(['new1:in']);
                expect([...new Set(seen)].sort()).toEqual(['1', '5']);
                open();
                await everything;
            });

            it('saves two computers side by side, and says which one is still being saved', async () => {
                const { open, reached } = await withSecondPc('apply');
                const slow = linux.saveWindowsAccess('6', { admins: [], users: [person(ids.split)] }, { id: ids.adm, username: 'adm' });
                await reached;
                const savingNow = async () => Object.fromEntries((await overview()).windows.computers.map((c) => [c.name, c.saving]));
                expect((await save([], [person(ids.new1)])).body.message).toBe('Saved and applied.');
                expect(await savingNow()).toEqual({ pc1: false, pc2: true });
                open();
                expect(await slow).toMatchObject({ done: 1, failed: [] });
                expect(await savingNow()).toEqual({ pc1: false, pc2: false });
            });

            it('does not call it a failure when the machine module has not finished in time: the result is not known', async () => {
                await withPc();
                // the same register with a very short limit, and a computer that never finishes the change
                let hang = true;
                const slow = linux.createLinuxRegister({ pool, getModules: () => registry.getModules(), timeoutMs: 200 });
                slow.registerProvider('machines', { ...standIn, apply: (id, wanted, more) => (hang && WIN.has(id) ? new Promise(() => {}) : standIn.apply(id, wanted, more)) });
                const res = await slow.saveWindowsAccess('5', { admins: [], users: [person(ids.new1)] }, { id: ids.adm, username: 'adm' });
                const said = /pc1 \(change\): MFF stopped waiting after 0 s, before it had finished, so the result is not known/;
                expect(res.failed).toEqual([]);
                expect(res.results).toMatchObject([{ name: 'new1', state: 'waiting', reason: expect.stringMatching(said) }]);
                expect(res.notDone).toMatchObject([{ name: 'new1', state: 'waiting', reason: expect.stringMatching(said) }]);
                const [line] = await pool.query("SELECT ok, error FROM core_linux_log WHERE account = 'new1' ORDER BY id DESC LIMIT 1");
                expect([Number(line.ok), line.error]).toEqual([0, expect.stringMatching(said)]);
                expect(line.error).not.toMatch(/did not answer/);
                // asked again at the next round, without another save
                hang = false;
                await slow.sync();
                expect(list()).toEqual(['new1:in']);
            });

            it('holds a person back, with the reason, until the app server can make the windows_home folder', async () => {
                await withPc();
                machines[0].windowsHome = false;
                await compare();
                const res = await save([], [person(ids.new1)]);
                expect(res.statusCode).toBe(200);
                expect((await peopleOf()).new1).toMatchObject({ state: 'blocked', reason: expect.stringMatching(/cannot make the windows_home folder yet/) });
                expect(winCalls).toEqual([]);
                expect(mffCalls).toEqual([]);
            });

            it('is never the test machine, has no sign-in rule, no old tick, and a failed apply sets nothing', async () => {
                await withPc();
                const test = await testOn('5');
                expect([test.statusCode, /never the test machine/.test(test.body.message)]).toEqual([409, true]);
                expect((await put('/linux/machines/5', { signIn: 'enforce' })).statusCode).toBe(409);
                const tick = await put('/linux/signin', { kind: 'user', id: ids.new1, machineId: '5', enabled: true });
                expect([tick.statusCode, /Windows computers/.test(tick.body.message)]).toEqual([409, true]);
                expect((await overview()).machines.find((m) => m.id === '5')).toMatchObject({ role: 'workstation', os: 'windows', mode: 'off', testMachine: false });
                pcFails.add('new1');
                await save([], [person(ids.new1)]);
                expect((await settings()).testPassed).toBeFalsy();
                expect(calls).toEqual([]);
            });

            it('carries an old sign-in tick for a Windows computer over as "Users", and the Linux workstation ticks stay where they are', async () => {
                await withPc();
                await pool.query("INSERT INTO setup_linux_signin (subject_type, subject_id, machine_id) VALUES ('user', ?, '5'), ('user', ?, '3')", [ids.new1, ids.split]);
                await compare();
                expect((await pool.query("SELECT subject_id, level FROM core_linux_windows_access WHERE machine_id = '5'"))).toEqual([{ subject_id: ids.new1, level: 'user' }]);
                expect((await pool.query("SELECT machine_id FROM setup_linux_signin")).map((r) => r.machine_id)).toEqual(['3']);
                await settled();
                expect(list()).toEqual(['new1:in']);
                expect((await computer()).boxes.users.map((g) => g.label)).toEqual(['new1 Person (new1)']);
                expect((await overview()).signInTicks.map((t) => t.machineId)).toEqual(['3']);
            });

            it('keeps the campus login when the person is renamed: not while they have access, or are kept on the computer', async () => {
                await withPc();
                await save([], [person(ids.new1)]);
                const problem = await changes.problem(pool, { userId: ids.new1, from: 'new1', to: 'new9' });
                expect([problem.status, /campus login on pc1/.test(problem.message)]).toEqual([409, true]);
                await save([], []);
                expect(await changes.problem(pool, { userId: ids.new1, from: 'new1', to: 'new9' })).toMatchObject({ message: expect.stringMatching(/campus login on pc1/) });
                await del('new1');
                const after = await changes.problem(pool, { userId: ids.new1, from: 'new1', to: 'new9' });
                expect(!after || !/campus login/.test(after.message)).toBe(true);
            });

            it('hands back as refused whoever the computer holds that MFF does not know, so they can be seen and deleted', async () => {
                await withPc();
                held['5'] = [{ name: 'stranger', signIn: true, admin: false }];
                await compare();
                expect((await formerOf()).stranger).toMatchObject({ why: 'deleted', state: 'waiting' });
                await save([], [person(ids.new1)]);
                expect(list()).toEqual(['new1:in', 'stranger:out']);
                expect((await formerOf()).stranger).toMatchObject({ state: 'blocked' });
                expect((await del('stranger')).statusCode).toBe(200);
                expect(list()).toEqual(['new1:in']);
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
