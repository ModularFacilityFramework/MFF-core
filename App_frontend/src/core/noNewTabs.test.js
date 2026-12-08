// Nothing in core opens a new browser tab or window (only the Desk module may). Installed modules are not core's code.
const fs = require('fs');
const path = require('path');

const modules = new Set(fs.readdirSync(__dirname, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(__dirname, e.name, 'module.manifest.json')))
    .map((e) => e.name));

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || (dir === __dirname && modules.has(e.name)) ? [] : files(full);
    return /\.jsx?$/.test(e.name) && !/\.test\.jsx?$/.test(e.name) ? [full] : [];
});

test('no file of core opens a new tab or window', () => {
    const found = files(__dirname).flatMap((file) => fs.readFileSync(file, 'utf8').split('\n')
        .map((line, i) => ({ line: line.trim(), at: `${path.relative(__dirname, file)}:${i + 1}` }))
        .filter(({ line }) => !line.startsWith('//') && /target=["{']+_blank|_blank|window\.open\(/.test(line))
        .map(({ at }) => at));
    expect(found).toEqual([]);
});
