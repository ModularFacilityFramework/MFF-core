// Guard for the user's order of 30/11/2026 (every date is shown day month year): nothing in core may show a date in the
// computer's own format, and core has no browser date box. Installed modules (folders with a manifest) are not read.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..', '..');
const BANNED = [
    [/\.toLocale(Date|Time)String\b|\.toDateString\b|\.toTimeString\b|\.toUTCString\b|\.toGMTString\b/, 'a locale or English-order date text'],
    [/new Date\([^;]*?\)\s*\.toLocaleString\b/, 'a locale date text'],
    [/Intl\.(DateTimeFormat|RelativeTimeFormat)/, 'a locale date format'],
    [/\btype\s*[=:]\s*\{?\s*['"](date|datetime|datetime-local|month|week|time)['"]\s*\}?[^\n]*\/>|<input[^>]*\btype\s*=\s*\{?['"](date|datetime-local|month|week|time)['"]/, 'a browser date box'],
    [/DATE_FORMAT\([^)]*'%Y/, 'a year-first SQL date text']
];

function files(dir, out = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'node_modules' || fs.existsSync(path.join(full, 'module.manifest.json'))) continue;
            files(full, out);
        } else if (/\.(js|jsx|html)$/.test(entry.name) && !/\.test\.js$/.test(entry.name)) out.push(full);
    }
    return out;
}

test('core shows no date in another format', () => {
    const found = [];
    const all = ['App_frontend/src', 'App_frontend/public', 'App_backend/src', 'App_backend/install', 'scripts'].flatMap((d) => files(path.join(ROOT, d)));
    expect(all.length).toBeGreaterThan(100);
    for (const file of all) {
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
            if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;   // comments may name what is banned
            for (const [pattern, what] of BANNED) if (pattern.test(line)) found.push(`${path.relative(ROOT, file)}:${i + 1} ${what}`);
        });
    }
    expect(found).toEqual([]);
});
