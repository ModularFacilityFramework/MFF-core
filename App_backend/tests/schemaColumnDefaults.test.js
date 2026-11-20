// Schema sync (Update on a module / core): the ALTER ... ADD COLUMN it generates must carry the reference column's
// default exactly - in particular NO default for a nullable column that has none (it used to become the TEXT 'NULL',
// and an invalid default for DATETIME so the column was never added).
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const mariadb = require('mariadb');
const { quoteDefault, buildAddColumnClause, diffColumns, applyColumnAdditions } = require('../src/core/services/dbOpsService');

const col = (over) => ({ COLUMN_NAME: 'c', DATA_TYPE: 'varchar', COLUMN_TYPE: 'varchar(20)', IS_NULLABLE: 'YES', COLUMN_DEFAULT: 'NULL', EXTRA: '', COLUMN_KEY: '', COLUMN_COMMENT: '', ...over });

describe('quoteDefault (what MariaDB information_schema really returns)', () => {
    test('nullable with no default: the unquoted word NULL means DEFAULT NULL, never the text', () => {
        expect(quoteDefault(col({ COLUMN_DEFAULT: 'NULL' }))).toBe('DEFAULT NULL');
        expect(quoteDefault(col({ COLUMN_DEFAULT: 'null' }))).toBe('DEFAULT NULL');
        expect(quoteDefault(col({ COLUMN_DEFAULT: null }))).toBe('DEFAULT NULL');
        expect(buildAddColumnClause(col({ COLUMN_NAME: 'queued_at', DATA_TYPE: 'datetime', COLUMN_TYPE: 'datetime(3)' }))).toBe('`queued_at` datetime(3) NULL DEFAULT NULL');
    });
    test('the TEXT "NULL" stays a text default (it comes back quoted)', () => {
        expect(quoteDefault(col({ COLUMN_DEFAULT: "'NULL'" }))).toBe("DEFAULT 'NULL'");
    });
    test('string defaults are already quoted: passed through, never quoted twice', () => {
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', COLUMN_DEFAULT: "'it''s'" }))).toBe("DEFAULT 'it''s'");
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', DATA_TYPE: 'enum', COLUMN_DEFAULT: "'b'" }))).toBe("DEFAULT 'b'");
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', COLUMN_DEFAULT: "''" }))).toBe("DEFAULT ''");
    });
    test('numbers, bit literals, and NOT NULL without default', () => {
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', DATA_TYPE: 'int', COLUMN_DEFAULT: '5' }))).toBe('DEFAULT 5');
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', DATA_TYPE: 'decimal', COLUMN_DEFAULT: '1.50' }))).toBe('DEFAULT 1.50');
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', DATA_TYPE: 'bit', COLUMN_DEFAULT: "b'0'" }))).toBe("DEFAULT b'0'");
        expect(quoteDefault(col({ IS_NULLABLE: 'NO', COLUMN_DEFAULT: null }))).toBe('');
    });
    test('current_timestamp() keeps its precision', () => {
        expect(quoteDefault(col({ DATA_TYPE: 'timestamp', COLUMN_DEFAULT: 'current_timestamp()' }))).toBe('DEFAULT CURRENT_TIMESTAMP');
        expect(quoteDefault(col({ DATA_TYPE: 'datetime', COLUMN_DEFAULT: 'current_timestamp(3)' }))).toBe('DEFAULT CURRENT_TIMESTAMP(3)');
    });
});

// Real SQL: needs a MariaDB it may create two throw-away databases on (MFF_TEST_DB_SOCKET, or MFF_TEST_DB_HOST+USER).
const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('schemaColumnDefaults.test.js real-SQL part skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');
const LIVE = `mff_test_live_${process.pid}`;
const REF = `mff_test_ref_${process.pid}`;
const conf = (database) => ({
    ...(SOCKET ? { socketPath: SOCKET } : { host: HOST }),
    user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined, database
});

d('column sync against real SQL', () => {
    let admin; let live; let ref;
    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        await admin.query(`CREATE DATABASE \`${LIVE}\``);
        await admin.query(`CREATE DATABASE \`${REF}\``);
        live = await mariadb.createConnection(conf(LIVE));
        ref = await mariadb.createConnection(conf(REF));
        await live.query('CREATE TABLE jobs (id BIGINT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20) NULL)');
        await live.query("INSERT INTO jobs (name) VALUES ('a'), ('b')");
        await ref.query(`CREATE TABLE jobs (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(20) NULL,
            run_name VARCHAR(255) NULL, exit_code INT NULL, queued_at DATETIME(3) NULL,
            tag VARCHAR(20) NOT NULL DEFAULT 'it''s', note VARCHAR(20) NULL DEFAULT 'NULL',
            tries INT NOT NULL DEFAULT 5, created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP, stamp DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`);
    });
    afterAll(async () => {
        if (live) await live.end();
        if (ref) await ref.end();
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${LIVE}\``); await admin.query(`DROP DATABASE IF EXISTS \`${REF}\``); await admin.end(); }
    });

    test('every new column is added with the reference default; nothing fails; existing rows are not touched', async () => {
        const { toAdd, skipped } = await diffColumns(live, ref, LIVE, REF);
        expect(skipped).toEqual([]);
        expect(toAdd.map((c) => c.column).sort()).toEqual(['created_at', 'exit_code', 'note', 'queued_at', 'run_name', 'stamp', 'tag', 'tries']);
        const { applied, errors } = await applyColumnAdditions(live, toAdd);
        expect(errors).toEqual([]);
        expect(applied).toHaveLength(8);

        const defaults = Object.fromEntries((await live.query(
            'SELECT COLUMN_NAME, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [LIVE, 'jobs'])).map((r) => [r.COLUMN_NAME, r.COLUMN_DEFAULT]));
        const refDefaults = Object.fromEntries((await live.query(
            'SELECT COLUMN_NAME, COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [REF, 'jobs'])).map((r) => [r.COLUMN_NAME, r.COLUMN_DEFAULT]));
        expect(defaults).toEqual(refDefaults);                                   // exactly what the reference says
        const rows = await live.query('SELECT run_name, exit_code, queued_at, tag, note, tries FROM jobs ORDER BY id');
        expect(rows[0].run_name).toBeNull();                                      // not the text 'NULL'
        expect(rows[0].exit_code).toBeNull();
        expect(rows[0].queued_at).toBeNull();
        expect(rows[0].tag).toBe("it's");
        expect(rows[0].note).toBe('NULL');                                         // the genuine text default survives as text
        expect(rows[0].tries).toBe(5);
    });

    test('a second run has nothing left to add', async () => {
        const { toAdd } = await diffColumns(live, ref, LIVE, REF);
        expect(toAdd).toEqual([]);
    });
});
