// A schema.sql that loses something without a word: a table defined twice is made from the first definition only, so a
// database built from the same file has the same hole and the column diff sees nothing.
const { ensureTestEnv } = require('./testEnv');
ensureTestEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const mariadb = require('mariadb');
const { tablesInSchema, schemaProblems } = require('../src/core/services/schemaFileCheck');

const DOUBLE = `-- CREATE TABLE IF NOT EXISTS not_this_one (x INT);
CREATE TABLE IF NOT EXISTS signin_pc (
    id INT AUTO_INCREMENT PRIMARY KEY,   # a comment, with (brackets)
    \`key\` VARCHAR(20) NOT NULL DEFAULT 'a,b) c',  /* and, another */
    kind ENUM('x', 'y,z') NULL COMMENT 'it''s -- not a comment',
    amount DECIMAL(10,2) NULL,
    UNIQUE KEY uq_kind (kind, amount),
    CONSTRAINT c1 CHECK (amount > 0)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS signin_pc (id INT PRIMARY KEY, machine_id VARCHAR(64), last_seen DATETIME);
`;

test('the names in every definition are read, and nothing that is not a column', () => {
    const tables = tablesInSchema(DOUBLE);
    expect([...tables.keys()]).toEqual(['signin_pc']);
    expect(tables.get('signin_pc').times).toBe(2);
    expect([...tables.get('signin_pc').columns]).toEqual(['id', 'key', 'kind', 'amount', 'machine_id', 'last_seen']);
});

const SOCKET = process.env.MFF_TEST_DB_SOCKET;
const HOST = process.env.MFF_TEST_DB_HOST;
const enabled = !!(SOCKET || (HOST && process.env.MFF_TEST_DB_USER));
const d = enabled ? describe : describe.skip;
if (!enabled) console.warn('schemaFileCheck.test.js real-SQL part skipped: set MFF_TEST_DB_SOCKET (or MFF_TEST_DB_HOST + MFF_TEST_DB_USER)');
const DB = `mff_test_filecheck_${process.pid}`;
const conf = (database) => ({
    ...(SOCKET ? { socketPath: SOCKET } : { host: HOST }),
    user: process.env.MFF_TEST_DB_USER || 'root', password: process.env.MFF_TEST_DB_PASSWORD || undefined, database, multipleStatements: true
});

d('against real SQL', () => {
    let admin; let dir;
    const fresh = async (sql) => {
        await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``);
        await admin.query(`CREATE DATABASE \`${DB}\``);
        const conn = await mariadb.createConnection(conf(DB));
        await conn.query(sql);
        return conn;
    };
    const fileOf = (sql) => { const file = path.join(dir, 'schema.sql'); fs.writeFileSync(file, sql); return file; };
    beforeAll(async () => {
        admin = await mariadb.createConnection(conf(undefined));
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mff-schema-'));
    });
    afterAll(async () => {
        if (admin) { await admin.query(`DROP DATABASE IF EXISTS \`${DB}\``); await admin.end(); }
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    test('a table defined twice is reported, with the columns that were lost', async () => {
        const conn = await fresh(DOUBLE);
        try {
            expect(await schemaProblems(conn, DB, fileOf(DOUBLE))).toEqual([
                'schema.sql defines the table signin_pc twice: only the first definition is used.',
                'The table signin_pc has no column machine_id, last_seen, which schema.sql names.'
            ]);
            // a column already reported as failed or as needing a manual change is not said twice
            expect(await schemaProblems(conn, DB, fileOf(DOUBLE), [{ table: 'signin_pc', column: 'machine_id' }, { table: 'signin_pc', column: 'last_seen' }])).toHaveLength(1);
        } finally {
            await conn.end();
        }
    });

    test('core\'s own schema: every column the database has is read from the file, and none that it has not', async () => {
        const file = path.join(__dirname, '../install/schema.sql');
        const sql = fs.readFileSync(file, 'utf8');
        const conn = await fresh(sql);
        try {
            expect(await schemaProblems(conn, DB, file)).toEqual([]);
            const rows = await conn.query('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?', [DB]);
            const read = [...tablesInSchema(sql)].flatMap(([t, v]) => [...v.columns].map((c) => `${t}.${c}`)).sort();
            expect(read).toEqual(rows.map((r) => `${r.t}.${r.c}`).sort());
        } finally {
            await conn.end();
        }
    });
});
