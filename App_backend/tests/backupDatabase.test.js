// Database backups (services/dbOpsService.js): the dump is streamed to the file, and a failure says why. mysqldump is a
// stand-in script put first on PATH, so no database is needed. The size case that broke the old code (a dump over
// 1 GiB) needs a real server and is not repeated here.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();

const { logger } = require('../src/core/services/logger');
const dbOps = require('../src/core/services/dbOpsService');

const PASSWORD = 'not-to-be-shown-1234';
const creds = { host: '127.0.0.1', user: 'someone', password: PASSWORD, name: 'some_db' };

describe('backupDatabase', () => {
    let root; let bin; let out; let realPath; let logged;
    const fakeDump = (script) => fs.writeFileSync(path.join(bin, 'mysqldump'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const left = () => (fs.existsSync(out) ? fs.readdirSync(out).sort() : []);
    const failure = async () => {
        const err = await dbOps.backupDatabase(creds, out, 'some').then(() => null, (e) => e);
        expect(err).toBeInstanceOf(Error);
        return err;
    };
    // neither the message nor anything logged may carry the password
    const expectNoPassword = (err) => {
        expect(`${err.message}${err.stack}${JSON.stringify(err)}`).not.toContain(PASSWORD);
        expect(JSON.stringify(logged.mock.calls)).not.toContain(PASSWORD);
    };

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-backup-test-'));
        bin = path.join(root, 'bin'); out = path.join(root, 'backups');
        fs.mkdirSync(bin);
        realPath = process.env.PATH;
        process.env.PATH = `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`;
        logged = jest.spyOn(logger, 'error').mockImplementation(() => {});
    });
    afterEach(() => {
        process.env.PATH = realPath;
        logged.mockRestore();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('writes the whole dump, gzipped, with a matching checksum and nothing else', async () => {
        // 20 MB of changing bytes, in many chunks, then a last line
        fakeDump('i=0; while [ $i -lt 20 ]; do head -c 1048576 /dev/zero | tr "\\0" "$((i % 10))"; i=$((i+1)); done; printf "THE END\\n"; echo "a warning" >&2');
        const file = await dbOps.backupDatabase(creds, out, 'some');
        expect(path.basename(file)).toMatch(/^some_[0-9TZ-]+\.sql\.gz$/);
        const gz = fs.readFileSync(file);
        const sql = zlib.gunzipSync(gz);
        expect(sql.length).toBe(20 * 1048576 + 'THE END\n'.length);
        expect(sql.subarray(-8).toString()).toBe('THE END\n');
        expect(fs.readFileSync(`${file}.sha256`, 'utf8')).toBe(`${crypto.createHash('sha256').update(gz).digest('hex')}  ${path.basename(file)}\n`);
        expect(left()).toEqual([path.basename(file), `${path.basename(file)}.sha256`]);
        expect(logged).not.toHaveBeenCalled();
    });

    test('a failing mysqldump: exit code and what it printed, no file left, and it is logged', async () => {
        fakeDump('echo "partial sql"; echo "mysqldump: Error 2013: Lost connection to server during query" >&2; exit 3');
        const err = await failure();
        expect(err.message).toBe("Failed to back up database 'some_db': exit code 3; it printed: mysqldump: Error 2013: Lost connection to server during query");
        expect(left()).toEqual([]);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ database: 'some_db', exitCode: 3, stderr: expect.stringContaining('Lost connection') }), 'Failed to back up database');
        expectNoPassword(err);
    });

    test('a mysqldump stopped by a signal and printing nothing still says what happened', async () => {
        fakeDump('echo "partial sql"; kill -TERM $$');
        const err = await failure();
        expect(err.message).toBe("Failed to back up database 'some_db': stopped by signal SIGTERM; it printed nothing");
        expect(left()).toEqual([]);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ signal: 'SIGTERM' }), 'Failed to back up database');
    });

    test('no mysqldump at all: Node\'s own error, without the command line', async () => {
        process.env.PATH = bin;
        const err = await failure();
        expect(err.message).toMatch(/spawn mysqldump ENOENT/);
        expect(left()).toEqual([]);
        expect(logged).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'ENOENT' }), 'Failed to back up database');
        expectNoPassword(err);
    });

    test('a file that cannot be written: that is the reason given, and mysqldump is stopped', async () => {
        fakeDump('while true; do head -c 65536 /dev/zero; done');
        const create = fs.createWriteStream;
        const spy = jest.spyOn(fs, 'createWriteStream').mockImplementation((file, options) => {
            const stream = create.call(fs, file, options);
            stream.once('open', () => stream.destroy(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })));
            return stream;
        });
        try {
            const err = await failure();
            expect(err.message).toBe("Failed to back up database 'some_db': ENOSPC: no space left on device, write; it printed nothing");
            expect(left()).toEqual([]);
        } finally {
            spy.mockRestore();
        }
    }, 20000);

    test('the backend keeps working while a dump runs', async () => {
        fakeDump('sleep 1; echo done');
        let ticks = 0;
        const timer = setInterval(() => { ticks++; }, 50);
        await dbOps.backupDatabase(creds, out, 'some');
        clearInterval(timer);
        expect(ticks).toBeGreaterThan(8);
    });

    test('importing a schema also says why when the client cannot even start', () => {
        const schema = path.join(root, 'schema.sql');
        fs.writeFileSync(schema, 'SELECT 1;');
        process.env.PATH = bin;
        let thrown = null;
        try { dbOps.importSchema(creds, schema); } catch (err) { thrown = err; }
        expect(thrown.message).toMatch(/Failed to import schema for database 'some_db': .*ENOENT/);
        expectNoPassword(thrown);
    });
});

describe('Update all failures reach the server log', () => {
    const { createFinalizeJob } = require('../src/core/services/moduleFinalizeJob');
    test('each module that fails, with its step and reason, and the job when it fails', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-job-test-'));
        const logFailure = jest.fn();
        const job = createFinalizeJob({ stateFile: path.join(root, 'job.json'), frontendDir: root, nodeEnv: 'development', logFailure });
        job.startBatch({
            action: 'update-all',
            modules: [{ id: 'cryo' }],
            work: async (api) => {
                api.report('cryo', { status: 'failed', step: 'backup', message: 'backup failed: stopped by signal SIGTERM; it printed nothing' });
                return { changed: false, failed: ['cryo'] };
            }
        });
        for (let i = 0; i < 100 && job.isBusy(); i++) await new Promise((r) => setTimeout(r, 10));
        expect(logFailure).toHaveBeenCalledWith({ job: 'update-all', module: 'cryo', step: 'backup', reason: 'backup failed: stopped by signal SIGTERM; it printed nothing' }, 'Update all: a module failed');
        expect(logFailure).toHaveBeenCalledWith(expect.objectContaining({ job: 'update-all', failedModules: ['cryo'], reason: expect.stringContaining('cryo') }), 'Module job failed');
        fs.rmSync(root, { recursive: true, force: true });
    });
});

describe('Reset never drops a database it could not back up', () => {
    const load = ({ connect, backup }) => {
        const dropped = [];
        const removed = jest.fn();
        let reset; let backupDatabase;
        jest.isolateModules(() => {
            jest.doMock('mariadb', () => ({ createConnection: connect }));
            backupDatabase = jest.fn(backup);
            jest.doMock('../src/core/services/dbOpsService', () => ({
                backupDatabase,
                connectAsProvisioner: async () => ({ query: async (sql) => { dropped.push(sql); }, end: async () => {} })
            }));
            jest.doMock('../src/core/services/provisionerService', () => ({ ensureProvisioner: async () => ({ user: 'p', password: 'x' }) }));
            jest.doMock('../src/core/services/coreEnvService', () => ({ removeFromCoreEnvByPrefix: removed }));   // never the real .env
            reset = require('../src/core/services/moduleDatabaseProvisioner').resetModuleDatabase;
        });
        return { reset, backupDatabase, dropped, removed };
    };
    const keys = { MODULE_RESETFIX_DB_HOST: '127.0.0.1', MODULE_RESETFIX_DB_USER: 'mff_module_resetfix', MODULE_RESETFIX_DB_PASSWORD: 'x', MODULE_RESETFIX_DB_NAME: 'mff_module_resetfix' };
    beforeEach(() => Object.assign(process.env, keys));
    afterEach(() => { for (const key of Object.keys(keys)) delete process.env[key]; jest.resetModules(); });

    test('a database that answers but whose backup fails is left alone', async () => {
        const { reset, dropped, removed } = load({
            connect: async () => ({ end: async () => {} }),
            backup: async () => { throw new Error("Failed to back up database 'mff_module_resetfix': stopped by signal SIGTERM; it printed nothing"); }
        });
        await expect(reset('resetfix', '/nowhere')).rejects.toThrow(/nothing was removed, because the database could not be backed up first/);
        expect(dropped).toEqual([]);
        expect(removed).not.toHaveBeenCalled();
    });
    test('with a good backup it drops, after the backup has finished', async () => {
        let finished = false;
        const { reset, dropped, removed } = load({
            connect: async () => ({ end: async () => {} }),
            backup: () => new Promise((resolve) => setTimeout(() => { finished = true; resolve('/backups/a.sql.gz'); }, 50))
        });
        await expect(reset('resetfix', '/nowhere')).resolves.toEqual({ backupFile: '/backups/a.sql.gz' });
        expect(finished).toBe(true);
        expect(dropped.length).toBe(2);
        expect(removed).toHaveBeenCalled();
    });
    test('a database that cannot be reached is dropped without a backup, as before', async () => {
        const { reset, dropped, backupDatabase } = load({ connect: async () => { throw new Error('Access denied'); }, backup: async () => 'never' });
        await expect(reset('resetfix', '/nowhere')).resolves.toEqual({ backupFile: null });
        expect(backupDatabase).not.toHaveBeenCalled();
        expect(dropped.length).toBe(2);
    });
});
