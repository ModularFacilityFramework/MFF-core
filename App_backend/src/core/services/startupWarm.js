// Reads the program's files into memory before require() asks for them. On a busy server disk they have usually been
// pushed out of the memory cache since the last start, and require() reads them one after another (1,300 files:
// 11 to 14 s; the same files asked for together: under 1 s). The list is what the last start loaded.
//
// Runs before anything else is required, so it uses Node's own modules only. Never fails a start: no list, a stale
// list or a read that fails only means the file is read when it is needed, as before.
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const BACKEND = path.join(__dirname, '..', '..', '..');
const LIST = path.join(BACKEND, '.startup-files.json');
const MODULES = path.join(BACKEND, '..', 'App_frontend', 'src', 'core') + path.sep;
const PARALLEL = 64;
const TIMEOUT_MS = 20000;

function readList(file = LIST) {
    try {
        const list = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { core: Array.isArray(list.core) ? list.core : [], modules: Array.isArray(list.modules) ? list.modules : [] };
    } catch (_) {
        return { core: [], modules: [] };
    }
}

async function readAll(files, parallel = PARALLEL) {
    let next = 0;
    let read = 0;
    const one = async () => {
        while (next < files.length) {
            const file = files[next++];
            try { await fs.promises.readFile(file); read += 1; } catch (_) { /* gone since the last start */ }
        }
    };
    await Promise.all(Array.from({ length: parallel }, one));
    return read;
}

// The files node reads for the loaded ones: themselves, and the package.json of each package they belong to
// (read while a require() is resolved, and not itself in require.cache).
function withPackageFiles(files) {
    const all = new Set(files);
    const inPackage = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/;
    for (const file of files) {
        const m = inPackage.exec(file);
        if (m) all.add(path.join(m[1], 'package.json'));
    }
    return [...all];
}

/** Keep, for the next start, what this one loaded. Core's files and the modules' are read at different moments. */
function remember(loaded, { file = LIST, modulesDir = MODULES, extra = [] } = {}) {
    const files = withPackageFiles(loaded.filter((f) => path.isAbsolute(f)));
    const isModule = (f) => f.startsWith(modulesDir);
    const list = { core: files.filter((f) => !isModule(f)), modules: [...files.filter(isModule), ...extra] };
    try {
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(list));
        fs.renameSync(`${file}.tmp`, file);
    } catch (_) {
        return null;
    }
    return list;
}

// The reading is done by a second node process: it has its own threads for it (64, where this process has 4), and the
// memory cache it fills is the machine's, not its own.
const args = (part, file) => [__filename, part, file];
const options = { env: { ...process.env, UV_THREADPOOL_SIZE: String(PARALLEL) }, stdio: 'ignore' };

/** Waits here until that part has been read (the first thing a start does). */
function warm(part, file = LIST) {
    if (!fs.existsSync(file)) return;
    spawnSync(process.execPath, args(part, file), { ...options, timeout: TIMEOUT_MS });
}

/** The same without blocking: for the modules, while the server is already answering. */
function warmAsync(part, file = LIST) {
    if (!fs.existsSync(file)) return Promise.resolve();
    return new Promise((resolve) => {
        const child = spawn(process.execPath, args(part, file), { ...options, timeout: TIMEOUT_MS });
        child.on('error', () => resolve());
        child.on('exit', () => resolve());
    });
}

if (require.main === module) {
    readAll(readList(process.argv[3])[process.argv[2]] || []).then(() => process.exit(0), () => process.exit(0));
}

module.exports = { warm, warmAsync, remember, readList, readAll, withPackageFiles, LIST };
