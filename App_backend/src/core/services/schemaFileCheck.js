// What a schema.sql says should be there, against what is. The diff of schemaSyncService compares with a database built
// from the same file, so it cannot see what that file itself loses: a table defined twice is created from the first
// definition only (CREATE TABLE IF NOT EXISTS skips the second without a word). This reads the file's own words.
const fs = require('fs');

const NOT_A_COLUMN = /^(PRIMARY|UNIQUE|KEY|INDEX|CONSTRAINT|FOREIGN|FULLTEXT|SPATIAL|CHECK|PERIOD|LIKE)$/i;

// Every CREATE TABLE of the file: name -> { times, columns: Set of the names in any of its definitions }.
function tablesInSchema(sql) {
    // comments and quoted text first: they hold commas, brackets and words that are not names
    const bare = sql.replace(/('(?:[^'\\]|\\[\s\S]|'')*'|"(?:[^"\\]|\\[\s\S]|"")*"|`[^`]*`)|\/\*[\s\S]*?\*\/|--(?=\s|$)[^\n]*|#[^\n]*/g,
        (all, quoted) => (quoted ? (quoted[0] === '`' ? quoted : "''") : ' '));
    const tables = new Map();
    const creates = /\bCREATE\s+(?:OR\s+REPLACE\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:`?\w+`?\s*\.\s*)?(?:`([^`]+)`|(\w+))\s*\(/gi;
    for (let found = creates.exec(bare); found; found = creates.exec(bare)) {
        const name = found[1] || found[2];
        const table = tables.get(name) || { times: 0, columns: new Set() };
        table.times += 1;
        tables.set(name, table);
        let depth = 1;
        let from = creates.lastIndex;
        const take = (to) => {
            const part = bare.slice(from, to).trim();
            const column = /^(?:`([^`]+)`|(\w+))/.exec(part);
            if (column && (column[1] || !NOT_A_COLUMN.test(column[2]))) table.columns.add(column[1] || column[2]);
        };
        for (let i = from; i < bare.length && depth; i++) {
            if (bare[i] === '(') depth += 1;
            else if (bare[i] === ')') { depth -= 1; if (!depth) take(i); }
            else if (bare[i] === ',' && depth === 1) { take(i); from = i + 1; }
        }
    }
    return tables;
}

// Sentences for whoever ran the update; none when the database has all the file names. `reported` are the columns
// already said to have failed or to need a manual change ({ table, column }).
async function schemaProblems(conn, dbName, schemaPath, reported = []) {
    const tables = tablesInSchema(fs.readFileSync(schemaPath, 'utf8'));
    const rows = await conn.query('SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?', [dbName]);
    const live = new Map();
    for (const r of rows) {
        if (!live.has(r.t)) live.set(r.t, new Set());
        live.get(r.t).add(r.c.toLowerCase());
    }
    const said = new Set(reported.map((r) => `${r.table}.${r.column}`.toLowerCase()));
    const problems = [];
    for (const [name, { times, columns }] of tables) {
        if (times > 1) problems.push(`schema.sql defines the table ${name} ${times === 2 ? 'twice' : `${times} times`}: only the first definition is used.`);
        const there = live.get(name);
        if (!there) continue;
        const missing = [...columns].filter((c) => !there.has(c.toLowerCase()) && !said.has(`${name}.${c}`.toLowerCase()));
        if (missing.length) problems.push(`The table ${name} has no column ${missing.join(', ')}, which schema.sql names.`);
    }
    return problems;
}

module.exports = { tablesInSchema, schemaProblems };
