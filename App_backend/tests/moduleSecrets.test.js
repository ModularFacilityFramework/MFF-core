// coreApi.secrets: a module's secrets are encrypted at rest, in its own namespace, and read back only by its own backend.
require('./testEnv').ensureTestEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createModuleSecretsService, ensureModuleSecretsSchema, TABLE_SQL } = require('../src/core/services/moduleSecretsService');
const { encrypt, decrypt } = require('../src/core/services/cryptoService');
const { loadModules } = require('../src/core/services/moduleLoader');

// A table in memory, answering exactly the statements the service makes.
function fakeDb() {
    const rows = new Map();                       // "module|key" -> value_enc
    const calls = [];
    const run = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^INSERT INTO core_module_secrets/.test(sql)) { rows.set(`${params[0]}|${params[1]}`, params[2]); return { affectedRows: 1 }; }
        if (/^SELECT value_enc/.test(sql)) { const v = rows.get(`${params[0]}|${params[1]}`); return v === undefined ? [] : [{ value_enc: v }]; }
        if (/^SELECT 1 AS found/.test(sql)) return rows.has(`${params[0]}|${params[1]}`) ? [{ found: 1 }] : [];
        if (/^DELETE FROM core_module_secrets/.test(sql)) { const had = rows.delete(`${params[0]}|${params[1]}`); return { affectedRows: had ? 1 : 0 }; }
        if (/^SELECT secret_key/.test(sql)) return [...rows.keys()].filter((k) => k.startsWith(`${params[0]}|`)).map((k) => ({ secret_key: k.split('|')[1] })).sort((a, b) => a.secret_key.localeCompare(b.secret_key));
        throw new Error(`unexpected SQL: ${sql}`);
    };
    return { run, rows, calls };
}
const make = (db = fakeDb(), logger = { warn: jest.fn() }) => ({ db, logger, service: createModuleSecretsService({ run: db.run, encrypt, decrypt, logger }) });

describe('a module\'s secrets', () => {
    test('set, get, has, keys and delete', async () => {
        const { service } = make();
        const mine = service.forModule('crystaleye');
        expect(await mine.has('mssql_password')).toBe(false);
        expect(await mine.get('mssql_password')).toBeNull();
        expect(await mine.set('mssql_password', 'p@ss w0rd "quoted" é')).toBe(true);
        expect(await mine.has('mssql_password')).toBe(true);
        expect(await mine.get('mssql_password')).toBe('p@ss w0rd "quoted" é');
        expect(await mine.set('mssql_password', 'changed')).toBe(true);
        expect(await mine.get('mssql_password')).toBe('changed');
        await mine.set('api.key-2', 'k');
        expect(await mine.keys()).toEqual(['api.key-2', 'mssql_password']);
        expect(await mine.delete('mssql_password')).toBe(true);
        expect(await mine.delete('mssql_password')).toBe(false);
        expect(await mine.get('mssql_password')).toBeNull();
    });

    test('what is stored is encrypted, and what is sent to the database never holds the value', async () => {
        const { service, db } = make();
        await service.forModule('crystaleye').set('pw', 'TOP-SECRET-VALUE');
        const stored = [...db.rows.values()][0];
        expect(stored).toMatch(/^enc:/);
        expect(stored).not.toContain('TOP-SECRET-VALUE');
        expect(decrypt(stored)).toBe('TOP-SECRET-VALUE');
        expect(JSON.stringify(db.calls.map((c) => c.sql))).not.toContain('TOP-SECRET-VALUE');
    });

    test('each module has its own namespace: the same key is another secret, and nothing of another module can be read or listed', async () => {
        const { service } = make();
        const a = service.forModule('alpha');
        const b = service.forModule('beta');
        await a.set('pw', 'alpha-secret');
        expect(await b.get('pw')).toBeNull();
        expect(await b.has('pw')).toBe(false);
        expect(await b.keys()).toEqual([]);
        await b.set('pw', 'beta-secret');
        expect(await a.get('pw')).toBe('alpha-secret');
        expect(await b.delete('pw')).toBe(true);
        expect(await a.has('pw')).toBe(true);                          // beta deleting its own never touches alpha's
        for (const key of ['beta|pw', '../alpha', 'alpha|pw']) expect(await b.get(key)).toBeNull();
    });

    test('a bad key or value is refused and nothing is stored', async () => {
        const { service, db } = make();
        const mine = service.forModule('alpha');
        for (const key of ['', 'a b', 'a/b', '../x', 'x'.repeat(65), null, 5, undefined, '-lead']) expect(await mine.set(key, 'v')).toBe(false);
        for (const value of ['', null, undefined, 5, {}, 'x'.repeat(8193)]) expect(await mine.set('ok', value)).toBe(false);
        expect(db.rows.size).toBe(0);
        expect(await mine.set('ok', 'x'.repeat(8192))).toBe(true);
    });

    test('a module id is needed, and only a plain one', () => {
        const { service } = make();
        for (const id of ['', undefined, 'Has Space', '../x', 'x'.repeat(65)]) expect(() => service.forModule(id)).toThrow();
    });

    test('a database that fails never throws to the module, and the value is not logged', async () => {
        const logger = { warn: jest.fn() };
        const boom = createModuleSecretsService({ run: async () => { throw new Error('db down'); }, encrypt, decrypt, logger }).forModule('alpha');
        expect(await boom.set('k', 'SECRET-IN-FLIGHT')).toBe(false);
        expect(await boom.get('k')).toBeNull();
        expect(await boom.has('k')).toBe(false);
        expect(await boom.delete('k')).toBe(false);
        expect(await boom.keys()).toEqual([]);
        expect(logger.warn).toHaveBeenCalled();
        expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('SECRET-IN-FLIGHT');
    });

    test('a stored value that cannot be decrypted (another key) is "no secret", not a crash', async () => {
        const db = fakeDb();
        db.rows.set('alpha|k', 'enc:AAAA');
        const { service } = make(db);
        expect(await service.forModule('alpha').get('k')).toBeNull();
    });

    test('the table exists for a deployment that predates it, and in schema.sql', async () => {
        const run = jest.fn(async () => ({}));
        await ensureModuleSecretsSchema(run);
        expect(run).toHaveBeenCalledWith(TABLE_SQL);
        const schema = fs.readFileSync(path.join(__dirname, '..', 'install', 'schema.sql'), 'utf8');
        expect(schema).toMatch(/CREATE TABLE IF NOT EXISTS core_module_secrets \(\s*module_id VARCHAR\(64\) NOT NULL,\s*secret_key VARCHAR\(64\) NOT NULL,\s*value_enc TEXT NOT NULL/);
        expect(schema).toMatch(/PRIMARY KEY \(module_id, secret_key\)/);
    });
});

describe('through the module loader', () => {
    test('each module gets coreApi.secrets bound to its own id, and never core\'s internal _secrets', async () => {
        const { service } = make();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-secrets-'));
        const seen = {};
        global.__secretsSeen = seen;
        for (const id of ['alpha', 'beta']) {
            fs.mkdirSync(path.join(dir, id));
            fs.writeFileSync(path.join(dir, id, 'module.manifest.json'), JSON.stringify({ id, label: id, mountPath: `/${id}`, backendEntry: 'index.js' }));
            fs.writeFileSync(path.join(dir, id, 'index.js'), `module.exports = (coreApi) => { global.__secretsSeen['${id}'] = coreApi; return { router: (req, res) => res.end('${id}'), moduleId: '${id}', label: '${id}' }; };`);
        }
        loadModules({ use() {} }, {
            apiBasePath: '/api', authenticateToken: (req, res, next) => next(), authenticateTokenFromHeaderOrQuery: (req, res, next) => next(), _secrets: service
        }, { dir });
        expect(seen.alpha._secrets).toBeUndefined();
        await seen.alpha.secrets.set('pw', 'alpha-only');
        expect(await seen.alpha.secrets.get('pw')).toBe('alpha-only');
        expect(await seen.beta.secrets.get('pw')).toBeNull();
        expect(Object.isFrozen(seen.alpha.secrets)).toBe(true);
        delete global.__secretsSeen;
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
