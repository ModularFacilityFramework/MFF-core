// The module-database provisioner must repair itself from inside the app (no `node setup-provisioner.js` on the
// server). A small in-memory stand-in for the MariaDB server (accounts, grants, databases, the grant procedure)
// answers the exact statements provisionerService.js and moduleDatabaseProvisioner.js issue, including MariaDB's
// refusals (a GRANT needs the grant option, CALL needs EXECUTE), so each deployment state is tested for real.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const { createProvisionerService, describeGrants } = require('../src/core/services/provisionerService');

const HOSTS = ['127.0.0.1', 'localhost'];

function accessDenied(msg = 'Access denied') { const e = new Error(msg); e.errno = 1045; e.code = 'ER_ACCESS_DENIED_ERROR'; return e; }
function procDenied() { const e = new Error('execute command denied to user for routine mff_provisioning.grant_module_db'); e.errno = 1370; return e; }

// ---- fake server -----------------------------------------------------------------------------------------------
function makeServer({ procedure = true, provisioner = 'prod', appGrantOption = true, extraAccounts = {} } = {}) {
    const srv = { accounts: new Map(), databases: new Set(), procedure: procedure ? { definer: 'root@localhost' } : null, log: [], grantCalls: [] };
    const key = (u, h) => `${u}@${h}`;
    const addAccount = (u, h, password, grants) => srv.accounts.set(key(u, h), { user: u, host: h, password, grants: [...grants] });

    addAccount('beet', 'localhost', 'apppw', [`GRANT ALL PRIVILEGES ON *.* TO \`beet\`@\`localhost\`${appGrantOption ? ' WITH GRANT OPTION' : ''}`]);
    addAccount('beet', '127.0.0.1', 'apppw', [`GRANT ALL PRIVILEGES ON *.* TO \`beet\`@\`127.0.0.1\`${appGrantOption ? ' WITH GRANT OPTION' : ''}`]);
    // the exact production state: CREATE USER + ALL on mff_module_% with grant option, but NO EXECUTE on the procedure
    if (provisioner === 'prod') {
        for (const h of HOSTS) {
            addAccount('mff_provisioner', h, 'provpw', [
                `GRANT CREATE USER ON *.* TO \`mff_provisioner\`@\`${h}\``,
                `GRANT ALL PRIVILEGES ON \`mff\\_module\\_%\`.* TO \`mff_provisioner\`@\`${h}\` WITH GRANT OPTION`
            ]);
        }
    }
    if (provisioner === 'complete') {
        for (const h of HOSTS) {
            addAccount('mff_provisioner', h, 'provpw', [
                `GRANT CREATE USER ON *.* TO \`mff_provisioner\`@\`${h}\``,
                `GRANT ALL PRIVILEGES ON \`mff\\_module\\_%\`.* TO \`mff_provisioner\`@\`${h}\``,
                `GRANT EXECUTE ON PROCEDURE \`mff_provisioning\`.\`grant_module_db\` TO \`mff_provisioner\`@\`${h}\``
            ]);
        }
    }
    // another MFF-core deployment's account on the same server - must never be touched
    for (const [name, pw] of Object.entries(extraAccounts)) {
        for (const h of HOSTS) addAccount(name, h, pw, [`GRANT CREATE USER ON *.* TO \`${name}\`@\`${h}\``]);
    }

    const conn = (acct) => {
        const g = () => describeGrants(acct.grants.map((l) => ({ g: l })));
        const needGrantOption = () => { if (!acct.grants.some((l) => /WITH GRANT OPTION/.test(l))) throw accessDenied(`Access denied for user '${acct.user}' (needs GRANT OPTION)`); };
        return {
            async query(sql, params = []) {
                const q = sql.replace(/\s+/g, ' ').trim();
                srv.log.push({ as: acct.user, sql: q });
                let m;
                if (/^SHOW GRANTS FOR CURRENT_USER/.test(q)) return acct.grants.map((l) => ({ 'Grants': l }));
                if (/FROM information_schema\.ROUTINES/.test(q)) {
                    const sees = g().globalAll || g().canExecute;
                    return srv.procedure && sees ? [{ 1: 1 }] : [];
                }
                if (/^CREATE DATABASE IF NOT EXISTS `mff_provisioning`/.test(q)) return {};
                if (/^CREATE PROCEDURE/.test(q)) { needGrantOption(); srv.procedure = { definer: `${acct.user}@${acct.host}` }; return {}; }
                if ((m = /^CREATE USER IF NOT EXISTS '(.+)'@'(.+)' IDENTIFIED BY '(.+)'$/.exec(q))) {
                    if (!g().globalAll && !g().canCreateUser) throw accessDenied();
                    if (!srv.accounts.has(key(m[1], m[2]))) addAccount(m[1], m[2], m[3], []);
                    return {};
                }
                if ((m = /^CREATE USER '(.+)'@'(.+)' IDENTIFIED BY '(.+)'$/.exec(q))) {
                    if (srv.accounts.has(key(m[1], m[2]))) throw new Error('user exists');
                    addAccount(m[1], m[2], m[3], []);
                    return {};
                }
                if ((m = /^GRANT (.+) TO '(.+)'@'(.+)'$/.exec(q))) {
                    needGrantOption();
                    const target = srv.accounts.get(key(m[2], m[3]));
                    if (!target) throw new Error('no such account');
                    const line = `GRANT ${m[1]} TO \`${m[2]}\`@\`${m[3]}\``;
                    if (!target.grants.includes(line)) target.grants.push(line);
                    return {};
                }
                if ((m = /^CREATE DATABASE `(.+)`$/.exec(q))) {
                    if (!(g().globalAll || g().ownsModuleDatabases) || !/^mff_module_/.test(m[1]) && !g().globalAll) throw accessDenied();
                    srv.databases.add(m[1]);
                    return {};
                }
                if (/^SELECT SCHEMA_NAME FROM information_schema\.SCHEMATA/.test(q)) return srv.databases.has(params[0]) ? [{ SCHEMA_NAME: params[0] }] : [];
                if (/^CALL `mff_provisioning`\.`grant_module_db`/.test(q)) {
                    if (!srv.procedure) throw new Error("PROCEDURE mff_provisioning.grant_module_db does not exist");
                    if (!g().canExecute) throw procDenied();
                    srv.grantCalls.push({ as: acct.user, db: params[0], host: params[1] });
                    const target = srv.accounts.get(key(params[0], params[1]));
                    if (target) target.grants.push(`GRANT ALL PRIVILEGES ON \`${params[0]}\`.* TO \`${params[0]}\`@\`${params[1]}\``);
                    return {};
                }
                if ((m = /^DROP DATABASE IF EXISTS `(.+)`$/.exec(q))) { srv.databases.delete(m[1]); return {}; }
                if ((m = /^DROP USER IF EXISTS '(.+)'@'(.+)'$/.exec(q))) { srv.accounts.delete(key(m[1], m[2])); return {}; }
                throw new Error(`fake server: unhandled SQL: ${q}`);
            },
            release() {},
            async end() {}
        };
    };

    srv.connectApp = async () => conn(srv.accounts.get('beet@127.0.0.1'));
    srv.connectAs = async (host, user, password) => {
        const acct = srv.accounts.get(`${user}@${host}`);
        if (!acct || acct.password !== password) throw accessDenied(`Access denied for user '${user}'@'${host}'`);
        return conn(acct);
    };
    return srv;
}

function service(srv, envOverrides = {}) {
    const env = { DB_HOST: '127.0.0.1', DB_NAME: 'facility_cloud', DB_PROVISION_USER: 'mff_provisioner', DB_PROVISION_PASSWORD: 'provpw', ...envOverrides };
    const written = [];
    const svc = createProvisionerService({
        env, connectApp: srv.connectApp, connectAs: srv.connectAs,
        appendEnv: (entries) => { written.push(entries); Object.assign(env, entries); }
    });
    return { svc, env, written };
}

const grantsOf = (srv, user, host) => srv.accounts.get(`${user}@${host}`).grants.join('\n');

describe('describeGrants', () => {
    test('reads the three things the provisioner needs out of SHOW GRANTS', () => {
        const d = describeGrants([
            { g: 'GRANT CREATE USER ON *.* TO `p`@`h`' },
            { g: 'GRANT ALL PRIVILEGES ON `mff\\_module\\_%`.* TO `p`@`h` WITH GRANT OPTION' },
            { g: 'GRANT EXECUTE ON PROCEDURE `mff_provisioning`.`grant_module_db` TO `p`@`h`' }
        ]);
        expect(d).toMatchObject({ canCreateUser: true, ownsModuleDatabases: true, canExecute: true, globalAll: false });
        expect(describeGrants([{ g: 'GRANT ALL PRIVILEGES ON *.* TO `a`@`h` WITH GRANT OPTION' }])).toMatchObject({ globalAll: true, canExecute: true, canGrant: true });
        expect(describeGrants([{ g: 'GRANT USAGE ON *.* TO `a`@`h`' }])).toMatchObject({ canExecute: false, canCreateUser: false, ownsModuleDatabases: false });
    });
});

describe('ensureProvisioner: the exact production state (provisioner exists, no EXECUTE, procedure exists)', () => {
    test('is repaired from the app with the app account: EXECUTE granted, nothing else of anyone else touched', async () => {
        const srv = makeServer({ extraAccounts: { mff_provisioner_doppio: 'doppiopw' } });
        const before = grantsOf(srv, 'mff_provisioner_doppio', '127.0.0.1');
        const { svc } = service(srv);
        const res = await svc.ensureProvisioner();
        expect(res.executor).toBe('provisioner');
        expect(res.repaired.length).toBeGreaterThan(0);
        for (const h of HOSTS) {
            expect(grantsOf(srv, 'mff_provisioner', h)).toContain('GRANT EXECUTE ON PROCEDURE `mff_provisioning`.`grant_module_db`');
        }
        // the shared procedure was NOT redefined (still root's), the other deployment's account is byte-for-byte unchanged
        expect(srv.procedure.definer).toBe('root@localhost');
        expect(grantsOf(srv, 'mff_provisioner_doppio', '127.0.0.1')).toBe(before);
        expect(srv.log.some((l) => /CREATE PROCEDURE|ALTER USER|DROP/.test(l.sql))).toBe(false);
    });

    test('a second call is the fast path: one connection, no changes', async () => {
        const srv = makeServer();
        const { svc } = service(srv);
        await svc.ensureProvisioner();
        srv.log.length = 0;
        const res = await svc.ensureProvisioner();
        expect(res.repaired).toEqual([]);
        expect(srv.log.every((l) => l.as === 'mff_provisioner')).toBe(true);
        expect(srv.log.map((l) => l.sql)).toEqual(['SHOW GRANTS FOR CURRENT_USER()']);
    });

    test('app account cannot re-grant (no grant option): provisioner is used for databases, the app account makes the single CALL', async () => {
        const srv = makeServer({ appGrantOption: false });
        const { svc } = service(srv);
        const res = await svc.ensureProvisioner();
        expect(res.executor).toBe('app');
        await svc.grantModuleDb(await srv.connectAs('127.0.0.1', 'mff_provisioner', 'provpw'), res.executor, 'mff_module_alphapulldown', '127.0.0.1');
        expect(srv.grantCalls).toEqual([{ as: 'beet', db: 'mff_module_alphapulldown', host: '127.0.0.1' }]);
    });

    test('if the provisioner\'s EXECUTE turns out not to work at call time, the call is retried through the app account', async () => {
        const srv = makeServer({ provisioner: 'prod' });
        const { svc } = service(srv);
        const prov = await srv.connectAs('127.0.0.1', 'mff_provisioner', 'provpw');
        await svc.grantModuleDb(prov, 'provisioner', 'mff_module_x', '127.0.0.1');
        expect(srv.grantCalls[0].as).toBe('beet');
    });
});

describe('ensureProvisioner: other starting states', () => {
    test('already complete: untouched', async () => {
        const srv = makeServer({ provisioner: 'complete' });
        const { svc } = service(srv);
        const res = await svc.ensureProvisioner();
        expect(res).toMatchObject({ executor: 'provisioner', repaired: [] });
        expect(srv.log).toHaveLength(1);
    });

    test('no provisioner configured at all: a deployment-distinct one is generated, verified, then written to .env', async () => {
        const srv = makeServer({ provisioner: 'none', procedure: true });
        const { svc, env, written } = service(srv, { DB_PROVISION_USER: undefined, DB_PROVISION_PASSWORD: undefined });
        const res = await svc.ensureProvisioner();
        expect(res.user).toBe('mff_prov_facility_cloud');
        expect(written).toHaveLength(1);
        expect(written[0]).toMatchObject({ DB_PROVISION_USER: 'mff_prov_facility_cloud' });
        expect(env.DB_PROVISION_PASSWORD).toMatch(/^[0-9a-f]{48}$/);
        for (const h of HOSTS) expect(grantsOf(srv, 'mff_prov_facility_cloud', h)).toContain('EXECUTE ON PROCEDURE');
        expect(srv.accounts.has('mff_provisioner@127.0.0.1')).toBe(false);
    });

    test('procedure missing on the server: created by the app account', async () => {
        const srv = makeServer({ provisioner: 'none', procedure: false });
        const { svc } = service(srv, { DB_PROVISION_USER: undefined, DB_PROVISION_PASSWORD: undefined });
        await svc.ensureProvisioner();
        expect(srv.procedure).not.toBeNull();
        expect(srv.procedure.definer).toBe('beet@127.0.0.1');
    });

    test('procedure missing and the app account cannot create a working one: a precise error, nothing half-done', async () => {
        const srv = makeServer({ provisioner: 'none', procedure: false, appGrantOption: false });
        const { svc, written } = service(srv, { DB_PROVISION_USER: undefined, DB_PROVISION_PASSWORD: undefined });
        await expect(svc.ensureProvisioner()).rejects.toThrow(/grant procedure.*does not exist/);
        expect(written).toEqual([]);
        expect(srv.accounts.has('mff_prov_facility_cloud@127.0.0.1')).toBe(false);
    });

    test('the configured account name belongs to another deployment (different password): left untouched, clear error', async () => {
        const srv = makeServer({ provisioner: 'none', extraAccounts: { mff_provisioner: 'someone-elses-pw' } });
        const before = grantsOf(srv, 'mff_provisioner', '127.0.0.1');
        const { svc } = service(srv);
        await expect(svc.ensureProvisioner()).rejects.toThrow(/belongs to another MFF-core deployment/);
        expect(grantsOf(srv, 'mff_provisioner', '127.0.0.1')).toBe(before);
        expect(srv.accounts.get('mff_provisioner@127.0.0.1').password).toBe('someone-elses-pw');
    });

    test('the app account is not powerful enough: explicit error', async () => {
        const srv = makeServer({ provisioner: 'none' });
        srv.accounts.get('beet@127.0.0.1').grants = ['GRANT SELECT ON *.* TO `beet`@`127.0.0.1`'];
        const { svc } = service(srv);
        await expect(svc.ensureProvisioner()).rejects.toThrow(/does not hold ALL PRIVILEGES/);
    });
});

// ---- moduleDatabaseProvisioner: install, update with/without a schema change, on the production state -----------
describe('Install / Update flows (moduleDatabaseProvisioner) on the production state', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    let srv; let moduleDir; let applySchema; let importSchema; let backupDatabase; let mariadbCreate; let mod; let envWrites;

    function load() {
        jest.resetModules();
        srv = makeServer({ provisioner: 'prod' });
        const { svc, env } = service(srv);
        Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PROVISION_USER: env.DB_PROVISION_USER, DB_PROVISION_PASSWORD: env.DB_PROVISION_PASSWORD });
        for (const k of Object.keys(process.env)) if (k.startsWith('MODULE_ALPHAPULLDOWN_DB_')) delete process.env[k];
        envWrites = [];
        applySchema = jest.fn(async () => ({ columnsAdded: [], columnsSkipped: [], errors: [] }));
        importSchema = jest.fn();
        backupDatabase = jest.fn(() => '/backups/x.sql.gz');
        mariadbCreate = jest.fn(async () => ({ end: async () => {} }));
        jest.doMock('../src/core/services/provisionerService', () => svc);
        jest.doMock('../src/core/services/dbOpsService', () => ({
            connectAsProvisioner: (h, u, p) => srv.connectAs(h, u, p), importSchema, backupDatabase
        }));
        jest.doMock('../src/core/services/schemaSyncService', () => ({ applySchema }));
        jest.doMock('../src/core/services/schemaFileCheck', () => ({ schemaProblems: jest.fn(async () => []) }));   // schemaFileCheck.test.js
        jest.doMock('../src/core/services/coreEnvService', () => ({
            appendToCoreEnv: (e) => { envWrites.push(e); Object.assign(process.env, e); },
            removeFromCoreEnvByPrefix: (prefix) => { for (const k of Object.keys(process.env)) if (k.startsWith(prefix)) delete process.env[k]; }
        }));
        jest.doMock('mariadb', () => ({ createConnection: (...a) => mariadbCreate(...a) }));
        mod = require('../src/core/services/moduleDatabaseProvisioner');
    }

    beforeEach(() => {
        load();
        moduleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-mod-'));
        fs.writeFileSync(path.join(moduleDir, 'module.manifest.json'), JSON.stringify({ id: 'alphapulldown', backendEntry: 'backend/index.js' }));
        fs.mkdirSync(path.join(moduleDir, 'backend', 'db'), { recursive: true });
        fs.writeFileSync(path.join(moduleDir, 'backend', 'db', 'schema.sql'), 'CREATE TABLE IF NOT EXISTS t (id INT);\n');
    });
    afterEach(() => { fs.rmSync(moduleDir, { recursive: true, force: true }); jest.dontMock('mariadb'); });

    test('INSTALL (first time, no database yet) creates database + user, grants through the repaired provisioner, imports the schema and writes MODULE_<ID>_DB_*', async () => {
        const result = await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        expect(result).toEqual({ provisioned: true, backupFile: null });
        expect(srv.databases.has('mff_module_alphapulldown')).toBe(true);
        expect(srv.accounts.has('mff_module_alphapulldown@127.0.0.1')).toBe(true);
        expect(srv.grantCalls).toEqual([{ as: 'mff_provisioner', db: 'mff_module_alphapulldown', host: '127.0.0.1' }]);
        expect(importSchema).toHaveBeenCalledTimes(1);
        expect(Object.keys(envWrites[0]).sort()).toEqual([
            'MODULE_ALPHAPULLDOWN_DB_HOST', 'MODULE_ALPHAPULLDOWN_DB_NAME', 'MODULE_ALPHAPULLDOWN_DB_PASSWORD', 'MODULE_ALPHAPULLDOWN_DB_USER'
        ]);
        expect(envWrites[0].MODULE_ALPHAPULLDOWN_DB_NAME).toBe('mff_module_alphapulldown');
    });

    test('INSTALL when the provisioner cannot work at all leaves nothing behind', async () => {
        srv.accounts.get('beet@127.0.0.1').grants = ['GRANT SELECT ON *.* TO `beet`@`127.0.0.1`'];
        await expect(mod.ensureModuleDatabase('alphapulldown', moduleDir)).rejects.toThrow();
        expect(srv.databases.size).toBe(0);
        expect(envWrites).toEqual([]);
    });

    test('INSTALL failing midway (schema import) drops the database and user it created and writes no credentials', async () => {
        importSchema.mockImplementation(() => { throw new Error('boom'); });
        await expect(mod.ensureModuleDatabase('alphapulldown', moduleDir)).rejects.toThrow('boom');
        expect(srv.databases.has('mff_module_alphapulldown')).toBe(false);
        expect(srv.accounts.has('mff_module_alphapulldown@127.0.0.1')).toBe(false);
        expect(envWrites).toEqual([]);
    });

    test('UPDATE with NO schema change: backup, schema re-applied, nothing new reported', async () => {
        await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        const again = await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        expect(again.provisioned).toBe(false);
        expect(again.backupFile).toBe('/backups/x.sql.gz');
        expect(applySchema).toHaveBeenCalledTimes(1);
        expect(again.schemaSummary.columnsAdded).toEqual([]);
        expect(srv.databases.size).toBe(1);
    });

    test('UPDATE with a schema change: backup first, then new columns reported (data is never dropped)', async () => {
        await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        applySchema.mockResolvedValue({ columnsAdded: [{ table: 't', column: 'extra' }], columnsSkipped: [], errors: [] });
        const order = [];
        backupDatabase.mockImplementation(() => { order.push('backup'); return '/backups/y.sql.gz'; });
        applySchema.mockImplementation(async () => { order.push('applySchema'); return { columnsAdded: [{ table: 't', column: 'extra' }], columnsSkipped: [], errors: [] }; });
        const res = await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        expect(order).toEqual(['backup', 'applySchema']);
        expect(res.schemaSummary.columnsAdded).toHaveLength(1);
        expect(srv.log.some((l) => /DROP/.test(l.sql))).toBe(false);
    });

    test('an existing database whose credentials are lost is still refused (never auto-reset)', async () => {
        srv.databases.add('mff_module_alphapulldown');
        await expect(mod.ensureModuleDatabase('alphapulldown', moduleDir)).rejects.toThrow(/already exists/);
        expect(srv.databases.has('mff_module_alphapulldown')).toBe(true);
    });

    test('with the app account unable to re-grant, Install still works: the one CALL is made by the app account', async () => {
        srv.accounts.get('beet@127.0.0.1').grants = ['GRANT ALL PRIVILEGES ON *.* TO `beet`@`127.0.0.1`'];
        const result = await mod.ensureModuleDatabase('alphapulldown', moduleDir);
        expect(result.provisioned).toBe(true);
        expect(srv.grantCalls).toEqual([{ as: 'beet', db: 'mff_module_alphapulldown', host: '127.0.0.1' }]);
    });
});
