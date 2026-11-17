'use strict';
// Reading/writing App_backend/.env and the small installer-choices file.
// Writing never drops a key the installer does not manage (module credentials such as
// MODULE_<ID>_DB_* are appended to this file by core itself and must survive a re-run).

const fs = require('fs');

// Parses KEY=value lines (dotenv-compatible for what this app writes). Returns
// { map, order, lines } where lines keeps every original line for preservation.
function parseEnvText(text) {
    const map = {};
    const order = [];
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/.exec(line);
        if (!m || line.trim().startsWith('#')) continue;
        let value = m[2];
        const q = /^(["'`])([\s\S]*)\1$/.exec(value);
        if (q) value = q[2];
        else value = value.replace(/\s+#.*$/, '');
        if (!(m[1] in map)) order.push(m[1]);
        map[m[1]] = value;
    }
    return { map, order, lines };
}

function readEnvFile(file) {
    if (!fs.existsSync(file)) return { map: {}, order: [], lines: [] };
    return parseEnvText(fs.readFileSync(file, 'utf8'));
}

// Value as it should appear after "KEY=". Values containing '#' (dotenv would treat the rest
// as a comment) or edge whitespace are double-quoted; validators already reject " and \.
function formatEnvValue(value) {
    const v = value == null ? '' : String(value);
    if (/#/.test(v) || /^\s|\s$/.test(v)) return `"${v}"`;
    return v;
}

// Lines of the existing file for keys the installer does not manage, verbatim and in order.
function unmanagedLines(existingLines, managedKeys) {
    const keep = [];
    for (const line of existingLines) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=/.exec(line);
        if (!m || line.trim().startsWith('#')) continue;
        if (!managedKeys.has(m[1])) keep.push(line);
    }
    return keep;
}

// Shell-sourceable KEY='value' file (installer choices that are not part of .env).
function formatShellState(obj) {
    return Object.keys(obj)
        .map((k) => `${k}='${String(obj[k]).replace(/'/g, `'\\''`)}'`)
        .join('\n') + '\n';
}

function parseShellState(text) {
    const out = {};
    for (const line of text.split(/\r?\n/)) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$/.exec(line);
        if (m) out[m[1]] = m[2].replace(/'\\''/g, "'");
    }
    return out;
}

// Answers file: KEY=value lines, # comments (also after a value, when preceded by a space).
// Quote a value with ' or " if it contains " #".
function parseAnswersFile(file) {
    const out = {};
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(t);
        if (!m) throw new Error(`Cannot read this line of ${file}: ${line}`);
        let v = m[2];
        const q = /^(["'])([\s\S]*)\1$/.exec(v);
        if (q) v = q[2];
        else v = v.replace(/\s+#.*$/, '').trim();
        out[m[1]] = v;
    }
    return out;
}

// Answers-file text for KEY=value pairs. Values are quoted when a bare value would be misread.
function formatAnswersFile(obj, header = '') {
    const quote = (val) => {
        const s = String(val);
        if (s === '' || (!/\s#/.test(s) && !/^["']/.test(s) && s === s.trim())) return s;
        return s.includes('"') ? `'${s}'` : `"${s}"`;
    };
    const head = header ? header.split('\n').map((l) => `# ${l}`).join('\n') + '\n\n' : '';
    return head + Object.keys(obj).map((k) => `${k}=${quote(obj[k])}`).join('\n') + '\n';
}

module.exports = {
    formatAnswersFile, parseEnvText, readEnvFile, formatEnvValue, unmanagedLines, formatShellState, parseShellState, parseAnswersFile
};
